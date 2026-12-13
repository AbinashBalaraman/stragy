import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  demoEventPrices as demo, projectDatedPrices as project,
  type DatedPriceInput, type PriceBasis,
} from '../../server/backtest/datedPrices';

const asOf = '2026-08-05', reported = '2026-07-29', first = '2026-08-10', second = '2026-08-12';
const friday = '2026-07-31', monday = '2026-08-03', tuesday = '2026-08-04';
const dates: string[] = [];
for (let t = Date.parse(asOf); dates.length < 320; t -= 86400000) {
  const d = new Date(t);
  if (d.getUTCDay() % 6) dates.unshift(d.toISOString().slice(0, 10));
}
const split = { eventId: 'S', kind: 'split', knownAt: reported, exDate: monday, oldShares: 1, newShares: 2 } as const;
const cash = { eventId: 'C', kind: 'cash', knownAt: reported, exDate: tuesday, cash: 10 } as const;
const bases: PriceBasis[] = ['raw', 'split', 'split-and-cash'];
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fixture(patch: Partial<DatedPriceInput> = {}): DatedPriceInput {
  return {
    symbolId: 11, mode: 'demo', source: 'DETERMINISTIC_DEMO_V1', interval: '1D',
    asOf, asKnownOn: asOf, basis: 'split-and-cash', actions: [],
    bars: dates.map(date => ({ date, knownAt: date, close: 100 })), ...patch,
  };
}
function tail(patch: Partial<DatedPriceInput>) {
  return project(fixture(patch)).bars.slice(-4).map(b => b.close);
}

describe('invented daily split / cash convention', () => {
  it('applies factors only to earlier dates and uses the previous raw close', () => {
    const actions = [cash, split];
    expect(tail({ actions, basis: 'raw' })).toEqual([100, 100, 100, 100]);
    expect(tail({ actions, basis: 'split' })).toEqual([50, 100, 100, 100]);
    expect(tail({ actions })).toEqual([45, 90, 100, 100]);
    const r = project(fixture({ actions }));
    expect(r.actions).toEqual([
      { ...split, factor: 0.5, numerator: '1', denominator: '2' },
      { ...cash, priorClose: 100, priorDate: monday, priorKnownAt: monday, numerator: '90000000', denominator: '100000000', factor: 0.9 },
    ]);
    expect(r.historyChecksum).toBe(hash(r.bars));
    expect(r.bars).toHaveLength(320);
    expect(r.bars.at(-1)).toEqual({ date: asOf, close: 100 });
  });

  it('crosses the weekend to the previous weekday without changing the ex-day close', () => {
    const actions = [{ ...cash, exDate: monday }];
    const r = project(fixture({ actions }));
    expect(r.actions[0].priorDate).toBe(friday);
    expect(tail({ actions })).toEqual([90, 100, 100, 100]);
    expect(tail({ actions: [{ ...split, exDate: asOf }] })).toEqual([50, 50, 50, 100]);
    expect(project(fixture({ actions: [{ ...cash, exDate: dates[0] }] })).actions).toEqual([]);
  });

  it('uses old/new for forward and reverse splits and rounds once at a half microtick', () => {
    expect(tail({ actions: [{ ...split, oldShares: 3, newShares: 2 }] })).toEqual([150, 100, 100, 100]);
    const raw = fixture({ actions: [split] });
    raw.bars[0].close = 0.000001;
    expect(project(raw).bars[0].close).toBe(0.000001);
    raw.actions.push({ ...split, eventId: 'T', exDate: tuesday, oldShares: 3 });
    // Exact 0.75 ticks → 1. Prematurely rounding 0.5 before the next factor would yield 2.
    expect(project(raw).bars[0].close).toBe(0.000001);
    raw.actions = [{ ...split, newShares: 3 }];
    expect(() => project(raw)).toThrow('UNREPRESENTABLE_PRICE');
    raw.actions = [{ ...split, oldShares: 3 }];
    raw.bars[0].close = 1_000_000_000;
    expect(() => project(raw)).toThrow('UNREPRESENTABLE_PRICE');
  });

  it('separates publication date from ex-date and suppresses a postponed event', () => {
    const actions = [split, { ...split, knownAt: first, exDate: '2026-08-06' }];
    expect(tail({ actions, asKnownOn: asOf })).toEqual([50, 100, 100, 100]);
    expect(tail({ actions, asKnownOn: first })).toEqual([100, 100, 100, 100]);
    const untouched = project(fixture());
    expect(project(fixture({ actions: [{ ...split, exDate: '2026-08-06' }] }))).toEqual(untouched);
    const unknown = { ...cash, knownAt: first, get cash(): number { throw new Error('LOOKAHEAD'); } };
    expect(project(fixture({ actions: [unknown] }))).toEqual(untouched);
  });

  it('recomputes a revised dividend factor against the corrected prior close and never reuses the wrong issuer', () => {
    const actions = [cash, { ...cash, cash: 20, knownAt: first }];
    const data = fixture({ actions });
    data.bars.push({ date: monday, knownAt: second, close: 125 });
    const initial = project(data);
    const revision = project({ ...data, asKnownOn: first });
    const corrected = project({ ...data, asKnownOn: second });
    expect([initial, revision, corrected].map(r => r.bars.slice(-4).map(b => b.close))).toEqual([
      [90, 90, 100, 100], [80, 80, 100, 100], [84, 105, 100, 100],
    ]);
    expect(corrected.actions[0]).toMatchObject({ knownAt: first, priorKnownAt: second, priorClose: 125, factor: 0.84 });
    expect(corrected.delayedPrices).toEqual([{ date: monday, knownAt: second }]);
    expect(project({ ...data, symbolId: 12 }).checksum).not.toBe(initial.checksum);
    expect(project({ ...data, symbolId: 12 }).historyChecksum).toBe(initial.historyChecksum);
    data.bars.reverse();
    data.actions.reverse();
    expect(project(data)).toEqual(initial);
    expect(project({ ...data, asKnownOn: second })).toEqual(corrected);
  });

  it('withholds every bar after a withdrawal or gap until the missing previous session is knowable', () => {
    const data = fixture({ actions: [cash] });
    data.bars.push({ date: monday, knownAt: first, close: null }, { date: monday, knownAt: second, close: 125 });
    expect(project(data).status).toBe('complete');
    for (const basis of bases) {
      const absent = project({ ...data, basis, asKnownOn: first });
      expect(absent).toMatchObject({ status: 'unavailable', historyBars: 0, bars: [], missingDates: [monday], actions: [], historyChecksum: hash([]) });
    }
    expect(project({ ...data, asKnownOn: second }).actions[0]).toMatchObject({ priorDate: monday, priorClose: 125, factor: 0.92 });
    expect(project({ ...data, bars: data.bars.slice(1, 319) }).missingDates).toEqual([dates[0], asOf]);
  });

  it('binds basis and both time coordinates without leaking future bar or action values', () => {
    const data = fixture();
    const base = project(data);
    data.bars.push({ date: '2026-08-06', knownAt: '2026-08-06', close: 400 }, { date: monday, knownAt: first, close: 400 });
    data.actions.push({ ...split, knownAt: second });
    expect(project(data)).toEqual(base);
    const later = project({ ...data, asKnownOn: '2026-08-07' });
    expect(later.historyChecksum).toBe(base.historyChecksum);
    expect(later.checksum).not.toBe(base.checksum);
    expect(new Set(bases.map(basis => project({ ...data, basis }).checksum)).size).toBe(3);
    expect(Object.isFrozen(base.bars)).toBe(true);
    expect(Object.isFrozen(base.bars[0])).toBe(true);
  });
});

describe('strict generated scope and eligible actions', () => {
  it('blocks ambiguous versions, mixed ex dates, missing identity and ineligible prices', () => {
    const data = fixture();
    const previous = data.bars[0];
    expect(() => project({ ...data, bars: [...data.bars, previous] })).toThrow('AMBIGUOUS_PRICE');
    expect(() => project({ ...data, actions: [cash, cash] })).toThrow('AMBIGUOUS_ACTION');
    for (const basis of bases) {
      expect(() => project({ ...data, basis, actions: [cash, { ...split, exDate: tuesday }] })).toThrow('MIXED_EX_DATE');
      expect(() => project({ ...data, basis, actions: [{ ...cash, cash: 100 }] })).toThrow('INVALID_CASH');
    }
    for (const patch of [
      { close: NaN }, { close: 0 }, { close: Infinity }, { close: 1e-7 }, { close: 1000000001 },
      { knownAt: '2020-04-03' }, { symbolId: 99 }, { basis: 'adjusted' }, { interval: '15m' },
    ]) {
      expect(() => project({ ...data, bars: [{ ...previous, ...patch }, ...data.bars.slice(1)] })).toThrow('INVALID_PRICE');
    }
  });

  it('never coerces unsupported time or split units', () => {
    for (const patch of [
      { mode: 'real' }, { source: 'official' }, { interval: '1W' }, { basis: 'combined' },
      { asKnownOn: '2026-08-04' }, { asOf: '2026-08-02' }, { asOf: '2026-02-30' },
      { actions: [{ ...split, oldShares: 0 }] }, { actions: [{ ...split, newShares: 1 }] },
      { actions: [{ ...split, oldShares: 0.5 }] }, { actions: [{ ...split, newShares: 10001 }] },
      { actions: [{ ...cash, exDate: '2026-08-02' }] }, { actions: [{ ...cash, cash: -1 }] },
      { actions: [{ ...cash, cash: 2.0000001 }] }, { actions: [{ ...cash, oldShares: 10 }] },
    ]) expect(() => project({ ...fixture(), ...patch } as DatedPriceInput)).toThrow();
  });
});

describe('eight independent, invented price tapes', () => {
  it('exposes no July adjustment from future ex-dates, even as known in August', () => {
    const network = vi.spyOn(globalThis, 'fetch');
    try {
      for (let id = 910001; id <= 910008; id++) {
        const initial = demo(id, friday, friday, 'raw');
        for (const basis of bases) {
          const later = demo(id, friday, second, basis);
          expect(later.historyChecksum).toBe(initial.historyChecksum);
          expect(later.actions).toEqual([]);
          expect(later.delayedPrices).toEqual([]);
          expect(later.historyBars).toBe(320);
        }
      }
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });

  it('shows independently checkable action, revision and missing-session anchor prices', () => {
    const raw = demo(910001, asOf, asOf, 'raw');
    const adjusted = demo(910001, asOf, asOf, 'split');
    expect(raw.bars.slice(-4).map(b => b.close)).toEqual([104.28, 52.09, 51.72, 51.88]);
    expect(adjusted.bars.slice(-4).map(b => b.close)).toEqual([52.14, 52.09, 51.72, 51.88]);
    expect([asOf, first, second].map(known => demo(910002, asOf, known, 'split-and-cash').bars.at(-3)?.close))
      .toEqual([122.67, 121.67, 122.92]);
    expect(demo(910003, asOf, asOf, 'raw')).toMatchObject({ status: 'unavailable', missingDates: [tuesday] });
    expect(demo(910003, asOf, first, 'raw').bars.at(-2)).toEqual({ date: tuesday, close: 145.12 });
    for (const id of [910004, 910005, 910006, 910007, 910008]) {
      const original = demo(id, asOf, asOf, 'raw');
      expect(demo(id, asOf, second, 'split-and-cash').historyChecksum).toBe(original.historyChecksum);
    }
    expect(() => demo(910009, asOf, asOf, 'raw')).toThrow('UNSUPPORTED_EVENT_FIXTURE');
  });
});
