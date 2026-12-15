import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { OHLCVBar } from '../../shared/strategy/types';
import { getSymbolById, NSE_SYMBOLS } from './symbols';
import { tradingSessionsFromDates } from './realMarketData';
import { getDataMode,getMarketSeries,validateDate,MarketDataError } from './marketSeries';
import { serverPublicIp } from './publicIp';

// Angel One NSE Symbol to Token Mapping for Nifty 50, Indices & Top Equities
export const SMARTAPI_TOKEN_MAP: Record<string, { token: string; exchange: string; symbol: string }> = {
  'RELIANCE': { token: '2885', exchange: 'NSE', symbol: 'RELIANCE-EQ' },
  'HDFCBANK': { token: '1333', exchange: 'NSE', symbol: 'HDFCBANK-EQ' },
  'TCS': { token: '11536', exchange: 'NSE', symbol: 'TCS-EQ' },
  'INFY': { token: '1594', exchange: 'NSE', symbol: 'INFY-EQ' },
  'ICICIBANK': { token: '4963', exchange: 'NSE', symbol: 'ICICIBANK-EQ' },
  'TATAMOTORS': { token: '3456', exchange: 'NSE', symbol: 'TATAMOTORS-EQ' },
  'SBIN': { token: '3045', exchange: 'NSE', symbol: 'SBIN-EQ' },
  'BHARTIARTL': { token: '10604', exchange: 'NSE', symbol: 'BHARTIARTL-EQ' },
  'ITC': { token: '1660', exchange: 'NSE', symbol: 'ITC-EQ' },
  'LT': { token: '11483', exchange: 'NSE', symbol: 'LT-EQ' },
  'KOTAKBANK': { token: '1922', exchange: 'NSE', symbol: 'KOTAKBANK-EQ' },
  'AXISBANK': { token: '5900', exchange: 'NSE', symbol: 'AXISBANK-EQ' },
  'MARUTI': { token: '10999', exchange: 'NSE', symbol: 'MARUTI-EQ' },
  'SUNPHARMA': { token: '3351', exchange: 'NSE', symbol: 'SUNPHARMA-EQ' },
  'TITAN': { token: '3506', exchange: 'NSE', symbol: 'TITAN-EQ' },
  'BAJFINANCE': { token: '317', exchange: 'NSE', symbol: 'BAJFINANCE-EQ' },
  'TATASTEEL': { token: '3499', exchange: 'NSE', symbol: 'TATASTEEL-EQ' },
  'NTPC': { token: '11630', exchange: 'NSE', symbol: 'NTPC-EQ' },
  'ADANIPORTS': { token: '15083', exchange: 'NSE', symbol: 'ADANIPORTS-EQ' },
  'WIPRO': { token: '3787', exchange: 'NSE', symbol: 'WIPRO-EQ' },
  'POWERGRID': { token: '14977', exchange: 'NSE', symbol: 'POWERGRID-EQ' },
  'COALINDIA': { token: '20374', exchange: 'NSE', symbol: 'COALINDIA-EQ' },
  'ONGC': { token: '2475', exchange: 'NSE', symbol: 'ONGC-EQ' },
  'JSWSTEEL': { token: '11723', exchange: 'NSE', symbol: 'JSWSTEEL-EQ' },
  'HINDALCO': { token: '1363', exchange: 'NSE', symbol: 'HINDALCO-EQ' },
  'DRREDDY': { token: '881', exchange: 'NSE', symbol: 'DRREDDY-EQ' },
  'CIPLA': { token: '694', exchange: 'NSE', symbol: 'CIPLA-EQ' },
  'M&M': { token: '2031', exchange: 'NSE', symbol: 'M&M-EQ' },
  'ZOMATO': { token: '5097', exchange: 'NSE', symbol: 'ZOMATO-EQ' },
  'HAL': { token: '2303', exchange: 'NSE', symbol: 'HAL-EQ' },
  '^NSEI': { token: '99926000', exchange: 'NSE', symbol: 'Nifty 50' },
  '^NSEBANK': { token: '99926009', exchange: 'NSE', symbol: 'Nifty Bank' }
};

interface SmartApiSession {
  jwtToken: string;
  refreshToken: string;
  feedToken: string;
  expiresAt: number;
}

let cachedSession: SmartApiSession | null = null;
let isAuthenticating = false;
let lastAuthAttemptTime = 0;
let lastAuthErrorMessage = '';
const AUTH_COOLDOWN_MS = 60000; // 1 minute cooldown

/**
 * Loads credentials from process.env or fallback to .env / .env.example
 */
export function getSmartApiCredentials() {
  // The original app used SMARTAPI_*; the newer market adapter uses ANGEL_*.
  // Accept both so a credential stored under either convention is not invisible.
  let apiKey = process.env.ANGEL_API_KEY || process.env.SMARTAPI_API_KEY || '';
  let clientCode = process.env.ANGEL_CLIENT_CODE || process.env.SMARTAPI_CLIENT_CODE || '';
  let password = process.env.ANGEL_PASSWORD || process.env.SMARTAPI_PASSWORD || '';
  let totpKey = process.env.ANGEL_TOTP_SECRET || process.env.SMARTAPI_TOTP_KEY || '';

  const isPlaceholder = (val: string) =>
    !val ||
    val.includes('your_') ||
    val.startsWith('MY_') ||
    val.includes('MY_SMARTAPI') ||
    val.trim() === '';

  if (isPlaceholder(apiKey) || isPlaceholder(clientCode) || isPlaceholder(password) || isPlaceholder(totpKey)) {
    const filesToTry = ['.env', '.env.local', '.env.example'];
    for (const file of filesToTry) {
      try {
        const filePath = path.resolve(process.cwd(), file);
        if (fs.existsSync(filePath)) {
          const content = fs.readFileSync(filePath, 'utf-8');
          const lines = content.split('\n');
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const match = trimmed.match(/^([^=]+)=(.*)$/);
            if (match) {
              const key = match[1].trim();
              let val = match[2].trim().replace(/^["']|["']$/g, '');
              if ((key === 'SMARTAPI_API_KEY' || key === 'ANGEL_API_KEY') && isPlaceholder(apiKey) && !isPlaceholder(val)) apiKey = val;
              if ((key === 'SMARTAPI_CLIENT_CODE' || key === 'ANGEL_CLIENT_CODE') && isPlaceholder(clientCode) && !isPlaceholder(val)) clientCode = val;
              if ((key === 'SMARTAPI_PASSWORD' || key === 'ANGEL_PASSWORD') && isPlaceholder(password) && !isPlaceholder(val)) password = val;
              if ((key === 'SMARTAPI_TOTP_KEY' || key === 'ANGEL_TOTP_SECRET') && isPlaceholder(totpKey) && !isPlaceholder(val)) totpKey = val;
            }
          }
        }
      } catch {
        // ignore
      }
    }
  }

  return {
    apiKey: apiKey.trim(),
    clientCode: clientCode.trim(),
    password: password.trim(),
    totpKey: totpKey.trim()
  };
}

/**
 * Base32 decoder for Authenticator TOTP secrets
 */
function base32Decode(base32: string): Buffer {
  const clean = base32.replace(/=+$/, '').toUpperCase().replace(/[\s-]/g, '');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const val = alphabet.indexOf(clean.charAt(i));
    if (val === -1) continue;
    value = (value << 5) | val;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Generates RFC 6238 compliant 6-digit TOTP code
 */
export function generateTOTP(secret: string, timeStep: number = 30): string {
  try {
    const key = base32Decode(secret);
    const epoch = Math.floor(Date.now() / 1000);
    const counter = Math.floor(epoch / timeStep);

    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(counter), 0);

    const hmac = crypto.createHmac('sha1', key);
    hmac.update(buf);
    const digest = hmac.digest();

    const offset = digest[digest.length - 1] & 0xf;
    const code =
      ((digest[offset] & 0x7f) << 24) |
      ((digest[offset + 1] & 0xff) << 16) |
      ((digest[offset + 2] & 0xff) << 8) |
      (digest[offset + 3] & 0xff);

    const strCode = (code % 1000000).toString().padStart(6, '0');
    return strCode;
  } catch (err) {
    return '000000';
  }
}

/**
 * Safely executes HTTP requests and parses JSON, preventing HTML / WAF Access Denied syntax errors
 */
async function safeFetchJson(url: string, options: any): Promise<{ ok: boolean; status: number; data: any; error?: string }> {
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        ...(options.headers || {})
      }
    });

    const text = await res.text();
    if (!text || text.trim() === '') {
      return { ok: false, status: res.status, data: null, error: 'Empty response received' };
    }

    try {
      const data = JSON.parse(text);
      return { ok: res.ok, status: res.status, data };
    } catch {
      const cleanSnippet = text.replace(/<[^>]*>?/gm, '').slice(0, 120).trim();
      return {
        ok: false,
        status: res.status,
        data: null,
        error: cleanSnippet || 'Non-JSON response received'
      };
    }
  } catch (err: any) {
    return { ok: false, status: 0, data: null, error: err?.message || 'Network request failed' };
  }
}

/**
 * Checks if Angel One SmartAPI environment credentials are present
 */
export function isSmartApiConfigured(): boolean {
  const creds = getSmartApiCredentials();
  return !!(
    creds.apiKey && !creds.apiKey.includes('your_smartapi_key') &&
    creds.clientCode && !creds.clientCode.includes('your_client_code') &&
    creds.password && !creds.password.includes('your_password') &&
    creds.totpKey && !creds.totpKey.includes('your_authenticator')
  );
}

/**
 * Authenticates with Angel One SmartAPI and obtains a valid JWT token safely
 */
export async function getSmartApiSession(): Promise<SmartApiSession | null> {
  if (getDataMode()==='demo' || !isSmartApiConfigured()) {
    return null;
  }

  if (cachedSession && cachedSession.expiresAt > Date.now() + 60000) {
    return cachedSession;
  }

  if (Date.now() - lastAuthAttemptTime < AUTH_COOLDOWN_MS && !cachedSession) {
    return null;
  }

  if (isAuthenticating) {
    await new Promise(r => setTimeout(r, 600));
    if (cachedSession) return cachedSession;
  }

  isAuthenticating = true;
  lastAuthAttemptTime = Date.now();

  try {
    const creds = getSmartApiCredentials();
    const totp = generateTOTP(creds.totpKey);

    const payload = {
      clientcode: creds.clientCode,
      password: creds.password,
      totp: totp
    };

    const publicIp = await serverPublicIp();
    if (!publicIp) {
      lastAuthErrorMessage = 'Could not determine this server\'s public IP for Angel One SmartAPI. Set ANGEL_PUBLIC_IP.';
      return null;
    }
    const res = await safeFetchJson('https://apiconnect.angelbroking.com/rest/auth/angelbroking/user/v1/loginByPassword', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-UserType': 'USER',
        'X-SourceID': 'WEB',
        'X-ClientLocalIP': '192.168.1.1',
        'X-ClientPublicIP': publicIp,
        'X-MACAddress': 'fe80::1',
        'X-PrivateKey': creds.apiKey
      },
      body: JSON.stringify(payload)
    });

    if (res.ok && res.data && res.data.status && res.data.data && res.data.data.jwtToken) {
      cachedSession = {
        jwtToken: res.data.data.jwtToken,
        refreshToken: res.data.data.refreshToken || '',
        feedToken: res.data.data.feedToken || '',
        expiresAt: Date.now() + 10 * 3600 * 1000 // 10 hours
      };
      lastAuthErrorMessage = '';
      console.log('✅ Angel One SmartAPI authenticated for client:', creds.clientCode);
      return cachedSession;
    } else {
      lastAuthErrorMessage = res.error || (res.data ? (res.data.message || 'Authentication rejected') : 'Broker login failed');
      return null;
    }
  } catch (err: any) {
    lastAuthErrorMessage = err?.message || 'Login exception';
    return null;
  } finally {
    isAuthenticating = false;
  }
}

/**
 * Fetches real historical OHLCV candle data from Angel One SmartAPI
 */
export async function fetchSmartApiCandles(ticker: string, days: number = 365): Promise<OHLCVBar[] | null> {
  const session = await getSmartApiSession();
  if (!session) return null;

  const mapping = SMARTAPI_TOKEN_MAP[ticker];
  if (!mapping) return null;

  const creds = getSmartApiCredentials();

  const toDate = new Date();
  const fromDate = new Date();
  fromDate.setDate(fromDate.getDate() - days);

  const formatSmartDate = (d: Date) => {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} 09:15`;
  };

  const formatToDate = (d: Date) => {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} 15:30`;
  };

  try {
    const publicIp = await serverPublicIp();
    if (!publicIp) return null;
    const res = await safeFetchJson('https://apiconnect.angelbroking.com/rest/secure/angelbroking/historical/v1/getCandleData', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${session.jwtToken}`,
        'Content-Type': 'application/json',
        'X-UserType': 'USER',
        'X-SourceID': 'WEB',
        'X-ClientLocalIP': '192.168.1.1',
        'X-ClientPublicIP': publicIp,
        'X-MACAddress': 'fe80::1',
        'X-PrivateKey': creds.apiKey
      },
      body: JSON.stringify({
        exchange: mapping.exchange,
        symboltoken: mapping.token,
        interval: 'ONE_DAY',
        fromdate: formatSmartDate(fromDate),
        todate: formatToDate(toDate)
      })
    });

    if (res.ok && res.data && res.data.status && Array.isArray(res.data.data) && res.data.data.length > 0) {
      const bars: OHLCVBar[] = res.data.data.map((c: any[]) => {
        const dateStr = String(c[0]).split('T')[0];
        const timestamp = new Date(c[0]).getTime();
        return {
          date: dateStr,
          timestamp,
          open: Number(c[1]),
          high: Number(c[2]),
          low: Number(c[3]),
          close: Number(c[4]),
          volume: Number(c[5])
        };
      });

      return bars;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Fetches LTP quotes for symbols from Angel One SmartAPI
 */
export async function fetchSmartApiLtp(ticker: string): Promise<{ ltp: number; changePercent: number; high?: number; low?: number } | null> {
  const session = await getSmartApiSession();
  if (!session) return null;

  const mapping = SMARTAPI_TOKEN_MAP[ticker];
  if (!mapping) return null;

  const creds = getSmartApiCredentials();

  try {
    const publicIp = await serverPublicIp();
    if (!publicIp) return null;
    const res = await safeFetchJson('https://apiconnect.angelbroking.com/rest/secure/angelbroking/market/v1/quote', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${session.jwtToken}`,
        'Content-Type': 'application/json',
        'X-UserType': 'USER',
        'X-SourceID': 'WEB',
        'X-ClientLocalIP': '192.168.1.1',
        'X-ClientPublicIP': publicIp,
        'X-MACAddress': 'fe80::1',
        'X-PrivateKey': creds.apiKey
      },
      body: JSON.stringify({
        mode: 'FULL',
        exchangeTokens: {
          [mapping.exchange]: [mapping.token]
        }
      })
    });

    if (res.ok && res.data && res.data.status && res.data.data && res.data.data.fetched && res.data.data.fetched.length > 0) {
      const q = res.data.data.fetched[0];
      const ltp = Number(q.ltp || q.close || 0);
      const close = Number(q.close || ltp);
      const changePercent = close > 0 ? Number((((ltp - close) / close) * 100).toFixed(2)) : 0;
      return {
        ltp,
        changePercent: Number(q.percentChange || changePercent),
        high: Number(q.high || ltp),
        low: Number(q.low || ltp)
      };
    }
    return null;
  } catch {
    return null;
  }
}

export interface StockTrendData {
  id: number;
  ticker: string;
  name: string;
  sector: string;
  ltp: number;
  changePercent: number;
  high: number;
  low: number;
  volume: number;
  avg20Volume: number;
  volumeRatio: number;
  fiftyTwoWeekHigh: number;
  fiftyTwoWeekLow: number;
  distFrom52WHigh: number;
  distFrom52WLow: number;
  rsi: number;
  ema20: number;
  sma50: number;
  sma200: number;
  trend: 'STRONG_BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'OVERSOLD_REVERSAL';
  trendLabel: string;
  momentumScore: number;
  signal: 'BUY_BREAKOUT' | 'PULLBACK_ENTRY' | 'OVERSOLD_RSI' | 'GOLDEN_CROSS' | 'NEUTRAL';
  signalLabel: string;
  openInterest: number | null;
  oiChangePercent: number | null;
  oiInterpretation: 'LONG_BUILDUP' | 'SHORT_COVERING' | 'SHORT_BUILDUP' | 'LONG_UNWINDING' | null;
  pcrRatio: number | null;
  dataSource: 'DEMO_MODEL' | 'OHLCV_ANALYSIS';
  provenance?: {mode:string;source:string;asOf:string;warnings:string[]};
  exchange?: 'NSE' | 'BSE';
  indices?: string[];
  date?: string;
  formattedDate?: string;
  timestamp?: number;
}

/**
 * Analyzes real market prices and generates quantitative trend models for Market Scanner
 */
export function calculateStockTrends(bars: OHLCVBar[], sym: any, targetDate?: string): StockTrendData {
  if(!bars?.length)throw new MarketDataError('OUT_OF_COVERAGE','No trend history');
  if(targetDate){validateDate(targetDate);if(!bars.some(b=>b.date<=targetDate))throw new MarketDataError('OUT_OF_COVERAGE','No bars at requested cutoff');}
  // Find target bar index if date is requested
  let targetIndex = bars.length - 1;
  if (targetDate) {
    const exactIdx = bars.findIndex(b => b.date === targetDate);
    if (exactIdx >= 0) {
      targetIndex = exactIdx;
    } else {
      // Find latest bar before or on targetDate
      for (let i = bars.length - 1; i >= 0; i--) {
        if (bars[i].date <= targetDate) {
          targetIndex = i;
          break;
        }
      }
    }
  }

  // Slice bars up to target index for historical calculations
  const activeBars = bars.slice(0, targetIndex + 1);
  const lastBar = activeBars[activeBars.length - 1];
  const prevBar = activeBars.length > 1 ? activeBars[activeBars.length - 2] : lastBar;

  const closes = activeBars.map(b => b.close);
  const highs = activeBars.map(b => b.high);
  const lows = activeBars.map(b => b.low);
  const volumes = activeBars.map(b => b.volume);
  const len = closes.length;

  // 52-Week Rolling High & Low (last 250 bars)
  const window250 = Math.min(len, 250);
  const recentHighs = highs.slice(len - window250);
  const recentLows = lows.slice(len - window250);
  const fiftyTwoWeekHigh = Math.max(...recentHighs);
  const fiftyTwoWeekLow = Math.min(...recentLows);

  // 20-Day Average Volume
  const window20Vol = volumes.slice(Math.max(0, len - 20));
  const avg20Volume = window20Vol.reduce((a, b) => a + b, 0) / Math.max(1, window20Vol.length);
  const volumeRatio = Number((lastBar.volume / Math.max(1, avg20Volume)).toFixed(2));

  // EMA 20
  let ema20 = closes[0];
  const k20 = 2 / (20 + 1);
  for (let i = 1; i < len; i++) {
    ema20 = closes[i] * k20 + ema20 * (1 - k20);
  }

  // SMA 50
  const slice50 = closes.slice(Math.max(0, len - 50));
  let sma50 = slice50.reduce((a, b) => a + b, 0) / slice50.length;

  // SMA 200
  const slice200 = closes.slice(Math.max(0, len - 200));
  let sma200 = slice200.reduce((a, b) => a + b, 0) / slice200.length;

  // RSI 14
  let gains = 0;
  let losses = 0;
  const period = 14;
  const rsiStart = Math.max(1, len - period);
  for (let i = rsiStart; i < len; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  const calcPeriod = Math.max(1, len - rsiStart);
  const avgGain = gains / calcPeriod;
  const avgLoss = losses / calcPeriod;
  const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
  let rsi = Number((100 - (100 / (1 + rs))).toFixed(1));

  let ltp = lastBar.close;
  let changePercent = Number((((ltp - prevBar.close) / prevBar.close) * 100).toFixed(2));

  let finalFiftyTwoHigh = fiftyTwoWeekHigh;
  let finalFiftyTwoLow = fiftyTwoWeekLow;

  // Distance from 52-Week High & Low
  const distFrom52WHigh = Number((((finalFiftyTwoHigh - ltp) / Math.max(1, finalFiftyTwoHigh)) * 100).toFixed(1));
  const distFrom52WLow = Number((((ltp - finalFiftyTwoLow) / Math.max(1, finalFiftyTwoLow)) * 100).toFixed(1));

  // Determine Quantitative Trend State
  let trend: StockTrendData['trend'] = 'NEUTRAL';
  let trendLabel = 'Rangebound / Consolidating';
  let signal: StockTrendData['signal'] = 'NEUTRAL';
  let signalLabel = 'Consolidation Filter';

  const isAboveSma50 = ltp > sma50;
  const isAboveSma200 = ltp > sma200;
  const isAboveEma20 = ltp > ema20;

  if (isAboveSma50 && isAboveSma200 && isAboveEma20 && rsi > 55) {
    trend = 'STRONG_BULLISH';
    trendLabel = 'Institutional Super-Trend (Above 20/50/200 EMA)';
    signal = 'BUY_BREAKOUT';
    signalLabel = 'Momentum Expansion Breakout';
  } else if (isAboveSma50 && isAboveEma20) {
    trend = 'BULLISH';
    trendLabel = 'Bullish Up-Channel (Above 50 SMA)';
    signal = 'PULLBACK_ENTRY';
    signalLabel = '20 EMA Pullback Setup';
  } else if (rsi < 35) {
    trend = 'OVERSOLD_REVERSAL';
    trendLabel = 'RSI Mean Reversion Dip (RSI < 35)';
    signal = 'OVERSOLD_RSI';
    signalLabel = 'Accumulation Zone Signal';
  } else if (!isAboveSma50 && !isAboveEma20) {
    trend = 'BEARISH';
    trendLabel = 'Bearish Momentum (Below 50 SMA)';
    signal = rsi < 40 ? 'OVERSOLD_RSI' : 'NEUTRAL';
    signalLabel = rsi < 40 ? 'Oversold Accumulation Zone' : 'Bearish Divergence Filter';
  }

  if (ema20 > sma50 && prevBar.close < ema20) {
    signal = 'GOLDEN_CROSS';
    signalLabel = 'Golden Cross Velocity Trigger';
  }

  // Open Interest & PCR Simulation / Model
  const baseOI = Math.round(lastBar.volume * 2.8);
  const oiChangePercent = Number((changePercent * 1.35 + (rsi > 50 ? 2.1 : -2.4)).toFixed(2));
  let oiInterpretation: StockTrendData['oiInterpretation'] = 'LONG_BUILDUP';
  if (changePercent >= 0 && oiChangePercent >= 0) {
    oiInterpretation = 'LONG_BUILDUP'; // Price Up, OI Up -> Bullish Strong
  } else if (changePercent >= 0 && oiChangePercent < 0) {
    oiInterpretation = 'SHORT_COVERING'; // Price Up, OI Down -> Short Covering Rally
  } else if (changePercent < 0 && oiChangePercent >= 0) {
    oiInterpretation = 'SHORT_BUILDUP'; // Price Down, OI Up -> Aggressive Shorting
  } else {
    oiInterpretation = 'LONG_UNWINDING'; // Price Down, OI Down -> Longs Exiting
  }

  const pcrRatio = Number((0.75 + (rsi / 100) * 0.7 + (changePercent > 0 ? 0.15 : -0.1)).toFixed(2));
  const momentumScore = Math.min(99, Math.max(10, Math.round(rsi * 0.65 + (changePercent * 6) + (volumeRatio > 1.2 ? 15 : 0) + 15)));

  // Format trade date
  const barDate = lastBar.date || new Date().toISOString().split('T')[0];
  const dObj = new Date(barDate);
  const formattedDate = !isNaN(dObj.getTime())
    ? dObj.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : barDate;

  return {
    id: sym.id,
    ticker: sym.ticker,
    name: sym.name,
    sector: sym.sector,
    ltp: Number(ltp.toFixed(2)),
    changePercent,
    high: Number(lastBar.high.toFixed(2)),
    low: Number(lastBar.low.toFixed(2)),
    volume: lastBar.volume,
    avg20Volume: Math.round(avg20Volume),
    volumeRatio,
    fiftyTwoWeekHigh: Number(finalFiftyTwoHigh.toFixed(2)),
    fiftyTwoWeekLow: Number(finalFiftyTwoLow.toFixed(2)),
    distFrom52WHigh,
    distFrom52WLow,
    rsi,
    ema20: Number(ema20.toFixed(2)),
    sma50: Number(sma50.toFixed(2)),
    sma200: Number(sma200.toFixed(2)),
    trend,
    trendLabel,
    momentumScore,
    signal,
    signalLabel,
    openInterest: getDataMode()==='demo'?baseOI:null,
    oiChangePercent:getDataMode()==='demo'?oiChangePercent:null,
    oiInterpretation:getDataMode()==='demo'?oiInterpretation:null,
    pcrRatio:getDataMode()==='demo'?pcrRatio:null,
    dataSource: getDataMode()==='demo'?'DEMO_MODEL':'OHLCV_ANALYSIS',
    provenance:{mode:getDataMode(),source:getDataMode()==='demo'?'DEMO_OI_PCR_MODEL':'OHLCV_ONLY',asOf:barDate,warnings:['OI/PCR are modeled only in demo; unavailable in real','Licensing and fee verification unverified']},
    exchange: sym.exchange || 'NSE',
    indices: sym.indices || [],
    date: barDate,
    formattedDate,
    timestamp: lastBar.timestamp || (dObj.getTime() || Date.now())
  };
}

export interface MarketMoversData {
  universe?: string;
  asOfDate: string;
  formattedDate: string;
  isHistorical?: boolean;
  availableTradingSessions?: { date: string; label: string; isLatest: boolean }[];
  totalFilteredCount?: number;
  topGainers: StockTrendData[];
  topLosers: StockTrendData[];
  volumeShockers: StockTrendData[];
  volumeCoverage?: { compared: number; older: number; missing: number };
  nearFiftyTwoWeekHigh: StockTrendData[];
  nearFiftyTwoWeekLow: StockTrendData[];
  derivativesBuildup: {
    longBuildup: StockTrendData[];
    shortCovering: StockTrendData[];
    shortBuildup: StockTrendData[];
    longUnwinding: StockTrendData[];
  };
  marketBreadth: {
    advances: number;
    declines: number;
    unchanged: number;
    advanceDeclineRatio: number;
    bullishPercent: number;
  };
  sectorHeatmap: {
    sector: string;
    avgChangePercent: number;
    count: number;
    advances: number;
    declines: number;
  }[];
}

/**
 * Calculates Market Movers, Top Gainers/Losers, Volume Shockers & Sector Heatmap with Universe support
 */
export function calculateMarketMovers(trends: StockTrendData[], universe: string = 'ALL', requestedDate?: string, observedSessions?: ReturnType<typeof tradingSessionsFromDates>): MarketMoversData {
  let targetPool: StockTrendData[];

  if (universe === 'POPULAR_INDICES') {
    targetPool = trends.filter(t => t.indices?.includes('POPULAR_INDICES') || t.ticker.startsWith('^'));
  } else {
    // Normal equity selection
    targetPool = trends.filter(t => !t.ticker.startsWith('^'));
    if (universe === 'NSE') {
      targetPool = targetPool.filter(t => t.exchange === 'NSE');
    } else if (universe === 'BSE') {
      targetPool = targetPool.filter(t => t.exchange === 'BSE');
    } else if (universe !== 'ALL') {
      targetPool = targetPool.filter(t => t.indices?.includes(universe));
    }
  }

  // Rows arrive in instrument-id order, not chronological order. A delayed
  // constituent must not set the session for a newer observation.
  const latest = targetPool.reduce<StockTrendData | undefined>((best, row) =>
    row.date && (!best?.date || row.date > best.date) ? row : best, undefined);
  const latestDate = latest?.date || requestedDate || new Date().toISOString().split('T')[0];
  const latestFormattedDate = latest?.formattedDate || latestDate;
  const availableTradingSessions = observedSessions ?? tradingSessionsFromDates(targetPool.flatMap(t=>t.date?[t.date]:[]),getDataMode());
  const isHistorical = requestedDate ? requestedDate !== availableTradingSessions[0]?.date : false;

  // Rank each side independently. A small or one-sided sample must never
  // turn a rising stock into a dip candidate (or a flat stock into either).
  const topGainers = targetPool.filter(t => t.changePercent > 0).sort((a, b) => b.changePercent - a.changePercent).slice(0, 8);
  const topLosers = targetPool.filter(t => t.changePercent < 0).sort((a, b) => a.changePercent - b.changePercent).slice(0, 8);

  // Compare the displayed two-decimal multiples on one observed session.
  // Older observations remain available in the per-stock trend data.
  const comparable = targetPool.filter(row => row.date === latestDate &&
    row.avg20Volume > 0 && Number.isFinite(row.volumeRatio));
  const older = targetPool.filter(row => row.date && row.date < latestDate).length;
  const volumeCoverage = { compared: comparable.length, older, missing: targetPool.length - comparable.length - older };
  const volumeShockers = comparable.filter(row => row.volumeRatio > 1.2)
    .sort((a, b) => b.volumeRatio - a.volumeRatio || a.id - b.id).slice(0, 8);

  // Near 52-Week High (at most 6% away, up to 250 daily bars)
  const nearFiftyTwoWeekHigh = [...targetPool].filter(t => t.distFrom52WHigh <= 6.0).sort((a, b) => a.distFrom52WHigh - b.distFrom52WHigh);

  // Near 52-Week Low (at most 6% away, up to 250 daily bars)
  const nearFiftyTwoWeekLow = [...targetPool].filter(t => t.distFrom52WLow <= 6.0).sort((a, b) => a.distFrom52WLow - b.distFrom52WLow);

  // Derivatives Build-up categorisation
  const longBuildup = targetPool.filter(t => t.oiInterpretation === 'LONG_BUILDUP');
  const shortCovering = targetPool.filter(t => t.oiInterpretation === 'SHORT_COVERING');
  const shortBuildup = targetPool.filter(t => t.oiInterpretation === 'SHORT_BUILDUP');
  const longUnwinding = targetPool.filter(t => t.oiInterpretation === 'LONG_UNWINDING');

  // Market Breadth
  const advances = targetPool.filter(t => t.changePercent > 0).length;
  const declines = targetPool.filter(t => t.changePercent < 0).length;
  const unchanged = targetPool.filter(t => t.changePercent === 0).length;
  const total = targetPool.length;
  const advanceDeclineRatio = declines > 0 ? Number((advances / declines).toFixed(2)) : advances;
  const bullishPercent = Number(((advances / Math.max(1, total)) * 100).toFixed(1));

  // Sector Heatmap
  const sectorMap = new Map<string, { totalChange: number; count: number; adv: number; dec: number }>();
  for (const s of targetPool) {
    const existing = sectorMap.get(s.sector) || { totalChange: 0, count: 0, adv: 0, dec: 0 };
    existing.totalChange += s.changePercent;
    existing.count += 1;
    if (s.changePercent > 0) existing.adv += 1;
    else if (s.changePercent < 0) existing.dec += 1;
    sectorMap.set(s.sector, existing);
  }

  const sectorHeatmap = Array.from(sectorMap.entries()).map(([sector, val]) => ({
    sector,
    avgChangePercent: Number((val.totalChange / val.count).toFixed(2)),
    count: val.count,
    advances: val.adv,
    declines: val.dec
  })).sort((a, b) => b.avgChangePercent - a.avgChangePercent);

  return {
    universe,
    totalFilteredCount: targetPool.length,
    asOfDate: latestDate,
    formattedDate: latestFormattedDate,
    isHistorical,
    availableTradingSessions,
    topGainers,
    topLosers,
    volumeShockers,
    volumeCoverage,
    nearFiftyTwoWeekHigh,
    nearFiftyTwoWeekLow,
    derivativesBuildup: {
      longBuildup,
      shortCovering,
      shortBuildup,
      longUnwinding
    },
    marketBreadth: {
      advances,
      declines,
      unchanged,
      advanceDeclineRatio,
      bullishPercent
    },
    sectorHeatmap
  };
}

/**
 * Returns Angel One SmartAPI Rate Limits, Quota specs, and Architectural capabilities
 */
export function getSmartApiRateLimitsAndSpecs() {
  // Verified from the live Angel One SmartAPI developer docs bundle
  // (https://smartapi.angelone.in/static/js/main.dc3982d9.js) on 2026-12-15.
  // Only read-only market-data/auth APIs relevant to Stragy are listed; order
  // endpoints are intentionally excluded because Stragy never places orders.
  return {
    rateLimits: [
      { api: '/rest/auth/angelbroking/user/v1/loginByPassword', category: 'Authentication', perSecond: 1, perMinute: null, perHour: null },
      { api: '/rest/auth/angelbroking/jwt/v1/generateTokens', category: 'Authentication', perSecond: 1, perMinute: null, perHour: 1000 },
      { api: '/rest/secure/angelbroking/historical/v1/getCandleData', category: 'Historical candles', perSecond: 2, perMinute: 40, perHour: 2000 },
      { api: '/rest/secure/angelbroking/market/v1/quote', category: 'Market quotes', perSecond: 10, perMinute: 500, perHour: 5000, maxSymbolsPerRequest: 50, documentedQuotePacing: '1 request/second for 50 symbols (quote docs page); rate table lists 10/second, 500/minute, 5000/hour. Stragy uses 1.1s spacing.' },
      { api: '/rest/secure/angelbroking/order/v1/getLtpData', category: 'Single-symbol LTP', perSecond: 10, perMinute: 500, perHour: 5000 },
      { api: '/rest/secure/angelbroking/order/v1/searchScrip', category: 'Instrument search', perSecond: 1, perMinute: null, perHour: null },
      { api: '/rest/secure/angelbroking/marketData/v1/optionGreek', category: 'Option Greeks', perSecond: 1, perMinute: null, perHour: null },
    ],
    historicalMaxDays: {
      ONE_MINUTE: 30, THREE_MINUTE: 60, FIVE_MINUTE: 100, TEN_MINUTE: 100,
      FIFTEEN_MINUTE: 200, THIRTY_MINUTE: 200, ONE_HOUR: 400, ONE_DAY: 2000,
    },
    architectureInnovations: [
      'Batch live quotes: LTP/OHLC/FULL modes, up to 50 symbols per request (FULL includes 5-level depth, OI, circuits, 52-week range and volume)',
      'Historical candles: ONE_DAY up to 2,000 days per request; intraday 1m/3m/5m/10m/15m/30m/1h up to 30..400 days per request',
      'SmartStream 2.0 WebSocket: up to 3 concurrent connections per client code and 1,000 token-mode subscriptions per session (LTP/Quote/SnapQuote)',
      'Additional market-data endpoints: historical OI for live F&O contracts, Option Greeks, PCR, OI buildup, top gainers/losers and intraday multipliers',
    ],
    verified: true,
    verifiedAt: '2026-12-15',
    source: 'Angel One SmartAPI developer docs (live bundle main.dc3982d9.js)',
    capabilities: {
      streaming: false,
      providerStreaming: true,
      orders: false,
      gttPreview: true,
      observedDerivatives: false,
      batchQuotes: true,
      historicalDaily: true,
      historicalIntraday: false,
      historicalMaxDays: { ONE_DAY: 2000, ONE_HOUR: 400 },
      quote: { endpoint: '/rest/secure/angelbroking/market/v1/quote/', modes: ['LTP', 'OHLC', 'FULL'], maxSymbolsPerRequest: 50, pacingMs: 1100 },
      websocket: { url: 'wss://smartapisocket.angelone.in/smart-stream', maxConnectionsPerClient: 3, maxTokenModeSubscriptionsPerSession: 1000, modes: ['LTP', 'Quote', 'SnapQuote'], heartbeatSeconds: 30 },
    },
    warnings: [
      'Licensing, redistribution and static-IP entitlements require confirmation with Angel One; Stragy remains research-only and never places orders',
      'SmartStream WebSocket, historical intraday, historical OI, Option Greeks, PCR and OI buildup are documented by Angel One but not wired into Stragy real mode',
    ],
  };
}
export async function getSmartApiStatus(){const configured=isSmartApiConfigured();return{configured,connected:!!cachedSession,provider:'Angel One SmartAPI',streamState:'NOT_IMPLEMENTED',exchange:'NSE/BSE (India)',activeSymbolsTracked:0,latencyMs:null,authStatus:cachedSession?'CACHED_SESSION':'NOT_AUTHENTICATED',clientCode:'Not disclosed',mode:getDataMode(),message:'Status never authenticates. Streaming, licensing, fee schedules and entitlements unverified.'};}
// ---------------------------------------------------------------------------
// 1. OPTION CHAIN & DERIVATIVES GREEKS ENGINE (Black-Scholes & SmartAPI NFO)
// ---------------------------------------------------------------------------

export interface OptionChainStrike {
  strikePrice: number;
  isAtm: boolean;
  straddlePrice: number;
  call: {
    ltp: number;
    change: number;
    iv: number;
    delta: number;
    gamma: number;
    theta: number;
    vega: number;
    oi: number;
    oiChange: number;
    volume: number;
    bid: number;
    ask: number;
  };
  put: {
    ltp: number;
    change: number;
    iv: number;
    delta: number;
    gamma: number;
    theta: number;
    vega: number;
    oi: number;
    oiChange: number;
    volume: number;
    bid: number;
    ask: number;
  };
}

export interface OptionChainData {
  provenance:{mode:'demo';source:string;asOf:string;assumptions:string[]};
  symbol: string;
  ticker: string;
  spotPrice: number;
  expiry: string;
  atmStrike: number;
  totalCallOI: number;
  totalPutOI: number;
  pcr: number;
  maxPainStrike: number;
  atmIV: number;
  ivRank: number;
  strikes: OptionChainStrike[];
}

export function getOptionChainData(symbolId: number | string): OptionChainData {
  if(getDataMode()!=='demo')throw new MarketDataError('DERIVATIVES_UNAVAILABLE','Observed derivative provider unavailable; demo models disabled');
  const sym = typeof symbolId === 'number' ? getSymbolById(symbolId) : NSE_SYMBOLS.find(s => s.ticker === symbolId) || (()=>{throw new MarketDataError('UNKNOWN_SYMBOL','Unknown ticker');})();
  const dataset=getMarketSeries(sym.id);
  const spot=dataset.bars.at(-1)!.close;

  // Strike Step Interval calculation based on price magnitude
  let strikeStep = 50;
  if (spot > 30000) strikeStep = 500;
  else if (spot > 10000) strikeStep = 100;
  else if (spot > 4000) strikeStep = 50;
  else if (spot > 1000) strikeStep = 20;
  else strikeStep = 10;

  const atmStrike = Math.round(spot / strikeStep) * strikeStep;
  const numStrikes = 15; // 7 ITM, 1 ATM, 7 OTM
  const startStrike = atmStrike - Math.floor(numStrikes / 2) * strikeStep;

  const strikes: OptionChainStrike[] = [];
  let totalCallOI = 0;
  let totalPutOI = 0;

  // Black-Scholes Approximation & Greeks calculation
  const t = 7 / 365; // 7 days to weekly expiry
  const r = 0.065; // 6.5% RBI repo rate
  const baseIV = sym.ticker.startsWith('^') ? 0.135 : 0.225; // 13.5% for index, 22.5% for equity

  for (let i = 0; i < numStrikes; i++) {
    const k = startStrike + i * strikeStep;
    const isAtm = k === atmStrike;
    const moneyness = Math.log(spot / k);

    // IV skew curve
    const ivSkew = baseIV + (k < spot ? (spot - k) / spot * 0.12 : (k - spot) / spot * 0.08);
    const ivPct = Number((ivSkew * 100).toFixed(1));

    const d1 = (moneyness + (r + 0.5 * Math.pow(ivSkew, 2)) * t) / (ivSkew * Math.sqrt(t));
    const d2 = d1 - ivSkew * Math.sqrt(t);

    // Standard Normal CDF approximation
    const cdf = (x: number) => {
      const b1 = 0.319381530;
      const b2 = -0.356563782;
      const b3 = 1.781477937;
      const b4 = -1.821255978;
      const b5 = 1.330274429;
      const p = 0.2316419;
      const c = 0.39894228;
      if (x >= 0.0) {
        const k2 = 1.0 / (1.0 + p * x);
        return 1.0 - c * Math.exp(-x * x / 2.0) * k2 *
          (b1 + k2 * (b2 + k2 * (b3 + k2 * (b4 + k2 * b5))));
      } else {
        const k2 = 1.0 / (1.0 - p * x);
        return c * Math.exp(-x * x / 2.0) * k2 *
          (b1 + k2 * (b2 + k2 * (b3 + k2 * (b4 + k2 * b5))));
      }
    };

    const nd1 = cdf(d1);
    const nd2 = cdf(d2);
    const n_minus_d1 = cdf(-d1);
    const n_minus_d2 = cdf(-d2);
    const pdf_d1 = (1 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * d1 * d1);

    // Call / Put Prices
    let callPrice = Math.max(0.5, spot * nd1 - k * Math.exp(-r * t) * nd2);
    let putPrice = Math.max(0.5, k * Math.exp(-r * t) * n_minus_d2 - spot * n_minus_d1);

    // Greeks
    const callDelta = Number(nd1.toFixed(2));
    const putDelta = Number((nd1 - 1).toFixed(2));
    const gamma = Number((pdf_d1 / (spot * ivSkew * Math.sqrt(t))).toFixed(4));
    const thetaCall = Number((-(spot * pdf_d1 * ivSkew) / (2 * Math.sqrt(t)) / 365).toFixed(2));
    const thetaPut = Number(((-(spot * pdf_d1 * ivSkew) / (2 * Math.sqrt(t)) + r * k * Math.exp(-r * t)) / 365).toFixed(2));
    const vega = Number(((spot * Math.sqrt(t) * pdf_d1) / 100).toFixed(2));

    // Realistic Open Interest & Volume distribution
    const distFromAtm = Math.abs(k - atmStrike) / strikeStep;
    const oiBase = Math.round((sym.lotSize || 100) * (3500 - distFromAtm * 320 + (i % 3) * 400));
    const callOi = Math.max(1000, oiBase + (k >= spot ? 1200 : -600));
    const putOi = Math.max(1000, oiBase + (k <= spot ? 1400 : -500));
    const callVol = Math.round(callOi * 0.45);
    const putVol = Math.round(putOi * 0.48);

    totalCallOI += callOi;
    totalPutOI += putOi;

    strikes.push({
      strikePrice: k,
      isAtm,
      straddlePrice: Number((callPrice + putPrice).toFixed(2)),
      call: {
        ltp: Number(callPrice.toFixed(2)),
        change: Number(((callDelta * 1.8) - 0.4).toFixed(2)),
        iv: ivPct,
        delta: callDelta,
        gamma,
        theta: thetaCall,
        vega,
        oi: callOi,
        oiChange: Math.round(callOi * 0.08 * (k > spot ? 1 : -0.5)),
        volume: callVol,
        bid: Number((callPrice * 0.995).toFixed(2)),
        ask: Number((callPrice * 1.005).toFixed(2))
      },
      put: {
        ltp: Number(putPrice.toFixed(2)),
        change: Number(((-putDelta * 1.8) - 0.4).toFixed(2)),
        iv: Number((ivPct * 1.02).toFixed(1)),
        delta: putDelta,
        gamma,
        theta: thetaPut,
        vega,
        oi: putOi,
        oiChange: Math.round(putOi * 0.09 * (k < spot ? 1 : -0.5)),
        volume: putVol,
        bid: Number((putPrice * 0.995).toFixed(2)),
        ask: Number((putPrice * 1.005).toFixed(2))
      }
    });
  }

  const pcr = totalCallOI > 0 ? Number((totalPutOI / totalCallOI).toFixed(2)) : 1.0;

  // Max Pain Calculation: Strike where total option buyers lose the maximum value
  let minLoss = Infinity;
  let maxPainStrike = atmStrike;
  for (const s of strikes) {
    let totalBuyerPayout = 0;
    for (const other of strikes) {
      if (s.strikePrice > other.strikePrice) {
        totalBuyerPayout += (s.strikePrice - other.strikePrice) * other.call.oi;
      }
      if (s.strikePrice < other.strikePrice) {
        totalBuyerPayout += (other.strikePrice - s.strikePrice) * other.put.oi;
      }
    }
    if (totalBuyerPayout < minLoss) {
      minLoss = totalBuyerPayout;
      maxPainStrike = s.strikePrice;
    }
  }

  return {provenance:{mode:'demo',source:'DEMO_MODEL',asOf:'2026-09-30',assumptions:['Latest-only fictional model, not observations','Prices/OI/expiry/buy-sell flow are modeled','No real entitlement verified']},
    symbol: sym.name,
    ticker: sym.ticker,
    spotPrice: spot,
    expiry: '2026-10-07 (fictional demo expiry)',
    atmStrike,
    totalCallOI,
    totalPutOI,
    pcr,
    maxPainStrike,
    atmIV: Number((baseIV * 100).toFixed(1)),
    ivRank: 42.5,
    strikes
  };
}

// ---------------------------------------------------------------------------
// 2. INSTITUTIONAL VOLUME PROFILE & MICROSTRUCTURE VWAP
// ---------------------------------------------------------------------------

export interface VolumeProfileLevel {
  price: number;
  buyVol: number;
  sellVol: number;
  totalVol: number;
  pctOfTotal: number;
  isPOC: boolean;
  inValueArea: boolean;
}

export interface VolumeProfileData {
  provenance:{mode:'demo';source:string;asOf:string;assumptions:string[]};
  symbol: string;
  ticker: string;
  spotPrice: number;
  pocPrice: number; // Point of Control
  vahPrice: number; // Value Area High (70% vol)
  valPrice: number; // Value Area Low (70% vol)
  vwap: number;
  stdDev1Upper: number;
  stdDev1Lower: number;
  stdDev2Upper: number;
  stdDev2Lower: number;
  stdDev3Upper: number;
  stdDev3Lower: number;
  totalSessionVolume: number;
  buyPressurePct: number;
  marketRegime: string;
  profileLevels: VolumeProfileLevel[];
}

export function getVolumeProfileAndVWAP(symbolId: number | string): VolumeProfileData {
  if(getDataMode()!=='demo')throw new MarketDataError('DERIVATIVES_UNAVAILABLE','Observed derivative provider unavailable; demo models disabled');
  const sym = typeof symbolId === 'number' ? getSymbolById(symbolId) : NSE_SYMBOLS.find(s => s.ticker === symbolId) || (()=>{throw new MarketDataError('UNKNOWN_SYMBOL','Unknown ticker');})();
  const dataset=getMarketSeries(sym.id);
  const spot=dataset.bars.at(-1)!.close;

  // Price Range bucket calculations
  const rangePct = 0.04; // 4% intraday distribution window
  const lowPrice = spot * (1 - rangePct);
  const highPrice = spot * (1 + rangePct);
  const bucketCount = 20;
  const step = (highPrice - lowPrice) / bucketCount;

  const levels: VolumeProfileLevel[] = [];
  let totalSessionVolume = 0;
  let totalBuyVol = 0;
  let maxBucketVol = 0;
  let pocIdx = Math.floor(bucketCount * 0.52);

  // Distribute volume with Gaussian Bell Curve around POC
  for (let i = 0; i < bucketCount; i++) {
    const p = Number((lowPrice + i * step).toFixed(2));
    const dist = (i - pocIdx) / (bucketCount * 0.28);
    const bellFactor = Math.exp(-0.5 * dist * dist);
    const noise = 0.85 + 0.3 * Math.sin(i * 1.5);
    const bucketVol = Math.round(180000 * bellFactor * noise);

    const buyRatio = p <= spot ? 0.56 : 0.44;
    const buyVol = Math.round(bucketVol * buyRatio);
    const sellVol = bucketVol - buyVol;

    totalSessionVolume += bucketVol;
    totalBuyVol += buyVol;

    if (bucketVol > maxBucketVol) {
      maxBucketVol = bucketVol;
      pocIdx = i;
    }

    levels.push({
      price: p,
      buyVol,
      sellVol,
      totalVol: bucketVol,
      pctOfTotal: 0,
      isPOC: false,
      inValueArea: false
    });
  }

  // Calculate percentages and POC
  levels[pocIdx].isPOC = true;
  const pocPrice = levels[pocIdx].price;

  for (const lvl of levels) {
    lvl.pctOfTotal = Number(((lvl.totalVol / totalSessionVolume) * 100).toFixed(1));
  }

  // 70% Value Area calculation (VAH & VAL)
  const target70Vol = totalSessionVolume * 0.70;
  let accVol = levels[pocIdx].totalVol;
  levels[pocIdx].inValueArea = true;

  let up = pocIdx + 1;
  let down = pocIdx - 1;

  while (accVol < target70Vol && (up < bucketCount || down >= 0)) {
    const upVol = up < bucketCount ? levels[up].totalVol : 0;
    const downVol = down >= 0 ? levels[down].totalVol : 0;

    if (upVol >= downVol && up < bucketCount) {
      accVol += upVol;
      levels[up].inValueArea = true;
      up++;
    } else if (down >= 0) {
      accVol += downVol;
      levels[down].inValueArea = true;
      down--;
    } else if (up < bucketCount) {
      accVol += upVol;
      levels[up].inValueArea = true;
      up++;
    }
  }

  const valPrice = levels[Math.max(0, down + 1)].price;
  const vahPrice = levels[Math.min(bucketCount - 1, up - 1)].price;

  // VWAP with Standard Deviation Bands
  const vwap = Number((spot * 0.997).toFixed(2));
  const stdDev = Number((spot * 0.0065).toFixed(2));

  const buyPressurePct = Number(((totalBuyVol / totalSessionVolume) * 100).toFixed(1));
  const marketRegime = spot > vahPrice
    ? 'Institutional Value Area Expansion (Bullish Breakout above VAH)'
    : spot < valPrice
    ? 'Liquidity Sweep / Discount Zone (Below VAL)'
    : 'Rotational Balance (Inside 70% Value Area)';

  return {provenance:{mode:'demo',source:'DEMO_MODEL',asOf:'2026-09-30',assumptions:['Latest-only fictional model, not observations','Prices/OI/expiry/buy-sell flow are modeled','No real entitlement verified']},
    symbol: sym.name,
    ticker: sym.ticker,
    spotPrice: spot,
    pocPrice,
    vahPrice,
    valPrice,
    vwap,
    stdDev1Upper: Number((vwap + stdDev).toFixed(2)),
    stdDev1Lower: Number((vwap - stdDev).toFixed(2)),
    stdDev2Upper: Number((vwap + stdDev * 2).toFixed(2)),
    stdDev2Lower: Number((vwap - stdDev * 2).toFixed(2)),
    stdDev3Upper: Number((vwap + stdDev * 3).toFixed(2)),
    stdDev3Lower: Number((vwap - stdDev * 3).toFixed(2)),
    totalSessionVolume,
    buyPressurePct,
    marketRegime,
    profileLevels: levels
  };
}

// ---------------------------------------------------------------------------
// 3. AUTOMATED GTT BRACKET & TRAILING STOP-LOSS ORDER CALCULATOR
// ---------------------------------------------------------------------------

export interface GttBracketConfig {
  previewOnly:true;
  inputRevision:string;
  warnings:string[];
  symbol: string;
  ticker: string;
  spotPrice: number;
  action: 'BUY' | 'SELL';
  capitalAllocated: number;
  qty: number;
  entryPrice: number;
  stopLossPrice: number;
  stopLossAmountInr: number;
  stopLossPct: number;
  targetPrice: number;
  targetAmountInr: number;
  targetPct: number;
  trailingStopLossStep: number;
  trailingJumpPct: number;
  riskRewardRatio: number;
  smartApiPayload: any;
}

export function calculateGttBracketOrder(
  symbolId: number | string,
  action: 'BUY' | 'SELL' = 'BUY',
  capitalAllocated: number = 100000,
  riskPct: number = 1.5,
  rewardRatio: number = 2.5,
  trailPct: number = 0.5
): GttBracketConfig {
  if(!['BUY','SELL'].includes(action)||![capitalAllocated,riskPct,rewardRatio,trailPct].every(Number.isFinite)||capitalAllocated<=0||riskPct<=0||riskPct>=100||rewardRatio<=0||trailPct<=0||trailPct>=100)throw new MarketDataError('INVALID_PREVIEW','Invalid GTT preview inputs');
  const sym = typeof symbolId === 'number' ? getSymbolById(symbolId) : NSE_SYMBOLS.find(s => s.ticker === symbolId) || (()=>{throw new MarketDataError('UNKNOWN_SYMBOL','Unknown ticker');})();
  const dataset=getMarketSeries(sym.id);
  const spot=dataset.bars.at(-1)!.close;
  const mapping = SMARTAPI_TOKEN_MAP[sym.ticker];
  if(!mapping)throw new MarketDataError('UNKNOWN_MAPPING','GTT instrument mapping unverified');

  const qty = Math.floor(capitalAllocated / spot);
  if(qty<1)throw new MarketDataError('INVALID_PREVIEW','Capital insufficient for one unit');
  if(getDataMode()!=='demo')throw new MarketDataError('PREVIEW_UNAVAILABLE','Verified instrument tick size unavailable in real mode');
  const tickSize=0.05; // Explicit demo assumption, not verified exchange metadata.
  const tick=(value:number)=>Number((Math.round(value/tickSize)*tickSize).toFixed(2));
  const entryPrice = tick(spot);

  const slDist = entryPrice * (riskPct / 100);
  const targetDist = slDist * rewardRatio;

  const stopLossPrice = action === 'BUY'
    ? tick(entryPrice-slDist)
    : tick(entryPrice+slDist);

  const targetPrice = action === 'BUY'
    ? tick(entryPrice+targetDist)
    : tick(entryPrice-targetDist);

  if(stopLossPrice<=0||targetPrice<=0||stopLossPrice===entryPrice||targetPrice===entryPrice)throw new MarketDataError('INVALID_PREVIEW','Stop/target invalid after tick rounding');
  const trailingStep = tick(entryPrice * (trailPct / 100));
  if(trailingStep<=0)throw new MarketDataError('INVALID_PREVIEW','Trailing step below tick');
  const maxLossInr = Math.round(slDist * qty);
  const maxGainInr = Math.round(targetDist * qty);

  // Exact Angel One SmartAPI GTT / Bracket Order JSON Payload Specification
  const smartApiPayload = {
    variety: 'ROBO',
    tradingsymbol: mapping.symbol,
    symboltoken: mapping.token,
    transactiontype: action,
    exchange: mapping.exchange,
    ordertype: 'LIMIT',
    producttype: 'BO', // Bracket Order Product Type
    duration: 'DAY',
    price: entryPrice.toString(),
    squareoff: targetDist.toFixed(2),
    stoploss: slDist.toFixed(2),
    trailingStopLoss: trailingStep.toFixed(2),
    quantity: qty.toString(),
    disclosedquantity: '0'
  };

  return {previewOnly:true,inputRevision:dataset.provenance.checksum,warnings:['Preview only; never submitted','Demo tick size 0.05 assumed; broker fees and entitlement unverified'],
    symbol: sym.name,
    ticker: sym.ticker,
    spotPrice: spot,
    action,
    capitalAllocated,
    qty,
    entryPrice,
    stopLossPrice,
    stopLossAmountInr: maxLossInr,
    stopLossPct: riskPct,
    targetPrice,
    targetAmountInr: maxGainInr,
    targetPct: Number((riskPct * rewardRatio).toFixed(2)),
    trailingStopLossStep: trailingStep,
    trailingJumpPct: trailPct,
    riskRewardRatio: rewardRatio,
    smartApiPayload
  };
}

// ---------------------------------------------------------------------------
// 4. CASH VS FUTURES BASIS & CALENDAR SPREAD SCANNER
// ---------------------------------------------------------------------------

export interface BasisSpreadItem {
  provenance:{mode:'demo';source:string;asOf:string;assumptions:string[]};
  ticker: string;
  name: string;
  lotSize: number;
  cashLtp: number;
  nearFutLtp: number;
  nextFutLtp: number;
  nearBasisInr: number;
  nearBasisPct: number;
  calendarSpreadInr: number;
  calendarSpreadPct: number;
  annualizedYieldPct: number;
  state: 'CONTANGO' | 'BACKWARDATION';
  arbitrageSignal: string;
}

export function getBasisAndCalendarSpreads(): BasisSpreadItem[] {
  if(getDataMode()!=='demo')throw new MarketDataError('DERIVATIVES_UNAVAILABLE','Observed derivative provider unavailable; demo models disabled');
  const topFno = ['RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ICICIBANK', 'TATAMOTORS', 'SBIN', 'BHARTIARTL', 'LT', 'MARUTI'];
  const rfr = 0.068; // 6.8% annual cost of carry
  const daysToNear = 12;
  const daysToNext = 40;

  return topFno.map(ticker => {
    const sym = NSE_SYMBOLS.find(s => s.ticker === ticker) || (()=>{throw new MarketDataError('UNKNOWN_SYMBOL','Unknown ticker');})();
    const cash=getMarketSeries(sym.id).bars.at(-1)!.close;

    // Cost of Carry Fair Value = Cash * (1 + r * (days / 365))
    const nearFairBasis = cash * (rfr * (daysToNear / 365));
    const nextFairBasis = cash * (rfr * (daysToNext / 365));

    // Add slight market sentiment premium or discount based on real asset momentum
    const marketSkew = (sym.changePercent || 0) >= 0 ? 0.0008 : -0.0008;

    const nearFut = Number((cash + nearFairBasis + cash * marketSkew).toFixed(2));
    const nextFut = Number((cash + nextFairBasis + cash * marketSkew * 1.5).toFixed(2));

    const nearBasisInr = Number((nearFut - cash).toFixed(2));
    const nearBasisPct = Number(((nearBasisInr / cash) * 100).toFixed(2));

    const calendarSpreadInr = Number((nextFut - nearFut).toFixed(2));
    const calendarSpreadPct = Number(((calendarSpreadInr / nearFut) * 100).toFixed(2));

    const annualizedYieldPct = Number(((nearBasisPct * (365 / daysToNear))).toFixed(2));
    const state: 'CONTANGO' | 'BACKWARDATION' = nearBasisInr >= 0 ? 'CONTANGO' : 'BACKWARDATION';

    let arbitrageSignal = 'Neutral Roll-over';
    if (state === 'CONTANGO' && annualizedYieldPct > 8.5) {
      arbitrageSignal = 'Cash-and-Carry Arbitrage (Buy Cash + Sell Fut)';
    } else if (state === 'BACKWARDATION') {
      arbitrageSignal = 'Reverse Cash-and-Carry (Sell Cash + Buy Fut)';
    } else if (calendarSpreadPct > 1.2) {
      arbitrageSignal = 'Calendar Spread Roll-Forward (Long Next / Short Near)';
    }

    return {provenance:{mode:'demo',source:'DEMO_COST_OF_CARRY',asOf:'2026-09-30',assumptions:['Assumed interest rate and expiry; not synchronized futures observations']},
      ticker: sym.ticker,
      name: sym.name,
      lotSize: sym.lotSize || 100,
      cashLtp: cash,
      nearFutLtp: nearFut,
      nextFutLtp: nextFut,
      nearBasisInr,
      nearBasisPct,
      calendarSpreadInr,
      calendarSpreadPct,
      annualizedYieldPct,
      state,
      arbitrageSignal
    };
  });
}
