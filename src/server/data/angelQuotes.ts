import type { SymbolMeta } from '../../shared/strategy/types';
import { ALL_SYMBOLS } from './symbols';
import { resolveAngelInstrument, type AngelInstrument } from './angelSymbols';
import { getSmartApiCredentials, getSmartApiSession } from './smartApi';
import { serverPublicIp } from './publicIp';
import { MarketDataError } from './marketSeries';

/**
 * Angel One SmartAPI batch quote client (read-only).
 *
 * Official docs (retrieved 2026-12-15):
 * - POST /rest/secure/angelbroking/market/v1/quote/ supports LTP, OHLC and FULL
 *   modes and up to 50 symbols per request.
 * - The quote page states 50 symbols/request at 1 request/second. The rate
 *   table lists 10/second, 500/minute and 5,000/hour. Stragy follows the
 *   stricter documented cadence (1.1s spacing) and keeps batches at 50 tokens.
 * - No orders, positions or account mutations are implemented here.
 */
const QUOTE_ENDPOINT = 'https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/';
const QUOTE_TIMEOUT_MS = 15_000;
const LOGIN_TIMEOUT_MS = 15_000;
export const ANGEL_QUOTE_MAX_SYMBOLS = 50;
export const ANGEL_QUOTE_SPACING_MS = 1_100;
const RATE_LIMIT_RETRIES = 1;
const RATE_LIMIT_RETRY_MS = 1_200;

export type AngelQuoteExchangeTokens = Record<string, string[]>;

export interface AngelQuoteDepthLevel {
  price: number | null;
  quantity: number | null;
  orders: number | null;
}

export interface AngelQuote {
  exchange: string;
  tradingSymbol: string;
  symbolToken: string;
  ltp: number;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  lastTradeQty: number | null;
  exchFeedTime: string | null;
  exchTradeTime: string | null;
  netChange: number | null;
  percentChange: number | null;
  avgPrice: number | null;
  tradeVolume: number | null;
  openInterest: number | null;
  upperCircuit: number | null;
  lowerCircuit: number | null;
  totalBuyQty: number | null;
  totalSellQty: number | null;
  week52High: number | null;
  week52Low: number | null;
  depth: { buy: AngelQuoteDepthLevel[]; sell: AngelQuoteDepthLevel[] };
}

export interface AngelQuoteForSymbol {
  symbolId: number;
  ticker: string;
  name: string;
  exchange: string;
  sector: string;
  quote: AngelQuote;
}

export interface AngelQuoteResult {
  source: 'ANGEL_SMARTAPI';
  requested: number;
  fetched: number;
  requests: number;
  fetchedAt: string;
  quotes: AngelQuoteForSymbol[];
  missing: { symbolId: number; ticker: string; reason: string }[];
  warnings: string[];
}

let nextQuoteAt = 0;
let quoteQueue: Promise<unknown> = Promise.resolve();

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new MarketDataError('PROVIDER_TIMEOUT', 'Angel quote request was cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new MarketDataError('PROVIDER_TIMEOUT', 'Angel quote request was cancelled'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function paceQuote(signal: AbortSignal): Promise<void> {
  const slot = quoteQueue.then(async () => {
    const wait = Math.max(0, nextQuoteAt - Date.now());
    if (wait) await sleep(wait, signal);
    nextQuoteAt = Math.max(Date.now(), nextQuoteAt) + ANGEL_QUOTE_SPACING_MS;
  });
  quoteQueue = slot.catch(() => undefined);
  await slot;
}

function timedSignal(signal: AbortSignal, timeoutMs: number): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    },
  };
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function parseDepthLevels(raw: unknown): AngelQuoteDepthLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: AngelQuoteDepthLevel[] = [];
  for (const item of raw.slice(0, 5)) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const price = numberOrNull(row.price);
    const quantity = numberOrNull(row.quantity ?? row.qty);
    const orders = numberOrNull(row.orders);
    if (price === null && quantity === null && orders === null) continue;
    levels.push({ price, quantity, orders });
  }
  return levels;
}

/**
 * Pure parser for the documented FULL/LTP/OHLC quote response shape. Rows with
 * no usable token/exchange/LTP are skipped; no missing quote value is invented.
 */
export function parseAngelQuotes(payload: unknown): AngelQuote[] {
  const root = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const data = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : {};
  const fetched = Array.isArray(data.fetched) ? data.fetched : [];
  const quotes: AngelQuote[] = [];
  for (const raw of fetched) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const exchange = stringOrNull(row.exchange)?.toUpperCase() ?? '';
    const symbolToken = stringOrNull(row.symbolToken ?? row.symboltoken) ?? '';
    const tradingSymbol = stringOrNull(row.tradingSymbol ?? row.tradingsymbol) ?? '';
    const ltp = numberOrNull(row.ltp);
    if (!exchange || !symbolToken || !tradingSymbol || ltp === null || ltp <= 0) continue;
    const depth = row.depth && typeof row.depth === 'object'
      ? row.depth as Record<string, unknown>
      : {};
    quotes.push({
      exchange,
      tradingSymbol,
      symbolToken,
      ltp,
      open: numberOrNull(row.open),
      high: numberOrNull(row.high),
      low: numberOrNull(row.low),
      prevClose: numberOrNull(row.close),
      lastTradeQty: numberOrNull(row.lastTradeQty),
      exchFeedTime: stringOrNull(row.exchFeedTime),
      exchTradeTime: stringOrNull(row.exchTradeTime),
      netChange: numberOrNull(row.netChange),
      percentChange: numberOrNull(row.percentChange),
      avgPrice: numberOrNull(row.avgPrice),
      tradeVolume: numberOrNull(row.tradeVolume),
      openInterest: numberOrNull(row.opnInterest ?? row.openInterest),
      upperCircuit: numberOrNull(row.upperCircuit),
      lowerCircuit: numberOrNull(row.lowerCircuit),
      totalBuyQty: numberOrNull(row.totBuyQuan ?? row.totalBuyQty),
      totalSellQty: numberOrNull(row.totSellQuan ?? row.totalSellQty),
      week52High: numberOrNull(row['52WeekHigh']),
      week52Low: numberOrNull(row['52WeekLow']),
      depth: {
        buy: parseDepthLevels(depth.buy),
        sell: parseDepthLevels(depth.sell),
      },
    });
  }
  return quotes;
}

/** Deduplicate instruments and split exchange tokens into <=50-token batches. */
export function buildAngelQuoteBatches(instruments: readonly AngelInstrument[]): AngelQuoteExchangeTokens[] {
  const grouped: Record<string, string[]> = {};
  const seen = new Set<string>();
  for (const instrument of instruments) {
    const exchange = instrument.exchange.toUpperCase();
    const token = String(instrument.token).trim();
    if (!exchange || !/^\d{1,12}$/.test(token)) continue;
    const key = `${exchange}:${token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    (grouped[exchange] ??= []).push(token);
  }
  const batches: AngelQuoteExchangeTokens[] = [];
  let current: AngelQuoteExchangeTokens = {};
  let count = 0;
  for (const [exchange, tokens] of Object.entries(grouped)) {
    for (const token of tokens) {
      if (count >= ANGEL_QUOTE_MAX_SYMBOLS) {
        batches.push(current);
        current = {};
        count = 0;
      }
      (current[exchange] ??= []).push(token);
      count++;
    }
  }
  if (count) batches.push(current);
  return batches;
}

function responseMessage(payload: any, rawText: string): string {
  return typeof payload?.message === 'string' && payload.message
    ? payload.message
    : rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}

function isRateLimited(response: Response, payload: any, rawText: string): boolean {
  return response.status === 429 || /exceed(?:ing)?\s+access\s+rate|rate\s+limit/i.test(responseMessage(payload, rawText));
}

function mapQuoteError(response: Response, payload: any, rawText = ''): never {
  const message = responseMessage(payload, rawText);
  if (isRateLimited(response, payload, rawText)) {
    throw new MarketDataError('PROVIDER_RATE_LIMITED', 'Angel One is rate limiting quote requests. Try again shortly.', Date.now() + 60_000);
  }
  if (response.status === 401 || /invalid\s+(?:token|session)|auth(?:entication)?\s+failed|login\s+failed|api\s*key/i.test(message)) {
    throw new MarketDataError('PROVIDER_AUTH_FAILED', 'Angel One rejected the quote request. Check the SMARTAPI/ANGEL credentials and IP whitelist.');
  }
  if (response.status === 403) {
    throw new MarketDataError('PROVIDER_UNAVAILABLE', `Angel One rejected the quote request (HTTP 403${message ? `: ${message}` : ''}). Check the SmartAPI app's IP restriction and ANGEL_PUBLIC_IP.`);
  }
  throw new MarketDataError('PROVIDER_UNAVAILABLE', `Angel One quote request failed (HTTP ${response.status}${message ? `: ${message}` : ''}).`);
}

async function fetchAngelQuoteBatch(
  exchangeTokens: AngelQuoteExchangeTokens,
  signal: AbortSignal,
  session: NonNullable<Awaited<ReturnType<typeof getSmartApiSession>>>,
  credentials: ReturnType<typeof getSmartApiCredentials>,
  publicIp: string,
  onRequest: () => void,
): Promise<AngelQuote[]> {
  let lastRateLimit: { response: Response; payload: any; rawText: string } | undefined;
  for (let attempt = 0; attempt <= RATE_LIMIT_RETRIES; attempt++) {
    await paceQuote(signal);
    const timeout = timedSignal(signal, QUOTE_TIMEOUT_MS);
    try {
      onRequest();
      const response = await fetch(QUOTE_ENDPOINT, {
        method: 'POST',
        signal: timeout.signal,
        headers: {
          Authorization: `Bearer ${session.jwtToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': '192.168.1.1',
          'X-ClientPublicIP': publicIp,
          'X-MACAddress': 'fe80::1',
          'X-PrivateKey': credentials.apiKey,
        },
        body: JSON.stringify({ mode: 'FULL', exchangeTokens }),
      });
      const rawText = await response.text();
      let payload: any = null;
      try {
        payload = rawText ? JSON.parse(rawText) : null;
      } catch {
        payload = null;
      }
      if (isRateLimited(response, payload, rawText) && attempt < RATE_LIMIT_RETRIES) {
        lastRateLimit = { response, payload, rawText };
        timeout.dispose();
        await sleep(RATE_LIMIT_RETRY_MS * (attempt + 1), signal);
        continue;
      }
      if (!response.ok || !payload?.status || !payload?.data) mapQuoteError(response, payload, rawText);
      return parseAngelQuotes(payload);
    } catch (error) {
      if (signal.aborted) throw new MarketDataError('PROVIDER_TIMEOUT', 'Angel quote request was cancelled');
      if (error instanceof MarketDataError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        throw new MarketDataError('PROVIDER_TIMEOUT', 'Angel quote request timed out');
      }
      throw new MarketDataError('PROVIDER_UNAVAILABLE', 'Angel One quote service could not be reached.');
    } finally {
      timeout.dispose();
    }
  }
  if (lastRateLimit) mapQuoteError(lastRateLimit.response, lastRateLimit.payload, lastRateLimit.rawText);
  throw new MarketDataError('PROVIDER_RATE_LIMITED', 'Angel One is rate limiting quote requests. Try again shortly.', Date.now() + 60_000);
}

export async function fetchAngelQuotes(
  instruments: readonly AngelInstrument[],
  signal: AbortSignal,
): Promise<{ quotes: AngelQuote[]; requests: number; fetchedAt: string }> {
  const batches = buildAngelQuoteBatches(instruments);
  if (!batches.length) return { quotes: [], requests: 0, fetchedAt: new Date().toISOString() };
  const session = await Promise.race([
    getSmartApiSession(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new MarketDataError('PROVIDER_TIMEOUT', 'Angel One login timed out')), LOGIN_TIMEOUT_MS)),
  ]);
  if (!session) {
    throw new MarketDataError(
      'PROVIDER_AUTH_FAILED',
      'Angel One is not configured. Set SMARTAPI_API_KEY, SMARTAPI_CLIENT_CODE, SMARTAPI_PASSWORD and SMARTAPI_TOTP_KEY (or the ANGEL_* aliases).',
    );
  }
  const credentials = getSmartApiCredentials();
  const publicIp = await serverPublicIp();
  if (!publicIp) {
    throw new MarketDataError('PROVIDER_AUTH_FAILED', "Could not determine this server's public IP for Angel One SmartAPI. Set ANGEL_PUBLIC_IP.");
  }
  const quotes: AngelQuote[] = [];
  let requests = 0;
  for (const batch of batches) {
    if (signal.aborted) throw new MarketDataError('PROVIDER_TIMEOUT', 'Angel quote request was cancelled');
    const rows = await fetchAngelQuoteBatch(batch, signal, session, credentials, publicIp, () => { requests++; });
    quotes.push(...rows);
  }
  return { quotes, requests, fetchedAt: new Date().toISOString() };
}

export async function fetchAngelQuotesForSymbolIds(
  symbolIds: readonly number[],
  signal: AbortSignal,
): Promise<AngelQuoteResult> {
  const unique = [...new Set(symbolIds)];
  if (!unique.length) throw new MarketDataError('INVALID_REQUEST', 'Provide at least one symbol id for a quote poll.');
  if (unique.length > ANGEL_QUOTE_MAX_SYMBOLS) {
    throw new MarketDataError('INVALID_REQUEST', `At most ${ANGEL_QUOTE_MAX_SYMBOLS} symbols can be quoted per request.`);
  }
  if (unique.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new MarketDataError('INVALID_REQUEST', 'Every symbol id must be a positive integer.');
  }
  const symbols = unique.map(id => {
    const symbol = ALL_SYMBOLS.find(row => row.id === id) as SymbolMeta | undefined;
    if (!symbol) throw new MarketDataError('UNKNOWN_SYMBOL', `Unknown symbol ID: ${id}`);
    return symbol;
  });
  const missing: AngelQuoteResult['missing'] = [];
  const resolved: { key: string; instrument: AngelInstrument; symbol: SymbolMeta }[] = [];
  for (const symbol of symbols) {
    try {
      const instrument = await resolveAngelInstrument(symbol.ticker, { signal });
      resolved.push({ key: `${instrument.exchange.toUpperCase()}:${instrument.token}`, instrument, symbol });
    } catch (error) {
      if (signal.aborted) throw new MarketDataError('PROVIDER_TIMEOUT', 'Angel quote request was cancelled');
      missing.push({
        symbolId: symbol.id,
        ticker: symbol.ticker,
        reason: error instanceof Error ? error.message : 'ANGEL_MAPPING_UNAVAILABLE',
      });
    }
  }
  if (!resolved.length) {
    return {
      source: 'ANGEL_SMARTAPI', requested: unique.length, fetched: 0, requests: 0,
      fetchedAt: new Date().toISOString(), quotes: [], missing,
      warnings: [
        "Owner's Angel One SmartAPI entitlement; Fyers was not used and no price was generated.",
      ],
    };
  }
  const fetched = await fetchAngelQuotes(resolved.map(row => row.instrument), signal);
  const byKey = new Map(fetched.quotes.map(quote => [`${quote.exchange.toUpperCase()}:${quote.symbolToken}`, quote]));
  const quotes: AngelQuoteForSymbol[] = [];
  for (const row of resolved) {
    const quote = byKey.get(row.key);
    if (!quote) {
      missing.push({ symbolId: row.symbol.id, ticker: row.symbol.ticker, reason: 'QUOTE_NOT_RETURNED' });
      continue;
    }
    quotes.push({
      symbolId: row.symbol.id, ticker: row.symbol.ticker, name: row.symbol.name,
      exchange: row.symbol.exchange, sector: row.symbol.sector, quote,
    });
  }
  quotes.sort((a, b) => symbolIds.indexOf(a.symbolId) - symbolIds.indexOf(b.symbolId));
  return {
    source: 'ANGEL_SMARTAPI',
    requested: unique.length,
    fetched: quotes.length,
    requests: fetched.requests,
    fetchedAt: fetched.fetchedAt,
    quotes,
    missing,
    warnings: [
      "Owner's Angel One SmartAPI entitlement; Angel One redistribution terms apply to any public display",
      'Polled FULL quote snapshot from Angel One SmartAPI; not a streamed tick and not historical bars',
      'Quote values use the broker response as-is; verify freshness from exchTradeTime/exchFeedTime and fetchedAt',
    ],
  };
}
