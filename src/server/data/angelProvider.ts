import type { OHLCVBar } from '../../shared/strategy/types';
import { getSmartApiCredentials, getSmartApiSession } from './smartApi';
import { resolveAngelInstrument, type AngelInstrument } from './angelSymbols';
import { MarketDataError, type MarketProvider, type ProviderObservation } from './marketSeries';
import { cachedEvidence, readDailyCache, writeDailyCache } from './dailyCache';
import { getSymbolById } from './symbols';
import { serverPublicIp } from './publicIp';

/**
 * Angel One SmartAPI daily-candle provider.
 *
 * The legacy SmartAPI helpers in smartApi.ts already own login/TOTP. This
 * adapter adds the missing pieces for the market path: a dynamic ticker ->
 * token resolver, daily-candle history, a provider-share request pacer and a
 * verified daily cache. It is read-only and never places orders.
 */

const CANDLE_ENDPOINT = 'https://apiconnect.angelbroking.com/rest/secure/angelbroking/historical/v1/getCandleData';
const CANDLE_TIMEOUT_MS = 15_000;
const LOGIN_TIMEOUT_MS = 15_000;
// Live QA showed ~24 successful candles then 403 when paced at 2.5s
// (~24/min). Stay under the effective ceiling at 3.3s (~18/min), retry the
// same symbol twice with a short backoff, and only enter the shared fail-fast
// cooldown if those retries are exhausted.
const CANDLE_SPACING_MS = 3_300;
const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_RETRY_MS = 1_000;
// Angel SmartAPI allows up to 2,000 days per ONE_DAY candle request. Fetch
// 1,995 calendar days so the 09:15..15:30 IST bounds stay inside the cap while
// giving backtests ~5.4 years of history in the same single request per symbol.
export const ANGEL_HISTORY_DAYS = 1_995;

let nextCandleAt = 0;
let paceQueue: Promise<unknown> = Promise.resolve();

function istDate(ms = Date.now()): string {
  return new Date(ms + 19_800_000).toISOString().slice(0, 10);
}
function afterMarketClose(ms = Date.now()): boolean {
  const ist = new Date(ms + 19_800_000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes() >= 15 * 60 + 30;
}
function angelDate(ms: number, time: string): string {
  return `${new Date(ms + 19_800_000).toISOString().slice(0, 10)} ${time}`;
}
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new MarketDataError('PROVIDER_TIMEOUT', 'Angel request was cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new MarketDataError('PROVIDER_TIMEOUT', 'Angel request was cancelled'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
async function pace(signal: AbortSignal): Promise<void> {
  const slot = paceQueue.then(async () => {
    // Keep the shared candle cadence. A sporadic 403 is retried for the same
    // symbol and must not put every later symbol into a fail-fast cooldown.
    const wait = Math.max(0, nextCandleAt - Date.now());
    if (wait) await sleep(wait, signal);
    nextCandleAt = Math.max(Date.now(), nextCandleAt) + CANDLE_SPACING_MS;
  });
  paceQueue = slot.catch(() => undefined);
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

function responseMessage(payload: any, rawText: string): string {
  return typeof payload?.message === 'string' && payload.message
    ? payload.message
    : rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}
function isRateLimited(response: Response, payload: any, rawText: string): boolean {
  return response.status === 429 || /exceed(?:ing)?\s+access\s+rate|rate\s+limit/i.test(responseMessage(payload, rawText));
}

function mapError(response: Response, payload: any, rawText = ''): never {
  const message = responseMessage(payload, rawText);
  // Angel returns 403 "Access denied because of exceeding access rate" when the
  // per-client candle budget is exhausted. A 60s cooldown stops a cascade.
  if (isRateLimited(response, payload, rawText)) {
    throw new MarketDataError('PROVIDER_RATE_LIMITED', 'Angel One is rate limiting candle requests. Try again shortly.', Date.now() + 60_000);
  }
  if (response.status === 401 || /invalid\s+(?:token|session)|auth(?:entication)?\s+failed|login\s+failed|api\s*key/i.test(message)) {
    throw new MarketDataError('PROVIDER_AUTH_FAILED', 'Angel One rejected the request. Check the SMARTAPI/ANGEL credentials and IP whitelist.');
  }
  if (response.status === 403) {
    throw new MarketDataError('PROVIDER_UNAVAILABLE', `Angel One rejected the request (HTTP 403${message ? `: ${message}` : ''}). Check the SmartAPI app's IP restriction and ANGEL_PUBLIC_IP.`);
  }
  throw new MarketDataError(
    'PROVIDER_UNAVAILABLE',
    `Angel One candle request failed (HTTP ${response.status}${message ? `: ${message}` : ''}).`,
  );
}

/** Keep only well-formed daily bars; never repair or synthesize a bad provider row. */
export function sanitizeAngelBars(bars: readonly OHLCVBar[]): { bars: OHLCVBar[]; omitted: number } {
  const out: OHLCVBar[] = [];
  let previous = '';
  for (const bar of bars) {
    if (!bar || !/^\d{4}-\d{2}-\d{2}$/.test(bar.date) || bar.date <= previous) continue;
    if (![bar.timestamp, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite)) continue;
    if (Math.min(bar.open, bar.high, bar.low, bar.close) <= 0 || bar.volume < 0) continue;
    if (bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close) || bar.low > bar.high) continue;
    out.push(bar);
    previous = bar.date;
  }
  return { bars: out, omitted: bars.length - out.length };
}

async function fetchAngelCandles(instrument: AngelInstrument, signal: AbortSignal): Promise<{ bars: OHLCVBar[]; skipped: number }> {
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
    throw new MarketDataError('PROVIDER_AUTH_FAILED', 'Could not determine this server\'s public IP for Angel One SmartAPI. Set ANGEL_PUBLIC_IP.');
  }
  const to = Date.now();
  const from = to - ANGEL_HISTORY_DAYS * 86_400_000;
  let lastRateLimit: { response: Response; payload: any; rawText: string } | undefined;
  for (let attempt = 0; attempt <= RATE_LIMIT_RETRIES; attempt++) {
    await pace(signal);
    const timeout = timedSignal(signal, CANDLE_TIMEOUT_MS);
    try {
      const response = await fetch(CANDLE_ENDPOINT, {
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
        body: JSON.stringify({
          exchange: instrument.exchange,
          symboltoken: instrument.token,
          interval: 'ONE_DAY',
          fromdate: angelDate(from, '09:15'),
          todate: angelDate(to, '15:30'),
        }),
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
      if (!response.ok || !payload?.status || !Array.isArray(payload.data)) mapError(response, payload, rawText);
      const today = istDate();
      const includeToday = afterMarketClose();
      const byDate = new Map<string, OHLCVBar>();
      let skipped = 0;
      for (const row of payload.data as unknown[]) {
        if (!Array.isArray(row) || row.length < 6) { skipped++; continue; }
        const timestamp = Date.parse(String(row[0]));
        const date = String(row[0] ?? '').slice(0, 10);
        if (!Number.isFinite(timestamp) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { skipped++; continue; }
        const [open, high, low, close, volume] = row.slice(1, 6).map(Number);
        if (![open, high, low, close, volume].every(Number.isFinite)) { skipped++; continue; }
        if (Math.min(open, high, low, close) <= 0 || volume < 0 || high < Math.max(open, close) || low > Math.min(open, close) || low > high) { skipped++; continue; }
        if (date > today || (date === today && !includeToday)) continue;
        byDate.set(date, { date, timestamp, open, high, low, close, volume });
      }
      const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
      if (!bars.length) throw new MarketDataError('PROVIDER_UNAVAILABLE', 'Angel One returned no completed daily bars.');
      return { bars, skipped };
    } catch (error) {
      if (signal.aborted) throw new MarketDataError('PROVIDER_TIMEOUT', 'Angel request was cancelled');
      if (error instanceof Error && error.name === 'AbortError') throw new MarketDataError('PROVIDER_TIMEOUT', 'Angel candle request timed out');
      throw error;
    } finally {
      timeout.dispose();
    }
  }
  // All bounded retries were rate-limited: remember the cooldown and report it.
  if (lastRateLimit) mapError(lastRateLimit.response, lastRateLimit.payload, lastRateLimit.rawText);
  throw new MarketDataError('PROVIDER_RATE_LIMITED', 'Angel One is rate limiting candle requests. Try again shortly.', Date.now() + 60_000);
}

function evidence(instrument: AngelInstrument, bars: OHLCVBar[], cached: boolean, skipped = 0): ProviderObservation['evidence'] {
  const latest = bars[bars.length - 1];
  return {
    source: 'ANGEL_SMARTAPI',
    providerSymbol: `${instrument.exchange}:${instrument.token}`,
    exchangeTimezone: 'Asia/Kolkata',
    providerMarketTime: new Date(latest.timestamp).toISOString(),
    adjustment: `Provider-adjusted ${instrument.exchange} daily OHLCV from Angel One SmartAPI (split/bonus adjustments observed; dividend treatment unverified)`,
    freshness: latest.date === istDate() ? 'same-day-broker-close' : 'last-completed-session',
    calendarVersion: 'provider-observed-sessions',
    warnings: [
      "Owner's Angel One SmartAPI entitlement; Angel One redistribution terms apply to any public display",
      'End-of-day daily bars only, not an exchange tick stream',
      'Adjustment basis is provider-observed, not exchange-certified: splits/bonuses appear retroactively adjusted; dividends may not be',
      ...(skipped ? [`${skipped} invalid provider row(s) omitted without synthesis`] : []),
      ...(cached ? ['Served from the local Angel daily cache; zero broker candle requests were made'] : []),
    ],
  };
}

export function createAngelProvider(): MarketProvider {
  return {
    name: 'ANGEL_SMARTAPI',
    async load(id: number, signal: AbortSignal): Promise<ProviderObservation> {
      const symbol = getSymbolById(id);
      const cached = await readDailyCache('angel', id, symbol.ticker);
      if (cached) {
        const cleaned = sanitizeAngelBars(cached.bars);
        if (!cleaned.bars.length) throw new MarketDataError('INVALID_BARS', 'Angel One cached history has no valid OHLCV rows.');
        const latest = cleaned.bars[cleaned.bars.length - 1];
        const observation: ProviderObservation = {
          ...cached,
          bars: cleaned.bars,
          evidence: {
            ...cached.evidence,
            freshness: latest?.date === istDate() ? 'same-day-broker-close' : 'last-completed-session',
            warnings: [
              ...cached.evidence.warnings,
              ...(cleaned.omitted ? [`${cleaned.omitted} invalid cached row(s) omitted without synthesis`] : []),
            ],
          },
        };
        if (cleaned.omitted) await writeDailyCache('angel', id, symbol.ticker, observation);
        return cachedEvidence(observation, 'Served from the local Angel daily cache; zero broker candle requests were made.');
      }
      const instrument = await resolveAngelInstrument(symbol.ticker, { signal });
      const { bars, skipped } = await fetchAngelCandles(instrument, signal);
      const observation: ProviderObservation = {
        bars,
        fetchedAt: new Date().toISOString(),
        evidence: evidence(instrument, bars, false, skipped),
      };
      await writeDailyCache('angel', id, symbol.ticker, observation);
      return observation;
    },
  };
}
