import { z } from 'zod';
import { BarSchema } from '../shared/contracts/research';
import type { SymbolMeta } from '../shared/strategy/types';

type CloseReply = { message: string; source: string; warnings: string[] };
type CloseRequest = { ticker: string; exchange?: 'NSE' | 'BSE'; at?: string; exact: boolean };

const IST_OFFSET_MS = 19_800_000;
const DAY_MS = 86_400_000;
const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 35_000;
const instrument = '(?:(?<exchange>NSE|BSE):)?(?<ticker>[A-Z0-9][A-Z0-9.&-]{0,24})';
const time = '(?: +(?:(?<relation>on|as of) +(?<date>\\d{4}-\\d{2}-\\d{2})|(?<relative>today|yesterday)))?';
const forms = [
  new RegExp('^how did +' + instrument + ' +close' + time + '[?.]?$', 'i'),
  new RegExp('^(?:what|how much) did +' + instrument + ' +close at' + time + '[?.]?$', 'i'),
  new RegExp('^(?:what was |what is |show me )?(?:the +)?closing price (?:of|for) +' + instrument + time + '[?.]?$', 'i'),
  new RegExp('^(?:(?:what(?: was| is)|show me) +)?' + instrument + "(?:['’]s)? +(?:closing price|close)" + time + '[?.]?$', 'i'),
];
const providerNames = {
  ANGEL_SMARTAPI: 'Angel One SmartAPI',
  FYERS_API: 'Fyers',
  YAHOO_PUBLIC_CHART: 'Yahoo Finance',
};
const day = z.iso.date();
const series = z.object({
  success: z.literal(true),
  symbol: z.object({ id: z.number().int().positive(), ticker: z.string(), exchange: z.enum(['NSE', 'BSE']) }),
  count: z.number().int().min(1).max(5000),
  bars: z.array(BarSchema).min(1).max(5000),
  provenance: z.object({
    mode: z.literal('real'),
    source: z.enum(['ANGEL_SMARTAPI', 'FYERS_API', 'YAHOO_PUBLIC_CHART']),
    symbolId: z.number().int().positive(),
    asOf: day,
    requestedRange: z.object({ start: day.optional(), end: day.optional() }),
    actualRange: z.object({ start: day, end: day }),
    exchangeTimezone: z.enum(['Asia/Kolkata', 'Asia/Calcutta']),
    calendarVersion: z.literal('provider-observed-sessions'),
    freshness: z.enum(['same-day-broker-close', 'last-completed-session', 'stale-end-of-day', 'public-delayed-end-of-day', 'stale-observation', 'cached-observation']),
  }),
});
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 4 });
const localDay = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
const unavailable = (message: string): CloseReply => ({ message, source: 'unavailable', warnings: [] });

function parseRequest(text: string, now: number): CloseRequest | undefined {
  if (/[\r\n]/.test(text) || text.length > 110) return undefined;
  const groups = forms.map(form => form.exec(text.trim())?.groups).find(Boolean);
  if (!groups) return undefined;
  return {
    ticker: groups.ticker.toUpperCase(),
    exchange: groups.exchange?.toUpperCase() as CloseRequest['exchange'],
    at: groups.date ?? (groups.relative ? localDay(now - (groups.relative.toLowerCase() === 'yesterday' ? DAY_MS : 0)) : undefined),
    exact: groups.relation?.toLowerCase() === 'on' || !!groups.relative,
  };
}

function lastPossibleSession(now: number): string {
  const clock = new Date(now + IST_OFFSET_MS);
  if (clock.getUTCHours() * 60 + clock.getUTCMinutes() < 930) clock.setUTCDate(clock.getUTCDate() - 1);
  while (clock.getUTCDay() === 0 || clock.getUTCDay() === 6) clock.setUTCDate(clock.getUTCDate() - 1);
  return clock.toISOString().slice(0, 10);
}

async function readBoundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = Number(response.headers.get('Content-Length'));
  if (length > MAX_BYTES || !response.body || !/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Invalid series response');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let json = '';
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('Series response exceeds the size limit');
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode()) as unknown;
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

/** Call only for a human chat submission in a verified observed-data workspace. */
export async function visitorClose(text: string, symbols: readonly SymbolMeta[], signal?: AbortSignal): Promise<CloseReply | null> {
  const now = Date.now();
  const query = parseRequest(text, now);
  if (!query) return null;
  signal?.throwIfAborted();
  const candidates = symbols.filter(s => s.ticker === query.ticker && (!query.exchange || s.exchange === query.exchange));
  if (candidates.length !== 1) {
    return unavailable(candidates.length ? 'That ticker is ambiguous. Specify NSE:' + query.ticker + ' or BSE:' + query.ticker + '.'
      : 'I couldn’t find ' + query.ticker + ' in this workspace’s verified instrument list. No price request was sent.');
  }
  const { id, ticker, exchange } = candidates[0];
  if (!Number.isSafeInteger(id) || id < 1) return unavailable('The instrument identity could not be verified.');
  const label = ticker + ' (' + exchange + ')';
  const { at, exact } = query;
  if (at && (!day.safeParse(at).success || at > localDay(now))) {
    return unavailable('Use a valid date in YYYY-MM-DD format that is not in the future.');
  }
  const completed = lastPossibleSession(now);
  if (at && exact && at > completed) return unavailable('There is no completed session close for ' + label + ' on ' + at + '.');

  const noPrice = 'I couldn’t verify a completed closing price for ' + label + (at ? (exact ? ' on ' : ' as of ') + at : '') + '. No generated price was used.';
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch('/api/symbols/' + id + '/bars' + (at ? '?date=' + at : ''), {
      method: 'GET', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: requestSignal,
      headers: { Accept: 'application/json' },
    });
    const raw = await readBoundedJson(response, requestSignal);
    signal?.throwIfAborted();
    if (!response.ok) {
      const error = z.object({ error: z.object({ code: z.string(), message: z.string().optional() }) }).safeParse(raw);
      const code = error.data?.error.code;
      const limited = response.status === 429 || code === 'RATE_LIMITED' || code === 'PROVIDER_RATE_LIMITED'
        || (code === 'PROVIDER_HTTP' && /\bHTTP 429\b/i.test(error.data?.error.message ?? ''));
      return unavailable(noPrice + (limited ? ' The data source is rate-limited; try again later.' : ''));
    }

    const parsed = series.safeParse(raw);
    if (!parsed.success) return unavailable(noPrice);
    const { bars, provenance, symbol, count } = parsed.data;
    const last = bars.at(-1)!;
    const ceiling = at && at < completed ? at : completed;
    if (symbol.id !== id || symbol.ticker !== ticker || symbol.exchange !== exchange || provenance.symbolId !== id
      || count !== bars.length || provenance.requestedRange.start !== undefined || provenance.requestedRange.end !== at
      || provenance.actualRange.start !== bars[0].date || provenance.actualRange.end !== last.date || provenance.asOf !== last.date
      || last.date > ceiling || (exact && last.date !== at)) return unavailable(noPrice);

    let previous = '';
    for (const bar of bars) {
      if (!day.safeParse(bar.date).success || bar.date <= previous || bar.timestamp > now || localDay(bar.timestamp) !== bar.date
        || bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close)) return unavailable(noPrice);
      previous = bar.date;
    }
    const source = provenance.source;
    const warnings = ['Provider-reported end-of-day data, not a live quote. Historical prices may be adjusted.'];
    if (provenance.freshness.startsWith('stale')) warnings.push('The provider’s latest observation may be out of date.');
    const subject = exact ? label + ' closed at ' : 'The latest completed close I could verify for ' + label + ' was ';
    return { message: subject + inr.format(last.close) + ' on ' + last.date + ' (' + providerNames[source] + ').', source, warnings };
  } catch {
    signal?.throwIfAborted();
    return unavailable(noPrice);
  }
}
