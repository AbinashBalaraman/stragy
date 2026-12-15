import { describe, expect, it } from 'vitest';
import { adjustBhavcopySeries, parseBhavcopy } from '../../server/data/bhavcopy';
import {
  bhavcopySeriesForSymbol,
  loadNseBhavcopyContext,
  type BhavcopySnapshot,
} from '../../server/data/bhavcopySnapshot';
import { normalizeUniverseId } from '../../shared/data/symbols';
import type { SymbolMeta } from '../../shared/strategy/types';

const symbol: SymbolMeta = {
  id: 9, ticker: 'RELIANCE', name: 'Reliance Industries Ltd.', exchange: 'NSE',
  sector: 'Energy', currentPrice: 100, changePercent: 0,
};

describe('NSE bhavcopy broad-market support', () => {
  it('normalizes broad NSE aliases without changing invalid names', () => {
    expect(normalizeUniverseId(' nse_all ')).toBe('NSE');
    expect(normalizeUniverseId('ALL_NSE')).toBe('NSE');
    expect(normalizeUniverseId('nifty50')).toBe('NIFTY_50');
    expect(normalizeUniverseId('NSE_ALL_TYPO')).toBe('NSE_ALL_TYPO');
  });

  it('parses UDiFF bhavcopy equity rows and skips non-equity/invalid rows', () => {
    const csv = [
      'FinInstrmTp,TckrSymb,OpnPric,HghPric,LwPric,ClsPric,TtlTradgVol,PrvsClsgPric',
      'STK,RELIANCE,100,103,99,102,5000,101',
      'STK,BAD,10,9,8,9,100,9',
      'ETF,NIFTYBEES,250,252,249,251,1000,250',
    ].join('\n');
    const rows = parseBhavcopy(csv, '2026-12-03');
    expect([...rows.keys()]).toEqual(['RELIANCE']);
    expect(rows.get('RELIANCE')).toMatchObject({
      ticker: 'RELIANCE', date: '2026-12-03', open: 100, high: 103, low: 99,
      close: 102, volume: 5000, prevClose: 101,
    });
  });

  it('back-adjusts earlier bars for a split-like price/volume signature', () => {
    const bars = [
      { ticker: 'X', date: '2026-01-01', timestamp: 1, open: 100, high: 110, low: 90, close: 100, volume: 1000, prevClose: 100 },
      { ticker: 'X', date: '2026-01-02', timestamp: 2, open: 50, high: 55, low: 45, close: 50, volume: 2000, prevClose: 100 },
    ];
    const adjusted = adjustBhavcopySeries(bars);
    expect(adjusted.actions).toEqual([{ date: '2026-01-02', factor: 0.5 }]);
    expect(adjusted.bars[0]).toMatchObject({ open: 50, high: 55, low: 45, close: 50, volume: 2000 });
    expect(adjusted.bars[1].close).toBe(50);
  });

  it('builds a labelled series through catalog aliases and rejects stale tails', async () => {
    const snapshot: BhavcopySnapshot = {
      version: 1, generatedAt: '2026-12-03T12:00:00.000Z', dates: ['2026-12-01', '2026-12-02', '2026-12-03'],
      lastDate: '2026-12-03', sessions: 3, aliases: { RELIANCE: 'RELIANCE_ALIAS' },
      symbols: { RELIANCE_ALIAS: [
        ['2026-12-01', 100, 102, 99, 101, 1000],
        ['2026-12-02', 101, 103, 100, 102, 1100],
        ['2026-12-03', 102, 104, 101, 103, 1200],
      ] },
    };
    const context = await loadNseBhavcopyContext('2026-12-03', { snapshot, persist: false, now: () => Date.parse('2026-12-03T16:00:00+05:30') });
    expect(context.effectiveAsOf).toBe('2026-12-03');
    const series = bhavcopySeriesForSymbol(context, symbol);
    expect(series.bars).toHaveLength(3);
    expect(series.provenance.source).toBe('NSE_BHAVCOPY');
    expect(series.provenance.warnings.join(' ')).toContain('mapped to NSE bhavcopy ticker RELIANCE_ALIAS');
    const stale = await loadNseBhavcopyContext('2026-12-15', {
      snapshot, persist: false, now: () => Date.parse('2026-12-15T18:00:00+05:30'),
      loadWindow: async () => ({ dates: [], byTicker: new Map() }),
    });
    expect(stale.effectiveAsOf).toBe('2026-12-03');
    expect(stale.warnings.join(' ')).toContain('No newer published NSE bhavcopy session');
    const staleSymbol = { ...symbol, ticker: 'UNKNOWN_TICKER' };
    expect(() => bhavcopySeriesForSymbol(context, staleSymbol)).toThrow(/No NSE bhavcopy history/);
  });

  it('appends only continuity-checked newer bhavcopy sessions and isolates basis mismatches', async () => {
    const snapshot: BhavcopySnapshot = {
      version: 1, generatedAt: '2026-12-03T12:00:00.000Z', dates: ['2026-12-02', '2026-12-03'],
      lastDate: '2026-12-03', sessions: 2, aliases: {},
      symbols: {
        GOOD: [
          ['2026-12-02', 100, 102, 99, 101, 1000],
          ['2026-12-03', 101, 103, 100, 102, 1100],
        ],
        SPLIT: [
          ['2026-12-02', 100, 102, 99, 101, 1000],
          ['2026-12-03', 101, 103, 100, 102, 1100],
        ],
      },
    };
    const bar = (ticker: string, date: string, open: number, high: number, low: number, close: number, volume: number, prevClose: number) =>
      ({ ticker, date, timestamp: Date.parse(date + 'T10:00:00+05:30'), open, high, low, close, volume, prevClose });
    const context = await loadNseBhavcopyContext('2026-12-04', {
      snapshot, persist: false, now: () => Date.parse('2026-12-04T18:00:00+05:30'),
      loadWindow: async () => ({
        dates: ['2026-12-04'],
        byTicker: new Map([
          ['GOOD', [bar('GOOD', '2026-12-04', 102, 105, 101, 104, 1200, 102)]],
          ['SPLIT', [bar('SPLIT', '2026-12-04', 51, 55, 50, 52, 2200, 102)]],
        ]),
      }),
    });
    expect(context.effectiveAsOf).toBe('2026-12-04');
    expect(context.overlays.get('GOOD')).toBe(1);
    expect(context.overlays.has('SPLIT')).toBe(false);
    expect(context.overlayErrors.get('SPLIT')).toMatch(/disagrees with NSE previous close/);
    const good = bhavcopySeriesForSymbol(context, { ...symbol, ticker: 'GOOD', id: 10 });
    expect(good.provenance.source).toBe('NSE_BHAVCOPY_OVERLAY');
    expect(good.bars.at(-1)?.date).toBe('2026-12-04');
    expect(() => bhavcopySeriesForSymbol(context, { ...symbol, ticker: 'SPLIT', id: 11 })).toThrow(/disagrees with NSE previous close/);
  });
});
