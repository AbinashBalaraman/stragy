import { describe, expect, it } from 'vitest';
import { runBacktest } from '../../server/backtest/engine';
import { bars, strategy } from '../fixtures/research';
import { evidenceCsv, makeRunEvidence } from '../../client/runEvidence';

const prices = bars([[100,101,99,100],[100,102,99,101],[101,103,100,102]]);
function run(open = false) {
  const s = strategy(); s.costs.brokerageFlat = 8; if (open) s.rules.exit = [];
  const r = runBacktest(s, prices, { initialCapital: 10000, liquidateAtEnd: !open, seed: 83, simulations: 5 });
  r.provenance = { mode: 'demo', source: 'Fixture', checksum: 'test-digest', requestWindow: { start: prices[0].date }, providerInternal: 'not-for-export' };
  return r;
}

describe('portable run evidence', () => {
  it('separates gross and net return and reconciles with the bound run, independently of live state', () => {
    const r = run(), original = structuredClone(r);
    const e = makeRunEvidence(r);
    expect(e.closedTrades[0]).toMatchObject({ pnl: 10, costs: 16, netPnl: -6, netReturnPctOfEntryNotional: -0.6 });
    expect(e.closedTrades[0].grossReturnPct).toBeCloseTo(1);
    expect(e.accounting).toEqual({ realizedNetPnl: -6, markedRemainder: 0, openQuantity: 0, fillCount: 2, finalCash: 9994 });
    expect(e.dataset).toMatchObject({ mode: 'demo', source: 'Fixture', checksum: 'test-digest', evaluated: { count: 3 } });
    expect(e.diagnostics.monteCarlo).toMatchObject({ simulationsCount: 5, seed: 83 });
    expect(JSON.parse(JSON.stringify(e))).toEqual(e);
    expect(JSON.stringify(e)).not.toContain('not-for-export');
    expect(e).not.toHaveProperty('bars');
    expect(r).toEqual(original);
  });
  it('represents an open position without inventing a closed trade or omitting provenance from CSV', () => {
    const e = makeRunEvidence(run(true));
    expect(e.closedTrades).toEqual([]);
    expect(e.accounting).toEqual({ realizedNetPnl: 0, markedRemainder: 12, openQuantity: 10, fillCount: 1, finalCash: 8992 });
    const [header, record, tail] = evidenceCsv(e).split('\r\n');
    expect(tail).toBe(''); expect(record.startsWith('"run",')).toBe(true);
    expect(record).toContain('"test-digest"'); expect(record.split(',')).toHaveLength(header.split(',').length);
  });
  it('keeps text inert and quotes comma/quote/newline fields; numeric losses stay numeric', () => {
    const r = run(); r.symbol.ticker = '=text'; r.provenance = { source: 'Test,"line"\nnext' };
    const csv = evidenceCsv(makeRunEvidence(r));
    expect(csv).toContain('"\'=text"');
    expect(csv).toContain('"Test,""line""\nnext"');
    expect(csv).toMatch(/,10,16,-6,/);
    expect(csv).toContain('"trade",');
  });
  it('refuses inconsistent accounting instead of exporting it as evidence', () => {
    const r = run(); r.trades[0].netPnl = 99;
    expect(() => makeRunEvidence(r)).toThrow(/does not reconcile/);
    const r2 = run(); r2.ledger![1].fees = 0;
    expect(() => makeRunEvidence(r2)).toThrow(/does not reconcile/);
  });
});
