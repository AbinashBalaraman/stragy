import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../../server/config';
import { cacheChecksum, cacheFresh } from '../../server/data/dailyCache';
import { sanitizeAngelBars } from '../../server/data/angelProvider';
import { providerKeyForTicker, staticAngelMapping } from '../../server/data/angelSymbols';
import { getFyersStatus, toFyersSymbol } from '../../server/data/fyersClient';
import { createFyersProvider } from '../../server/data/fyersProvider';
import { ALL_SYMBOLS } from '../../server/data/symbols';

afterEach(() => vi.unstubAllEnvs());

describe('market provider selection', () => {
  it('accepts angel and fyers in public research while rejecting unknown providers', () => {
    const base = { DATA_MODE: 'real', EXPOSURE_MODE: 'public-research', AI_PROVIDER: 'none', AI_COST_POLICY: 'free-only' } as const;
    expect(parseConfig({ ...base, MARKET_PROVIDER: 'angel' }).MARKET_PROVIDER).toBe('angel');
    expect(parseConfig({ ...base, MARKET_PROVIDER: 'fyers' }).MARKET_PROVIDER).toBe('fyers');
    expect(() => parseConfig({ ...base, MARKET_PROVIDER: 'unknown' })).toThrow();
  });

  it('builds Fyers symbols for NSE cash and indices', () => {
    expect(toFyersSymbol('RELIANCE')).toBe('NSE:RELIANCE-EQ');
    expect(toFyersSymbol('^NSEI')).toBe('NSE:^NSEI');
    expect(toFyersSymbol('500325.BO', 'BSE')).toBe('BSE:500325-EQ');
    expect(toFyersSymbol('NSE:TCS-EQ')).toBe('NSE:TCS-EQ');
  });

  it('maps both static and dynamic Angel instrument keys without guessing', () => {
    expect(staticAngelMapping('RELIANCE')).toMatchObject({ token: '2885', exchange: 'NSE' });
    expect(providerKeyForTicker('MAXHEALTH')).toBe('nse:eq:MAXHEALTH');
    expect(providerKeyForTicker('^NSEI')).toBe('nse:idx:NIFTY 50');
    expect(providerKeyForTicker('not a ticker')).toBeNull();
  });

  it('expires a pre-close daily cache after the close, but keeps a post-close one', () => {
    const preClose = Date.parse('2026-12-11T10:00:00+05:30');
    const afterClose = Date.parse('2026-12-11T16:00:00+05:30');
    expect(cacheFresh(new Date(preClose - 60_000).toISOString(), preClose)).toBe(true);
    expect(cacheFresh(new Date(preClose - 60_000).toISOString(), afterClose)).toBe(false);
    expect(cacheFresh(new Date(afterClose - 60_000).toISOString(), afterClose)).toBe(true);
  });

  it('keeps Friday post-close bars through Monday morning and refreshes after Monday close', () => {
    const fridayClose = Date.parse('2026-12-11T16:00:00+05:30');
    const mondayMorning = Date.parse('2026-12-14T10:00:00+05:30');
    const mondayAfterClose = Date.parse('2026-12-14T16:00:00+05:30');
    expect(cacheFresh(new Date(fridayClose).toISOString(), mondayMorning)).toBe(true);
    expect(cacheFresh(new Date(fridayClose).toISOString(), mondayAfterClose)).toBe(false);
  });

  it('computes the daily-cache checksum independently of JSONB key order', () => {
    const bars = [{ date: '2026-12-11', timestamp: 1797000000000, open: 100, high: 103, low: 99, close: 102, volume: 5000 }];
    const reordered = bars.map(bar => ({ low: bar.low, date: bar.date, high: bar.high, open: bar.open, close: bar.close, volume: bar.volume, timestamp: bar.timestamp }));
    expect(cacheChecksum(bars)).toBe(cacheChecksum(reordered));
    expect(cacheChecksum(bars)).toMatch(/^[a-f0-9]{64}$/);
  });

  it('omits malformed Angel rows without repairing or failing the whole symbol', () => {
    const bars = [
      { date: '2023-03-02', timestamp: Date.parse('2023-03-02T10:00:00+05:30'), open: 100, high: 102, low: 99, close: 101, volume: 1000 },
      { date: '2023-03-03', timestamp: Date.parse('2023-03-03T10:00:00+05:30'), open: 1100.15, high: 1132.7, low: 1100.2, close: 1129.25, volume: 922306 },
      { date: '2023-03-06', timestamp: Date.parse('2023-03-06T10:00:00+05:30'), open: 101, high: 103, low: 100, close: 102, volume: 1100 },
    ];
    const cleaned = sanitizeAngelBars(bars);
    expect(cleaned.omitted).toBe(1);
    expect(cleaned.bars.map(bar => bar.date)).toEqual(['2023-03-02', '2023-03-06']);
  });

  it('reports missing Fyers credentials without inventing a token', async () => {
    vi.stubEnv('FYERS_ACCESS_TOKEN', '');
    expect(getFyersStatus()).toMatchObject({ configured: false, tokenPresent: false, authStatus: 'NOT_CONFIGURED' });
    const symbol = ALL_SYMBOLS.find(item => item.ticker === 'RELIANCE')!;
    await expect(createFyersProvider().load(symbol.id, new AbortController().signal)).rejects.toMatchObject({ code: 'PROVIDER_AUTH_FAILED' });
  });
});
