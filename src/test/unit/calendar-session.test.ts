import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { demoCalendarSession as get, type CalendarInterval } from '../../server/backtest/calendarSession';
import { evaluateChartCondition as evaluate } from '../../shared/chartConditions';

const at = (day: number, t: string) => '2026-08-' + String(day).padStart(2, '0') + 'T' + t + '+05:30';
const utc = (local: string) => new Date(Date.parse(local)).toISOString();
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const off = at(6, '15:30:00'), short = at(7, '10:55:00'), regular = at(10, '15:30:00');
const fixed = at(10, '15:35:00'), restored = at(10, '15:40:00');
const intervals: CalendarInterval[] = ['5m', '15m'];
const day = (n: number) => at(n, '00:00:00').slice(0, 10);

describe('separately anchored simulated sessions', () => {
  it.each(intervals)('counts a scheduled closure separately from an unavailable %s price', interval => {
    const r = get(930001, off, restored, interval);
    expect(r).toMatchObject({
      session: day(6), reason: 'closed-session', expectedThrough: null, sourceThrough: null, through: null,
      expectedBars: interval === '15m' ? 25 : 75, bars: [], historyBars: 0, missingEnds: [], historyChecksum: hash([]),
    });
    expect(r.schedule.map(d => d.date)).toEqual([day(5), day(6)]);
    expect(r.schedule[1]).toEqual({
      date: day(6), kind: 'closed', open: null, close: null, expectedThrough: null, expectedBars: 0, discardedSourceBars: 0,
    });
    expect(get(930001, off, off, interval).historyChecksum).toBe(r.historyChecksum);
  });

  it.each(intervals)('does not borrow a previous close for an empty scheduled target (%s)', interval => {
    const ending = interval === '5m' ? '09:19:59.999' : '09:29:59.999';
    for (const t of ['08:00:00', '09:15:00', ending]) {
      expect(get(930004, at(10, t), restored, interval)).toMatchObject({
        reason: 'no-complete-bar', expectedBars: interval === '5m' ? 95 : 31,
        expectedThrough: null, sourceThrough: null, through: null, historyBars: 0, bars: [], missingEnds: [],
      });
    }
    const first = at(10, interval === '5m' ? '09:20:00' : '09:30:00');
    expect(get(930001, first, first, interval)).toMatchObject({ reason: 'stale', through: null, bars: [] });
    expect(get(930001, first, restored, interval)).toMatchObject({
      reason: 'fresh', through: utc(first), historyBars: interval === '5m' ? 96 : 32,
    });
  });

  it('omits incomplete short-day fragments and groups the next session from its own open', () => {
    const full = get(930001, regular, restored, '5m');
    const grouped = get(930001, regular, restored, '15m');
    expect(full.schedule.map(d => d.expectedBars)).toEqual([75, 0, 20, 0, 0, 75]);
    expect(grouped.schedule.map(d => d.expectedBars)).toEqual([25, 0, 6, 0, 0, 25]);
    expect(grouped.schedule.map(d => d.kind)).toEqual(['regular', 'closed', 'short', 'closed', 'closed', 'regular']);
    expect(grouped.schedule[2]).toEqual({
      date: day(7), kind: 'short', open: utc(at(7, '09:15:00')), close: utc(short),
      expectedThrough: utc(at(7, '10:45:00')), expectedBars: 6, discardedSourceBars: 2,
    });
    expect(full.bars).toHaveLength(170);
    expect(grouped.bars).toHaveLength(56);
    const independent = [5, 7, 10].flatMap(n => full.bars.filter(b => b.end.startsWith(day(n))).filter((_, i) => i % 3 === 2));
    expect(grouped.bars).toEqual(independent);
    expect(grouped.bars.slice(30, 32)).toEqual([
      { end: utc(at(7, '10:45:00')), close: 111.33 }, { end: utc(at(10, '09:30:00')), close: 112.33 },
    ]);
    expect(grouped.bars).not.toEqual(full.bars.filter((_, i) => i % 3 === 2));
  });

  it('applies a hard price cutoff even when the knowledge date is many days later', () => {
    const r = get(930001, short, restored, '5m');
    expect(r.schedule.map(s => s.date)).toEqual([day(5), day(6), day(7)]);
    expect(r).toMatchObject({ reason: 'fresh', historyBars: 95, expectedThrough: utc(short), through: utc(short) });
    expect(r.bars.at(-1)?.close).toBe(111.73);
    expect(get(930001, at(7, '17:00:00'), restored, '5m').bars).toEqual(r.bars);
    expect(get(930001, at(7, '10:49:59.999'), restored, '15m').schedule.at(-1)?.discardedSourceBars).toBe(0);
    expect(get(930001, at(7, '10:50:00'), restored, '15m').schedule.at(-1)?.discardedSourceBars).toBe(1);
  });
});

describe('exact releases, no lookahead or gap filling', () => {
  it('distinguishes a stale terminal from a gap in a previous session', () => {
    const earlier = at(10, '15:39:59.999');
    expect(get(930002, short, earlier, '5m')).toMatchObject({
      reason: 'stale', through: null, sourceThrough: utc(at(7, '10:50:00')), missingEnds: [utc(short)],
    });
    expect(get(930002, regular, earlier, '5m')).toMatchObject({
      reason: 'gap', missingEnds: [utc(short)], sourceThrough: utc(regular), through: null, historyBars: 0,
    });
    expect(get(930002, regular, restored, '5m')).toMatchObject({ reason: 'fresh', historyBars: 170 });
    expect(get(930002, regular, earlier, '15m')).toMatchObject({ reason: 'fresh', missingEnds: [], historyBars: 56 });
    expect(get(930002, regular, restored, '15m').historyChecksum).toBe(get(930002, regular, earlier, '15m').historyChecksum);
  });

  it.each(intervals)('requires the interior Aug 7 10:10 constituent even outside a trailing %s shape', interval => {
    const missing = utc(at(7, '10:10:00'));
    const before = get(930004, regular, at(10, '15:39:59.999'), interval);
    expect(before).toMatchObject({ reason: 'gap', bars: [], through: null, missingEnds: [missing] });
    const after = get(930004, regular, restored, interval);
    expect(after.reason).toBe('fresh');
    expect(after.bars.some(b => b.end === missing)).toBe(interval === '5m');
    const atClose = get(930004, regular, regular, interval);
    expect(atClose).toMatchObject({ reason: 'stale', missingEnds: [missing, utc(regular)] });
    expect(get(930003, regular, at(10, '15:31:59.999'), interval).reason).toBe('stale');
    expect(get(930003, regular, at(10, '15:32:00'), interval).reason).toBe('fresh');
  });

  it('detects a real study change without a changed trailing 20-close shape', () => {
    const before = get(930006, regular, at(10, '15:34:59.999'), '15m');
    const after = get(930006, regular, fixed, '15m');
    expect(before.bars.slice(-20)).toEqual(after.bars.slice(-20));
    expect(before.bars[30]).toEqual({ end: utc(at(7, '10:45:00')), close: 176.05 });
    expect(after.bars[30]).toEqual({ end: utc(at(7, '10:45:00')), close: 178.55 });
    expect(before.historyChecksum).not.toBe(after.historyChecksum);
    const condition = { indicator: 'RSI', period: 26, direction: 'above', threshold: 53 };
    const study = (bars: typeof before.bars) => evaluate(condition, bars.map(b => b.close));
    expect(study(after.bars.slice(-25))).toEqual({ status: 'insufficient-history' });
    expect(study(before.bars)).toMatchObject({ status: 'match', value: expect.closeTo(53.25948162, 7), historyBars: 56 });
    expect(study(after.bars)).toMatchObject({ status: 'miss', value: expect.closeTo(52.87619524, 7), historyBars: 56 });
    expect(get(930006, short, short, '15m').bars.at(-1)?.close).toBe(176.05);
    expect(get(930006, short, fixed, '15m').bars.at(-1)?.close).toBe(178.55);
  });

  it('binds every required slot and the schedule to a canonical receipt independent of display timezone', () => {
    const r = get(930001, regular, restored, '15m');
    const source = get(930001, regular, restored, '5m').bars;
    const slots = source.filter(b => !(b.end.startsWith(day(7)) && b.end > utc(at(7, '10:45:00'))))
      .map(b => [b.end, new Date(Date.parse(b.end) + 20_000).toISOString(), b.close]);
    expect(slots).toHaveLength(168);
    expect(r.historyChecksum).toBe(hash(r.bars));
    expect(r.checksum).toBe(hash([
      'generated-calendar-session-v1', 'demo', 'DETERMINISTIC_DEMO_V1', 930001, 'Asia/Kolkata', '5m', '15m',
      utc(regular), utc(restored), day(10), r.schedule, 'fresh', slots, r.historyChecksum,
    ]));
    expect(get(930001, utc(regular), utc(restored), '15m')).toEqual(r);
    expect(get(930001, regular, utc(restored), '15m')).toEqual(r);
    for (const obj of [r, r.bars, r.bars[0], r.missingEnds, r.schedule, r.schedule[0]]) expect(Object.isFrozen(obj)).toBe(true);
  });

  it('rejects unscheduled targets, other clocks, pre-cutoff reads and unsupported cadence', () => {
    for (const d of [5, 8, 9]) expect(() => get(930001, at(d, '15:30:00'), restored, '5m')).toThrow();
    for (const t of ['2026-08-10T15:30:00', '2026-08-10T15:30:00+00:00', '2026-08-10T15:30:00.12345+05:30']) {
      expect(() => get(930001, t, restored, '5m')).toThrow('INVALID_CALENDAR_INSTANT');
    }
    expect(() => get(930001, short, off, '5m')).toThrow('INVALID_KNOWLEDGE_INSTANT');
    expect(() => get(930001, regular, at(10, '16:00:00.001'), '5m')).toThrow('INVALID_KNOWLEDGE_INSTANT');
    expect(() => get(930007, regular, restored, '5m')).toThrow('UNKNOWN_CALENDAR_ID');
    for (const i of ['1m', '30m', '1h', '1D']) expect(() => get(930001, regular, restored, i as CalendarInterval)).toThrow('UNSUPPORTED_INTERVAL');
  });

  it('never consults the wall clock or a market feed', () => {
    const network = vi.spyOn(globalThis, 'fetch');
    const time = vi.spyOn(Date, 'now').mockImplementation(() => { throw new Error('WALL_CLOCK'); });
    try {
      const result = get(930005, regular, restored, '15m');
      expect(result.historyBars).toBe(56);
      expect(network).not.toHaveBeenCalled();
    } finally {
      time.mockRestore();
      network.mockRestore();
    }
  });
});
