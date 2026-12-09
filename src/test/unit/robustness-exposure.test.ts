import { describe, expect, it } from 'vitest';
import { runBacktest } from '../../server/backtest/engine';
import { bootstrapReturns } from '../../server/backtest/robustness';
import { strategy, bars } from '../fixtures/research';

describe('equity-based bootstrap availability', () => {
  const data = bars([[100,101,99,100], [100,105,99,104], [104,111,104,110]]);
  it('resamples marked equity when a position is open at the end, without inventing a sale', () => {
    const s = strategy(); s.rules.exit = [];
    const r = runBacktest(s, data, { initialCapital: 10000, liquidateAtEnd: false, simulations: 9, seed: 12 });
    const mc = r.robustness.monteCarlo;
    expect(r.trades).toHaveLength(0);
    expect(r.ledger?.map(fill => fill.side)).toEqual(['BUY']);
    expect(mc).toMatchObject({ status: 'available', simulationsCount: 9, seed: 12 });
    expect(mc.p10TerminalEquity).toBeGreaterThan(10000);
    expect(mc.percentileCurves.p50).toHaveLength(data.length);
  });
  it('keeps all-cash runs unavailable rather than drawing fictitious sample paths', () => {
    const s = strategy(); s.rules.entry[0].rightValue = 999;
    expect(runBacktest(s, data).robustness.monteCarlo).toMatchObject({ status: 'unavailable', reason: 'NO_TRADES', simulationsCount: 0 });
  });
  it('makes numerical overflow unavailable instead of serializing infinite results', () => {
    expect(bootstrapReturns([1e200, 1e200], 100, 1, 11)).toMatchObject({
      status: 'unavailable', reason: 'NONFINITE_BOOTSTRAP_PATH', p50TerminalEquity: null, percentileCurves: { p50: [] },
    });
  });
});
