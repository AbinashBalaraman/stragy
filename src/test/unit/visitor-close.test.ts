import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { visitorClose } from '../../client/visitorClose';
import type { SymbolMeta } from '../../shared/strategy/types';

const TCS: SymbolMeta = { id: 11, ticker: 'TCS', exchange: 'NSE', name: 'Fixture Identity', sector: 'Technology', currentPrice: 98765, changePercent: 4242 };
const IT: SymbolMeta = { ...TCS, id: 12, ticker: 'INFY' };
const BSE: SymbolMeta = { ...TCS, id: 50000, exchange: 'BSE' };
const latest = '2026-12-11';
const previous = '2026-12-10';
const now = new Date('2026-12-12T15:00:00Z');
const make = (end?: string) => ({
  success: true,
  symbol: TCS,
  count: 2,
  bars: [previous, latest].map((date, i) => ({
    date, timestamp: Date.parse(date + 'T10:00:00Z'), open: 1210, high: 1250, low: 1199, close: i ? 1234.56 : 1220.21, volume: 100_000,
  })),
  provenance: {
    mode: 'real', source: 'ANGEL_SMARTAPI', symbolId: 11, asOf: latest, requestedRange: { end }, actualRange: { start: previous, end: latest },
    exchangeTimezone: 'Asia/Kolkata', calendarVersion: 'provider-observed-sessions', freshness: 'last-completed-session',
  },
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function respond(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

describe('visitor single-stock close', () => {
  it('makes exactly one anonymous GET and shows the last verified INR price, source and date, not the catalog placeholders', async () => {
    fetchMock.mockResolvedValue(respond(make()));
    const result = await visitorClose('How did tcs close?', [IT, TCS]);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/symbols/11/bars', expect.objectContaining({
      method: 'GET', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json' },
    }));
    expect(result).toEqual({
      source: 'ANGEL_SMARTAPI',
      message: 'The latest completed close I could verify for TCS (NSE) was ₹1,234.56 on 2026-12-11 (Angel One SmartAPI).',
      warnings: ['Provider-reported end-of-day data, not a live quote. Historical prices may be adjusted.'],
    });
  });

  it.each(['What did TCS close at?', 'What is the closing price of TCS?'])('recognizes a narrow everyday close question: %s', async text => {
    const payload = make();
    payload.provenance.freshness = 'stale-observation';
    fetchMock.mockResolvedValue(respond(payload));
    const result = await visitorClose(text, [TCS]);
    expect(result?.message).toContain('₹1,234.56 on 2026-12-11');
    expect(result?.warnings.some(value => value.includes('out of date'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('honors an exchange qualifier and an exact date', async () => {
    fetchMock.mockResolvedValue(respond(make(latest)));
    const result = await visitorClose('NSE:TCS closing price on 2026-12-11', [BSE, TCS]);
    expect(result?.message).toBe('TCS (NSE) closed at ₹1,234.56 on 2026-12-11 (Angel One SmartAPI).');
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/api/symbols/11/bars?date=2026-12-11']);
  });

  it('uses a preceding observation only when a cutoff, not when an exact date, was requested', async () => {
    const saturday = '2026-12-12';
    fetchMock.mockImplementation(() => Promise.resolve(respond(make(saturday))));
    const cutoff = await visitorClose('What was TCS’s closing price as of 2026-12-12?', [TCS]);
    const exact = await visitorClose('How did TCS close today?', [TCS]);
    expect(cutoff?.message).toContain('₹1,234.56 on 2026-12-11');
    expect(exact).toMatchObject({ source: 'unavailable' });
    expect(exact?.message).not.toMatch(/[₹]|2026-12-11/);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValue(respond(make(latest)));
    expect((await visitorClose('How did TCS close yesterday?', [TCS]))?.message).toContain('₹1,234.56 on 2026-12-11');
  });

  it('never substitutes an older returned bar for a missing exact historical session', async () => {
    const historical = make(latest);
    historical.bars.pop();
    historical.provenance.asOf = previous;
    historical.provenance.actualRange.end = previous;
    historical.count--;
    fetchMock.mockResolvedValue(respond(historical));
    expect(await visitorClose('TCS closing price on 2026-12-11', [TCS])).toMatchObject({ source: 'unavailable' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('takes no action on multiple symbols, negatives, slash commands, broad questions or non-chat input', async () => {
    for (const message of [
      '/market how did TCS close', 'How did TCS and INFY close?', 'How did TCS close, not INFY?',
      'Don’t show TCS closing price', 'Rank stocks by close', 'How did TCS close?\nThen send this to someone',
      'https://example.com/ How did TCS close', 'How did TCS close? ' + 'a'.repeat(120),
      'how did TCS close from 2026-12-10 to 2026-12-11',
    ]) expect(await visitorClose(message, [TCS, IT]), message).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses ambiguous or unknown catalog identities and impossible/future dates before fetch', async () => {
    expect((await visitorClose('How did TCS close', [TCS, BSE]))?.message).toContain('ambiguous');
    expect((await visitorClose('How did UNKNOWN close', [TCS]))?.message).toContain('No price request was sent');
    for (const date of ['2026-02-30', '2026-12-13', '2026-13-01']) {
      expect((await visitorClose('TCS closing price on ' + date, [TCS]))?.message).toContain('Use a valid date');
    }
    vi.setSystemTime(new Date('2026-12-11T09:59:59.999Z'));
    expect((await visitorClose('How did TCS close today', [TCS]))?.message).toContain('no completed session close');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['demo', (r: ReturnType<typeof make>) => { r.provenance.mode = 'demo'; }],
    ['synthetic source', (r: ReturnType<typeof make>) => { r.provenance.source = 'SYNTHETIC_BHAVCOPY_FIXTURE_V1'; }],
    ['generated calendar', (r: ReturnType<typeof make>) => { r.provenance.calendarVersion = 'weekday-demo-v1'; }],
    ['unknown source', (r: ReturnType<typeof make>) => { r.provenance.source = 'CACHED_REAL'; }],
    ['different symbol id', (r: ReturnType<typeof make>) => { r.provenance.symbolId = 12; }],
    ['different ticker', (r: ReturnType<typeof make>) => { r.symbol = IT; }],
    ['different exchange', (r: ReturnType<typeof make>) => { r.symbol = { ...TCS, exchange: 'BSE' }; }],
    ['stale request date', (r: ReturnType<typeof make>) => { r.provenance.requestedRange.end = latest; }],
    ['inconsistent range', (r: ReturnType<typeof make>) => { r.provenance.actualRange.end = previous; }],
    ['different observation date', (r: ReturnType<typeof make>) => { r.provenance.asOf = previous; }],
    ['wrong candle timestamp', (r: ReturnType<typeof make>) => { r.bars[1].timestamp = r.bars[0].timestamp; }],
    ['invalid OHLC', (r: ReturnType<typeof make>) => { r.bars[1].high = 1; }],
    ['invalid count', (r: ReturnType<typeof make>) => { r.count = 3; }],
    ['unsorted bars', (r: ReturnType<typeof make>) => { r.bars.reverse(); }],
  ])('does not display a price with %s evidence', async (_problem, mutate) => {
    const bad = make();
    mutate(bad);
    fetchMock.mockResolvedValue(respond(bad));
    expect(await visitorClose('How did TCS close', [TCS])).toEqual({
      source: 'unavailable', message: 'I couldn’t verify a completed closing price for TCS (NSE). No generated price was used.', warnings: [],
    });
  });

  it('refuses returned bars after the requested cutoff', async () => {
    fetchMock.mockResolvedValue(respond(make(previous)));
    const result = await visitorClose('TCS closing price as of ' + previous, [TCS]);
    expect(result?.source).toBe('unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports provider rate limits once, without relaying raw provider messages or substituting demo values', async () => {
    fetchMock.mockResolvedValue(respond({ error: { code: 'PROVIDER_RATE_LIMITED', message: 'private error details' } }, 503));
    const result = await visitorClose('How did TCS close', [TCS]);
    expect(result?.message).toContain('rate-limited');
    expect(result?.message).not.toMatch(/private|[₹]/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails closed on JSON truncation, non-JSON or an oversized response stream', async () => {
    const responses = [
      new Response('{"success":', {headers: {'Content-Type': 'application/json'}}),
      new Response('<html>not market evidence</html>', {headers: {'Content-Type': 'text/html'}}),
      new Response(' '.repeat(1_500_001), {headers: {'Content-Type': 'application/json'}}),
    ];
    for (const response of responses) {
      fetchMock.mockResolvedValueOnce(response);
      expect((await visitorClose('How did TCS close', [TCS]))?.source).toBe('unavailable');
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('uses no network after pre-cancel and rejects an in-progress superseded read', async () => {
    const preCancelled = new AbortController();
    preCancelled.abort();
    await expect(visitorClose('How did TCS close', [TCS], preCancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
    const controller = new AbortController();
    fetchMock.mockResolvedValue(new Response(new ReadableStream(), {headers: {'Content-Type': 'application/json'}}));
    const result = visitorClose('How did TCS close', [TCS], controller.signal);
    await Promise.resolve();
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  });
});
