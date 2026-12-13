import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { GeneratedCorrectionBatch as Batch } from '../../server/backtest/generatedCorrectionStore';
import { buildGeneratedStudyIndex, type GeneratedStudyInput } from '../../server/backtest/generatedStudyIndex';
import { buildGeneratedStudyRevision as build, studySeedChecksum, studyRevisionToken } from '../../server/backtest/generatedStudyRevisions';

const asOf = '2026-08-05', first = '2026-08-10', second = '2026-08-12';
const scope = { universe: 'PRIVATE_FIXTURE', interval: '1D', window: 20, asOf } as const;
const query = { ...scope, trace: Array.from({ length: 20 }, (_, i) => i / 19) };
const dates: string[] = [];
for (let t = Date.parse(asOf); dates.length < 320; t -= 86400000) {
  const day = new Date(t);
  if (day.getUTCDay() % 6) dates.unshift(day.toISOString().slice(0, 10));
}

// Shared bars intentionally exercise alias isolation between two instruments.
function fixture(): GeneratedStudyInput {
  const members = [{ symbolId: 1, ticker: 'SIM1' }, { symbolId: 2, ticker: 'SIM2' }];
  const bars = dates.map((date, i) => ({ date, close: i ? (100000 + i) / 1000 : 250 }));
  return {
    ...scope, mode: 'demo', source: 'DETERMINISTIC_DEMO_V1',
    memberships: [{ members, expected: 2, knownAt: '2026-08-04', effectiveFrom: asOf, effectiveUntil: '2026-08-08' }],
    series: members.map(m => ({ ...m, interval: '1D', knownAt: asOf, bars })),
  };
}
const seed = studySeedChecksum(fixture());
const a: Batch = {
  expectedRevision: seed, publishedOn: first, expectedChanges: 1,
  changes: [{ symbolId: 1, ticker: 'SIM1', date: dates[0], previousClose: 250, close: 99 }],
};
const b: Batch = {
  expectedRevision: studyRevisionToken(seed, [a]), publishedOn: second, expectedChanges: 1,
  changes: [{ symbolId: 1, ticker: 'SIM1', date: asOf, previousClose: 100.319, close: 95 }],
};
const history = [a, b];

describe('full-history simulated correction playback', () => {
  it('commits to all dated prices and actual roster in canonical order, independent of shape window', () => {
    const data = fixture();
    const h = createHash('sha256').update(JSON.stringify([
      'generated-study-seed-v1', 'demo', 'DETERMINISTIC_DEMO_V1', 'PRIVATE_FIXTURE', '1D', asOf,
      asOf, '2026-08-08', '2026-08-04', 2,
    ]));
    for (const s of data.series) h.update(JSON.stringify([s.symbolId, s.ticker, asOf, s.bars.map(v => [v.date, v.close])]));
    expect(seed).toBe(h.digest('hex'));
    data.series.reverse();
    data.memberships[0].members.reverse();
    expect(studySeedChecksum({ ...data, window: 120 })).toBe(seed);
    expect(studyRevisionToken(seed, [])).toBe(seed);
    const chain = createHash('sha256').update(JSON.stringify([
      'generated-study-revision-v1', seed, first, [[1, 'SIM1', dates[0], 250, 99]],
    ])).digest('hex');
    expect(studyRevisionToken(seed, [a])).toBe(chain);
    data.series[0].bars[1].close += 1;
    expect(studySeedChecksum(data)).not.toBe(seed);
    expect(() => build(data, history, second)).toThrow('STALE_REVISION');
  });

  it.each([
    [asOf, 0, asOf], ['2026-08-09', 0, asOf], [first, 1, first],
    ['2026-08-11', 1, first], [second, 2, second], ['2026-08-16', 2, second],
  ] as const)('uses only releases knowable by the end of %s', (asKnownOn, sequence, publishedOn) => {
    const complete = build(fixture(), history, asKnownOn);
    const prefix = history.slice(0, sequence);
    const result = complete.search(query);
    expect(result).toEqual(build(fixture(), prefix, asKnownOn).search(query));
    expect(result.revisionProof).toEqual({
      seedChecksum: seed, asKnownOn, sequence, publishedOn, revision: studyRevisionToken(seed, prefix),
      parentRevision: prefix.at(-1)?.expectedRevision ?? null,
    });
    expect(result.revisionProof).toBe(complete.manifest.revisionProof);
    expect(result.asOf).toBe(asOf);
    expect(result.membership.knownAt).toBe('2026-08-04');
    expect(result.historyStart).toBe(dates[0]);
    expect(result.matches.every(m => m.through === asOf)).toBe(true);
    expect(result.matches[0].symbolId).toBe(sequence < 2 ? 1 : 2);
  });

  it.each([20, 40, 60, 120] as const)('rebuilds the whole index for a %i-session view, not just the visible shape', window => {
    const data = { ...fixture(), window };
    const old = build(data, history, asOf);
    const early = build(data, history, first);
    const final = build(data, history, second);
    expect(old.manifest.projectionChecksum).toBe(early.manifest.projectionChecksum);
    expect(early.manifest.projectionChecksum).not.toBe(final.manifest.projectionChecksum);
    expect(old.manifest.checksum).not.toBe(early.manifest.checksum);
    expect(early.revision).toBe(b.expectedRevision);
    expect(final.revision).toBe(studyRevisionToken(seed, history));
    for (const indicator of ['RSI', 'SMA', 'EMA']) {
      const q = { ...query, window, condition: { indicator, period: 252, direction: 'above',
        ...(indicator === 'RSI' ? { threshold: 50 } : {}) }, minScore: 0 };
      const ids = (view: typeof old) => view.search(q).matches.map(m => m.symbolId);
      expect(ids(old)).toEqual(indicator === 'SMA' ? [1, 2] : []);
      expect(ids(early)).toEqual(indicator === 'SMA' ? [1, 2] : [1]);
      expect(ids(final)).toEqual(indicator === 'SMA' ? [2] : []);
      expect(early.search(q).matches[0].ruleEvidence?.historyBars).toBe(320);
    }
    // Independent full-price reconstruction, not the returned result as an oracle.
    const reference = { ...fixture(), window };
    reference.series[0].bars = reference.series[0].bars.map((bar, i) => ({
      ...bar, close: i === 0 ? 99 : i === 319 ? 95 : bar.close,
    }));
    const expected = buildGeneratedStudyIndex(reference).search({ ...query, window });
    const { revisionProof, ...actual } = final.search({ ...query, window });
    expect(actual).toEqual(expected);
    expect(revisionProof.sequence).toBe(2);
  });

  it('keeps earlier receipts and seed publication intact despite aliases and caller mutations', () => {
    const network = vi.spyOn(globalThis, 'fetch');
    try {
      const data = fixture();
      const changes = structuredClone(history);
      const saved = build(data, changes, first);
      const receipt = structuredClone(saved.search(query));
      build(data, changes, second);
      expect(data).toEqual(fixture());
      expect(changes).toEqual(history);
      expect(data.series[0].bars).toBe(data.series[1].bars);
      expect(saved.search(query).matches[1].checksum).toBe(receipt.matches[1].checksum);
      changes[0].changes[0].close = 999;
      data.series[0].bars[0].close = 200;
      expect(saved.search(query)).toEqual(receipt);
      expect(Object.isFrozen(saved.manifest.revisionProof)).toBe(true);
      expect(JSON.stringify(saved)).not.toContain('changes');
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });

  it('never reads the values of a later release, and never accepts an unclassified date', () => {
    const future = { ...b, get changes(): Batch['changes'] { throw new Error('LOOKAHEAD'); } };
    expect(build(fixture(), [a, future], first).search(query)).toEqual(build(fixture(), [a], first).search(query));
    expect(() => build(fixture(), [{ ...a, publishedOn: '2026-08-32' }], first)).toThrow('INVALID_PUBLICATION_DATE');
    expect(() => build(fixture(), [b, a], first)).toThrow('NON_MONOTONIC_PUBLICATION');
    expect(() => build(fixture(), [], '2026-08-04')).toThrow('UNAVAILABLE_AT_KNOWLEDGE_DATE');
    expect(() => build(fixture(), [], '2026-02-30')).toThrow('INVALID_KNOWLEDGE_DATE');
    expect(() => build(fixture(), history, first).search({ ...query, asOf: first })).toThrow('TARGET_MISMATCH');
  });

  it('restored content has the old checksum but a new revision, not an ABA write opportunity', () => {
    const undo = { ...b, changes: [{ ...a.changes[0], previousClose: 99, close: 250 }] };
    const restored = build(fixture(), [a, undo], second);
    expect(restored.manifest.checksum).toBe(build(fixture(), [], asOf).manifest.checksum);
    expect(restored.revision).not.toBe(seed);
    const stale = { ...a, publishedOn: '2026-08-13' };
    expect(() => build(fixture(), [a, undo, stale], stale.publishedOn)).toThrow('STALE_REVISION');
  });
});

describe('no repair, partial release, or silent cross-window loss', () => {
  it.each([
    [{ previousClose: 249 }, 'STALE_CLOSE'], [{ date: '2026-08-06' }, 'OUTSIDE_TARGET'],
    [{ date: '2026-08-02' }, 'OUTSIDE_TARGET'], [{ symbolId: 3 }, 'UNKNOWN_INSTRUMENT'],
    [{ ticker: 'ALT' }, 'UNKNOWN_INSTRUMENT'], [{ close: 250 }, 'UNCHANGED_CLOSE'],
    [{ close: NaN }, 'INVALID_CORRECTION'], [{ close: 0 }, 'INVALID_CORRECTION'],
    [{ interval: '1m' }, 'INVALID_CORRECTION'], [{ knownAt: second }, 'INVALID_CORRECTION'],
    [{ asOf: second }, 'INVALID_CORRECTION'], [{ indicators: [] }, 'INVALID_CORRECTION'],
  ] as const)('rejects every edit when the second item is invalid: %o', (fault, error) => {
    const data = fixture();
    const invalid = { ...a.changes[0], ticker: 'SIM2', symbolId: 2, ...fault };
    const batch = { ...a, expectedChanges: 2, changes: [...a.changes, invalid] };
    expect(() => build(data, [batch], first)).toThrow(error);
    expect(data).toEqual(fixture());
    expect(build(data, [], first).revision).toBe(seed);
  });

  it('checks declared count, uniqueness, parent link, publication order and release bounds', () => {
    expect(() => build(fixture(), [{ ...a, expectedChanges: 2 }], first)).toThrow('PARTIAL_CORRECTION');
    expect(() => build(fixture(), [{ ...a, changes: [...a.changes, ...a.changes], expectedChanges: 2 }], first)).toThrow('DUPLICATE_CORRECTION');
    expect(() => build(fixture(), [a, { ...b, publishedOn: first }], second)).toThrow('NON_MONOTONIC_PUBLICATION');
    expect(() => build(fixture(), [{ ...a, publishedOn: asOf }], first)).toThrow('NON_MONOTONIC_PUBLICATION');
    expect(() => build(fixture(), [b], second)).toThrow('STALE_REVISION');
    expect(() => build(fixture(), Array(32).fill(a), second)).toThrow('SNAPSHOT_LIMIT');
    expect(() => studyRevisionToken(seed, [{ ...a, changes: Array(129).fill(a.changes[0]) }])).toThrow('INVALID_CORRECTION');
  });

  it('rejects a flat 20-session correction in a 120-session view, even if a later release repairs it', () => {
    const data = { ...fixture(), window: 120 } as const;
    const flat: Batch = { ...a, expectedChanges: 20, changes: data.series[0].bars.slice(-20)
      .map(({ date, close }) => ({ symbolId: 1, ticker: 'SIM1', date, previousClose: close, close: 90 })) };
    const restore: Batch = { ...b, expectedRevision: studyRevisionToken(seed, [flat]),
      changes: [{ ...b.changes[0], previousClose: 90 }] };
    expect(() => build(data, [flat, restore], second)).toThrow('INCOMPLETE_PROJECTION');
    expect(studySeedChecksum(data)).toBe(seed);
  });

  it('blocks late, missing, damaged, unsupported or extraneous seed data', () => {
    const data = fixture();
    expect(() => studySeedChecksum({ ...data, asOf: first })).toThrow('UNSUPPORTED_REVISION_TARGET');
    expect(() => studySeedChecksum({ ...data, memberships: [{ ...data.memberships[0], effectiveUntil: first }] })).toThrow('UNSUPPORTED_MEMBERSHIP');
    expect(() => studySeedChecksum({ ...data, series: data.series.slice(1) })).toThrow('INCOMPLETE_PROJECTION');
    expect(() => studySeedChecksum({ ...data, series: [...data.series, { ...data.series[0], ticker: 'EXTRA', symbolId: 3 }] })).toThrow('INCOMPLETE_PROJECTION');
    data.series[0].knownAt = first;
    expect(() => studySeedChecksum(data)).toThrow('INCOMPLETE_PROJECTION');
    data.series[0].knownAt = asOf;
    data.series[0].bars[40].date = dates[41];
    expect(() => studySeedChecksum(data)).toThrow('INCOMPLETE_PROJECTION');
  });
});
