/**
 * The movers UI offers 10/25/50 rows. The ranked lists must therefore carry
 * enough real observations for the widest choice, but never grow with the
 * universe: the 51st-ranked symbol is not part of a 50-row view.
 */
import { describe, expect, it } from 'vitest';
import { calculateMarketMovers, MARKET_MOVERS_ROW_LIMIT } from '../../server/data/smartApi';
import type { StockTrendData } from '../../shared/strategy/types';

const trend = (i: number): StockTrendData => ({
  id: i + 1,
  ticker: `T${i}`,
  name: `Trend ${i}`,
  sector: 'IT',
  ltp: 100 + i,
  changePercent: i - 30,
  high: 101 + i,
  low: 99 + i,
  volume: 1_000 + i,
  avg20Volume: 1_000,
  volumeRatio: i / 10,
  fiftyTwoWeekHigh: 500,
  fiftyTwoWeekLow: 50,
  distFrom52WHigh: 50,
  distFrom52WLow: 50,
  rsi: 50,
  ema20: 100,
  sma50: 100,
  sma200: 100,
  trend: 'NEUTRAL',
  trendLabel: 'Neutral',
  momentumScore: 0,
  signal: 'NEUTRAL',
  signalLabel: 'Neutral',
  openInterest: null,
  oiChangePercent: null,
  oiInterpretation: null,
  pcrRatio: null,
  dataSource: 'OHLCV_ANALYSIS',
  exchange: 'NSE',
  indices: ['NIFTY_50'],
  date: '2026-11-18',
  formattedDate: '18 Nov 2026',
});

describe('movers row limit', () => {
  it('caps ranked lists at the widest UI request while keeping real ordering', () => {
    const trends = Array.from({ length: 60 }, (_, i) => trend(i));

    // The legacy 8-row default is unchanged for callers that do not ask for more.
    expect(calculateMarketMovers(trends, 'ALL').topGainers).toHaveLength(8);

    const movers = calculateMarketMovers(trends, 'ALL', undefined, undefined, MARKET_MOVERS_ROW_LIMIT);

    expect(MARKET_MOVERS_ROW_LIMIT).toBe(50);
    expect(movers.topGainers).toHaveLength(50);
    expect(movers.topLosers).toHaveLength(50);
    expect(movers.volumeShockers).toHaveLength(50);
    expect(movers.topGainers[0].ticker).toBe('T59');
    expect(movers.topLosers[0].ticker).toBe('T0');
    expect(movers.volumeShockers[0].ticker).toBe('T59');
  });
});
