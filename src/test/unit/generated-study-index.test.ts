import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildGeneratedOfflineIndex as project } from '../../server/backtest/generatedOfflineIndex';
import { buildGeneratedStudyIndex as build, type GeneratedStudyInput } from '../../server/backtest/generatedStudyIndex';
import type { ChartCondition } from '../../shared/chartConditions';

const asOf = '2026-09-30';
const target = { universe: 'GENERATED_TEST', asOf, window: 20, interval: '1D' } as const;
const trace = Array.from({ length: 20 }, (_, i) => i / 19);
const query = { ...target, trace };
const dates: string[] = [];
for (let d = Date.UTC(2025, 6, 10); d <= Date.UTC(2026, 8, 30); d += 86400000) {
  const day = new Date(d);
  if (day.getUTCDay() % 6) dates.push(day.toISOString().slice(0, 10));
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function fixture(count = 4): GeneratedStudyInput {
  // Combines two independent prefixes and two shape tails. A tail gives
  // no information about whether the long study passes.
  const members = Array.from({ length: count }, (_, i) => ({ symbolId: i + 1, ticker: 'GEN' + (i + 1) }));
  return {
    ...target, mode: 'demo', source: 'DETERMINISTIC_DEMO_V1',
    memberships: [{ knownAt: '2026-09-01', effectiveFrom: '2026-09-01', effectiveUntil: '2026-10-01', members, expected: count }],
    series: members.map((member, i) => ({
      ...member, interval: '1D', knownAt: asOf,
      bars: dates.map((date, j) => ({
        date, close: j < 300 ? (i % 2 === 0 ? 250 : 20) : i % 4 < 2 ? j - 200 : 419 - j,
      })),
    })),
  };
}
const rules: ChartCondition[] = [
  { indicator: 'SMA', period: 252, direction: 'above' },
  { indicator: 'EMA', period: 252, direction: 'above' },
  { indicator: 'RSI', period: 252, direction: 'above', threshold: 50 },
];

describe('daily simulated study search', () => {
  it.each([20, 40, 60, 120] as const)('keeps the original %i-bar projection, but binds the full dated evidence', window => {
    const data = { ...fixture(), window };
    const index = build(data);
    const result = index.search({ ...query, window });
    const projected = project({
      ...data,
      series: data.series.map(({ knownAt, bars, ...member }) => ({ ...member, bars: bars.slice(-window) })),
    });
    const reference = projected.search({ ...query, window });
    expect(result.projectionChecksum).toBe(reference.checksum);
    expect(result.checksum).not.toBe(reference.checksum);
    expect(result).toMatchObject({
      status: 'complete', start: dates.at(-window), asOf, interval: '1D', historyBars: 320, historyStart: '2025-07-10',
      source: 'DETERMINISTIC_DEMO_V1', mode: 'demo', method: 'generated-offline-study-v1',
      coverage: { evaluated: 4, unavailable: 0, qualified: 4, filteredOut: 0, belowScore: 0, conditionMiss: 0 },
    });
    expect(result.warning).toContain('not an exchange');
    expect(result.trace).toHaveLength(48);
    expect(result.matches.map(m => m.symbolId)).toEqual(reference.matches.map(m => m.symbolId));
    expect(result.matches.map(m => m.score)).toEqual(reference.matches.map(m => Number(m.score.toFixed(1))));
    for (const m of result.matches) {
      expect(m).not.toHaveProperty('ruleEvidence');
      expect(m.checksum).toEqual(hash(data.series[m.symbolId - 1].bars.slice(-window)));
      expect(m.trace).toHaveLength(48);
    }
  });

  it.each(rules)('separates shape and $indicator(252) on 320 complete closes', condition => {
    const data = fixture();
    const index = build(data);
    const plain = index.search(query);
    expect(plain.matches.slice(0, 2).map(m => m.symbolId)).toEqual([1, 2]);
    const result = index.search({ ...query, condition, minScore: 70 });
    expect(result.coverage).toMatchObject({ evaluated: 4, unavailable: 0, qualified: 1, filteredOut: 3, conditionMiss: 2, belowScore: 1 });
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({
      symbolId: 2, score: 100, bars: 20, start: '2026-09-03', through: asOf,
      ruleEvidence: { close: 119, historyBars: 320, checksum: hash(data.series[1].bars) },
    });
    expect(index.search({ ...query, condition, minScore: 0 }).matches.map(m => m.symbolId)).toEqual([2, 4]);
    expect(index.search(query)).toEqual(plain);
  });

  it('does not shortlist before filtering or mistake nonmatches for absent data', () => {
    const data = fixture(19);
    for (const [i, s] of data.series.entries()) s.bars = s.bars.map((b, j) => ({ date: b.date, close: j < 300 ? (i < 10 ? 250 : 20) : j - 200 }));
    data.series.reverse();
    const index = build(data);
    const result = index.search({ ...query, condition: rules[0], minScore: 100 });
    expect(result.coverage).toMatchObject({ requested: 19, evaluated: 19, unavailable: 0, qualified: 9, conditionMiss: 10 });
    expect(result.matches.map(m => m.symbolId)).toEqual([11, 12, 13, 14, 15, 16, 17, 18]);
    const none = index.search({ ...query, condition: { ...rules[2], threshold: 100 }, minScore: 75 });
    expect(none).toMatchObject({ status: 'complete', matches: [], coverage: { evaluated: 19, qualified: 0, filteredOut: 19, unavailable: 0 } });
  });

  it('applies the displayed one-decimal floor, never rounded rankings', () => {
    const data = fixture(2);
    data.series[0].bars[310].close += 0.085;
    data.series[1].bars[310].close += 0.025;
    const result = build(data).search({
      ...query, condition: { indicator: 'SMA', period: 2, direction: 'above' }, minScore: 100,
    });
    expect(result.matches.map(m => [m.symbolId, m.score])).toEqual([[2, 100], [1, 100]]);
  });
});

describe('bounded exact target, no lookahead', () => {
  it('counts each withheld member exactly once, including defects outside the shape window', () => {
    const data = fixture(11);
    const rows = data.series;
    rows.pop();
    rows.push({ ...rows[1] });
    rows[2].ticker = 'WRONG';
    rows[3].bars[1].close = NaN;
    rows[4].bars.shift();
    rows[5].bars[5].date = rows[5].bars[4].date;
    rows[6].bars.pop();
    rows[6].knownAt = '2026-09-29';
    rows[7].bars[0].date = '2026-10-01';
    rows[8].bars.slice(-20).forEach(b => { b.close = 20; });
    const series = rows.map((s, i) => i === 9 ? { ...s, interval: '5m' } : s);
    const result = build({ ...data, series }).search(query);
    expect(result).toMatchObject({
      status: 'partial',
      coverage: {
        requested: 11, evaluated: 1, unavailable: 10, qualified: 1, filteredOut: 0,
        reasons: { missing: 1, duplicate: 1, identity: 1, history: 1, gap: 1, stale: 1, future: 1, interval: 1, flat: 1, invalid: 1 },
      },
    });
    expect(result.matches.map(m => m.symbolId)).toEqual([1]);
  });

  it('rejects early or late publications, hidden values, mixed bar metadata and malformed history', () => {
    const data = fixture(1);
    const s = data.series[0];
    const bars = s.bars;
    for (const item of [
      { ...s, knownAt: undefined }, { ...s, knownAt: '2026-09-29' }, { ...s, knownAt: '2026-10-01' },
      { ...s, RSI: 90 }, { ...s, bars: [{ ...bars[0], interval: '15m' }, ...bars.slice(1)] },
      { ...s, bars: [{ ...bars[0], knownAt: '2026-10-01' }, ...bars.slice(1)] },
      { ...s, bars: [...bars, bars[319]] }, { ...s, bars: [{ date: '2025-07-55', close: 123 }, ...bars.slice(1)] },
    ]) {
      const result = build({ ...data, series: [item] }).search(query);
      expect(result).toMatchObject({ status: 'unavailable', coverage: { evaluated: 0, unavailable: 1, reasons: { invalid: 1 } }, matches: [] });
    }
  });

  it('disallows lookahead via future or conflicting cohorts and requires an exact session', () => {
    const data = fixture();
    const current = data.memberships[0], future = { ...current, knownAt: '2026-10-01' };
    expect(build({ ...data, memberships: [future, current] }).manifest).toEqual(build(data).manifest);
    expect(() => build({ ...data, memberships: [future] })).toThrow('UNAVAILABLE_MEMBERSHIP');
    expect(() => build({ ...data, memberships: [current, current] })).toThrow('AMBIGUOUS_MEMBERSHIP');
    expect(() => build({ ...data, asOf: '2026-09-26' })).toThrow('NON_SESSION_TARGET');
    expect(() => build({ ...data, interval: '1W' })).toThrow('UNSUPPORTED_INTERVAL');
    for (const patch of [
      { mode: 'real' }, { source: 'provider' }, { window: 320 }, { scope: 'other' },
      { memberships: [{ ...current, members: Array(2052).fill(current.members[0]) }] },
      { series: Array(4103).fill({}) },
    ]) expect(() => build({ ...data, ...patch })).toThrow('INVALID_INDEX_INPUT');
  });

  it('rejects wrong queries and cannot silently drop invalid rules', () => {
    const index = build(fixture());
    for (const patch of [{ window: 40 }, { universe: 'OTHER' }, { asOf: '2026-09-29' }]) {
      expect(() => index.search({ ...query, ...patch })).toThrow('TARGET_MISMATCH');
    }
    for (const patch of [
      { condition: rules[0] }, { minScore: 0 }, { condition: { ...rules[0], value: 20 }, minScore: 10 },
      { condition: rules[0], minScore: 0.5 }, { condition: rules[0], minScore: 101 },
      { condition: { indicator: 'RSI', period: 3, direction: 'below' }, minScore: 50 },
      { limit: 9 }, { limit: 0 }, { trace: [1, 0] }, { trace: [...trace, Infinity] }, { image: 'not accepted' },
    ]) expect(() => index.search({ ...query, ...patch })).toThrow('INVALID_QUERY');
    expect(() => index.search({ ...query, trace: Array(30).fill(0.5) })).toThrow('FLAT_TRACE');
  });

  it('separates history and projection checksums and cannot mutate a sealed result', () => {
    const network = vi.spyOn(globalThis, 'fetch');
    try {
      const data = fixture();
      const index = build(data);
      const before = index.search(query);
      const original = structuredClone(before);
      data.series[0].bars[0].close += 2;
      const changed = build(data);
      expect(changed.manifest.projectionChecksum).toBe(original.projectionChecksum);
      expect(changed.manifest.checksum).not.toBe(original.checksum);
      data.series.reverse();
      data.memberships[0].members.reverse();
      expect(build(data).manifest).toEqual(changed.manifest);
      data.series[0].bars[319].close = 0;
      expect(index.search(query)).toEqual(original);
      expect(index.search({ ...query, limit: 1 }).matches).toEqual(before.matches.slice(0, 1));
      expect(Object.isFrozen(index)).toBe(true);
      expect(Object.isFrozen(before.coverage.reasons)).toBe(true);
      expect(Object.isFrozen(before.matches[0].trace)).toBe(true);
      expect(JSON.stringify(index)).not.toContain('GEN1');
      expect(JSON.stringify(before)).not.toContain('"closes"');
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });
});
