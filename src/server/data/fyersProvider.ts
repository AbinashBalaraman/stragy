import type { OHLCVBar } from '../../shared/strategy/types';
import { MarketDataError, type MarketProvider, type ProviderObservation } from './marketSeries';
import { cachedEvidence, readDailyCache, writeDailyCache } from './dailyCache';
import { FyersRequestError, fetchFyersHistory, toFyersSymbol } from './fyersClient';
import { getSymbolById } from './symbols';

/**
 * Fyers API v2 daily-candle provider.
 *
 * The working Fyers client comes from the tickradar repository. It is wrapped
 * in Stragy's MarketProvider contract with a verified daily cache and a small
 * request pacer so a 50-symbol snapshot does not burst the broker API.
 */
const HISTORY_DAYS = 900;
const REQUEST_SPACING_MS = 250;

let nextRequestAt = 0;
let paceQueue: Promise<unknown> = Promise.resolve();

function istDate(ms = Date.now()): string {
  return new Date(ms + 19_800_000).toISOString().slice(0, 10);
}
function afterMarketClose(ms = Date.now()): boolean {
  const ist = new Date(ms + 19_800_000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes() >= 15 * 60 + 30;
}
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new MarketDataError('PROVIDER_TIMEOUT', 'Fyers request was cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new MarketDataError('PROVIDER_TIMEOUT', 'Fyers request was cancelled'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
async function pace(signal: AbortSignal): Promise<void> {
  const slot = paceQueue.then(async () => {
    const wait = Math.max(0, nextRequestAt - Date.now());
    if (wait) await sleep(wait, signal);
    nextRequestAt = Math.max(Date.now(), nextRequestAt) + REQUEST_SPACING_MS;
  });
  paceQueue = slot.catch(() => undefined);
  await slot;
}

function mapProvisioningError(error: unknown): never {
  if (error instanceof FyersRequestError) {
    if (error.rateLimited) throw new MarketDataError('PROVIDER_RATE_LIMITED', error.message, error.retryAfterMs);
    if (error.authFailure) throw new MarketDataError('PROVIDER_AUTH_FAILED', error.message);
    if (error.code === 'TIMEOUT') throw new MarketDataError('PROVIDER_TIMEOUT', error.message);
    throw new MarketDataError('PROVIDER_UNAVAILABLE', error.message);
  }
  throw error;
}

function evidence(ticker: string, exchange: 'NSE' | 'BSE', providerSymbol: string, bars: OHLCVBar[], cached: boolean): ProviderObservation['evidence'] {
  const latest = bars[bars.length - 1];
  return {
    source: 'FYERS_API',
    providerSymbol,
    exchangeTimezone: 'Asia/Kolkata',
    providerMarketTime: new Date(latest.timestamp).toISOString(),
    adjustment: `Provider-adjusted ${exchange} daily OHLCV from Fyers API v2 (split/bonus adjustments provider-observed; dividend treatment unverified)`,
    freshness: latest.date === istDate() ? 'same-day-broker-close' : 'last-completed-session',
    calendarVersion: 'provider-observed-sessions',
    warnings: [
      "Owner's Fyers API entitlement; Fyers terms apply to any public display",
      'End-of-day daily bars only, not a live tick stream',
      'Fyers access tokens expire; refresh FYERS_ACCESS_TOKEN when authentication fails',
      'Adjustment basis is provider-observed, not exchange-certified: splits/bonuses may be retroactively adjusted; dividends may not be',
      ...(cached ? ['Served from the local Fyers daily cache; zero broker history requests were made'] : []),
    ],
  };
}

export function createFyersProvider(): MarketProvider {
  return {
    name: 'FYERS_API',
    async load(id: number, signal: AbortSignal): Promise<ProviderObservation> {
      const symbol = getSymbolById(id);
      const exchange = symbol.exchange === 'BSE' ? 'BSE' : 'NSE';
      const cached = await readDailyCache('fyers', id, symbol.ticker);
      if (cached) {
        const latest = cached.bars[cached.bars.length - 1];
        return cachedEvidence({ ...cached, evidence: { ...cached.evidence, freshness: latest?.date === istDate() ? 'same-day-broker-close' : 'last-completed-session' } }, 'Served from the local Fyers daily cache; zero broker history requests were made.');
      }
      const providerSymbol = toFyersSymbol(symbol.ticker, exchange);
      const to = istDate();
      const from = istDate(Date.now() - HISTORY_DAYS * 86_400_000);
      await pace(signal);
      let result: Awaited<ReturnType<typeof fetchFyersHistory>>;
      try {
        result = await fetchFyersHistory(providerSymbol, from, to, signal, '1D');
      } catch (error) {
        mapProvisioningError(error);
      }
      const today = istDate();
      const includeToday = afterMarketClose();
      const bars = result.bars.filter(bar => bar.date < today || (bar.date === today && includeToday));
      if (!bars.length) throw new MarketDataError('PROVIDER_UNAVAILABLE', 'Fyers returned no completed daily bars.');
      const observation: ProviderObservation = {
        bars,
        fetchedAt: new Date().toISOString(),
        evidence: evidence(symbol.ticker, exchange, providerSymbol, bars, false),
      };
      await writeDailyCache('fyers', id, symbol.ticker, observation);
      return observation;
    },
  };
}
