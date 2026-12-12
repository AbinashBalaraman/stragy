import type { OHLCVBar } from '../../shared/strategy/types';

/**
 * Minimal read-only Fyers API v2 client, ported from the working tickradar
 * implementation. Daily candles and status only; no orders, positions or
 * profile endpoints are present.
 *
 * Fyers requires a short-lived access token. `FYERS_ACCESS_TOKEN` is the
 * authoritative variable; `FYERS_CLIENT_ID`/`FYERS_SECRET_KEY` are reported in
 * status but are not enough to mint a token without the daily OAuth callback.
 */
export interface FyersStatus {
  provider: 'Fyers API v2';
  configured: boolean;
  tokenPresent: boolean;
  clientIdPresent: boolean;
  authStatus: 'TOKEN_PRESENT' | 'NOT_CONFIGURED';
  message: string;
}

export class FyersRequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public rateLimited = false,
    public authFailure = false,
    public retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'FyersRequestError';
  }
}

const FYERS_DATA = 'https://api.fyers.in/v2/data';
const REQUEST_TIMEOUT_MS = 15_000;

export function isFyersConfigured(): boolean {
  return Boolean(process.env.FYERS_ACCESS_TOKEN?.trim() || process.env.FYERS_CLIENT_ID?.trim());
}

export function getFyersStatus(): FyersStatus {
  const token = Boolean(process.env.FYERS_ACCESS_TOKEN?.trim());
  const clientId = Boolean(process.env.FYERS_CLIENT_ID?.trim());
  return {
    provider: 'Fyers API v2',
    configured: token || clientId,
    tokenPresent: token,
    clientIdPresent: clientId,
    authStatus: token ? 'TOKEN_PRESENT' : 'NOT_CONFIGURED',
    message: token
      ? 'A Fyers access token is present. Daily history is requested only when needed.'
      : 'FYERS_ACCESS_TOKEN is missing. Fyers needs a daily OAuth access token; client ID/secret alone are not sufficient.',
  };
}

/** NSE:SBIN-EQ, NSE:^NSEI, BSE:500325-EQ. Already-qualified symbols pass through. */
export function toFyersSymbol(ticker: string, exchange: 'NSE' | 'BSE' = 'NSE'): string {
  if (ticker.includes(':')) return ticker;
  if (ticker.startsWith('^')) return `NSE:${ticker}`;
  if (exchange === 'BSE') {
    const code = ticker.replace(/\.BO$/i, '');
    return `BSE:${code}-EQ`;
  }
  return `NSE:${ticker}-EQ`;
}

function timedSignal(signal: AbortSignal): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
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

async function fyersFetch(path: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  const token = process.env.FYERS_ACCESS_TOKEN?.trim();
  if (!token) {
    throw new FyersRequestError(0, 'AUTH_MISSING', 'FYERS_ACCESS_TOKEN is not configured.', false, true);
  }
  const timeout = timedSignal(signal);
  try {
    const response = await fetch(`${FYERS_DATA}${path}`, {
      ...init,
      signal: timeout.signal,
      headers: {
        Authorization: token,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
    return response;
  } finally {
    timeout.dispose();
  }
}

export interface FyersHistoryResult {
  bars: OHLCVBar[];
  providerSymbol: string;
}

export async function fetchFyersHistory(
  fyersSymbol: string,
  startDate: string,
  endDate: string,
  signal: AbortSignal,
  resolution: '1D' | '60' | '15' = '1D',
): Promise<FyersHistoryResult> {
  const rangeFrom = Math.floor(Date.parse(`${startDate}T00:00:00Z`) / 1000);
  const rangeTo = Math.floor(Date.parse(`${endDate}T23:59:59Z`) / 1000);
  let response: Response;
  try {
    response = await fyersFetch('/history', {
      method: 'POST',
      body: JSON.stringify({
        symbol: fyersSymbol,
        resolution,
        dateFormat: '0',
        rangeFrom,
        rangeTo,
        contFlag: '1',
      }),
    }, signal);
  } catch (error) {
    if (signal.aborted) throw new FyersRequestError(0, 'TIMEOUT', 'Fyers request was cancelled.');
    if (error instanceof FyersRequestError) throw error;
    if (error instanceof Error && error.name === 'AbortError') throw new FyersRequestError(0, 'TIMEOUT', 'Fyers request timed out.');
    throw new FyersRequestError(0, 'NETWORK', 'Fyers could not be reached.');
  }
  if (response.status === 429) {
    throw new FyersRequestError(429, 'RATE_LIMITED', 'Fyers is rate limiting history requests. Try again shortly.', true, false, Date.now() + 60_000);
  }
  if (response.status === 401 || response.status === 403) {
    throw new FyersRequestError(response.status, 'AUTH_FAILED', 'Fyers rejected the access token. Refresh FYERS_ACCESS_TOKEN.', false, true);
  }
  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || payload?.s !== 'ok' || !Array.isArray(payload?.candles)) {
    const message = typeof payload?.message === 'string' ? payload.message : `HTTP ${response.status}`;
    if (/rate|limit|exceed/i.test(message)) {
      throw new FyersRequestError(response.status, 'RATE_LIMITED', message, true, false, Date.now() + 60_000);
    }
    if (/token|auth|permission|invalid/i.test(message)) {
      throw new FyersRequestError(response.status, 'AUTH_FAILED', message, false, true);
    }
    throw new FyersRequestError(response.status, 'PROVIDER_UNAVAILABLE', `Fyers history failed: ${message}`);
  }
  const bars: OHLCVBar[] = [];
  for (const row of payload.candles as unknown[]) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const seconds = Number(row[0]);
    const [open, high, low, close, volume] = row.slice(1, 6).map(Number);
    if (![seconds, open, high, low, close, volume].every(Number.isFinite)) continue;
    const timestamp = seconds * 1000;
    const date = new Date(timestamp + 19_800_000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    bars.push({ date, timestamp, open, high, low, close, volume });
  }
  bars.sort((a, b) => a.date.localeCompare(b.date));
  const unique = [...new Map(bars.map(bar => [bar.date, bar])).values()];
  if (!unique.length) throw new FyersRequestError(0, 'PROVIDER_UNAVAILABLE', 'Fyers returned no daily bars.');
  return { bars: unique, providerSymbol: fyersSymbol };
}
