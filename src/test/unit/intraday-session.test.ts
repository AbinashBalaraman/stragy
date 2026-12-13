import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  demoIntradaySession as demo, projectIntradaySession as project,
  type IntradaySessionInput, type SessionInterval,
} from '../../server/backtest/intradaySession';

const ist = (time: string) => '2026-08-05T' + time + '+05:30';
const utc = (time: string) => new Date(Date.parse(ist(time))).toISOString();
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const intervals: SessionInterval[] = ['5m', '15m'];
const tick = (n: number) => new Date(Date.UTC(2026, 7, 5, 3, 45 + n * 5)).toISOString();
function sample(n: number, close = 100 + n) {
  return { end: tick(n), knownAt: tick(n), close };
}
function fixture(patch: Partial<IntradaySessionInput> = {}): IntradaySessionInput {
  return {
    mode: 'demo', source: 'DETERMINISTIC_DEMO_V1', timezone: 'Asia/Kolkata', symbolId: 123,
    sourceInterval: '5m', interval: '5m', asOf: ist('15:30:00'), asKnownAt: ist('15:30:00'),
    bars: Array.from({ length: 75 }, (_, i) => sample(i + 1)), ...patch,
  };
}
function decision(asOf: string, interval: SessionInterval, asKnownAt = '16:00:00') {
  return project(fixture({ interval, asOf: ist(asOf), asKnownAt: ist(asKnownAt) }));
}

describe('one simulated Kolkata session at explicit price and publication instants', () => {
  it('separates pre-open, opening instant, first complete source close and first complete bucket', () => {
    expect(decision('09:10:00', '5m')).toMatchObject({ status: 'unavailable', reason: 'pre-open', sessionState: 'pre-open', expectedThrough: null });
    for (const time of ['09:15:00', '09:19:59.999']) {
      expect(decision(time, '5m')).toMatchObject({ status: 'unavailable', reason: 'no-complete-bar', sessionState: 'open', historyBars: 0 });
    }
    expect(decision('09:20:00', '5m').bars).toEqual([{ end: tick(1), close: 101 }]);
    expect(decision('09:29:59.999', '15m')).toMatchObject({ reason: 'no-complete-bar', sourceThrough: null, expectedBars: 0 });
    expect(decision('09:30:00', '15m').bars).toEqual([{ end: tick(3), close: 103 }]);
  });

  it.each(intervals)('anchors every %s bucket at 09:15, with no partial last close', interval => {
    const stride = interval === '5m' ? 1 : 3;
    for (let n = 1; n <= 75; n++) {
      for (const offset of [-1, 0, 1]) {
        const asOf = new Date(Date.parse(tick(n)) + offset).toISOString();
        const result = project(fixture({ asOf, asKnownAt: ist('16:00:00'), interval }));
        const count = Math.floor((offset < 0 ? n - 1 : n) / stride);
        expect(result.historyBars).toBe(count);
        expect(result.expectedThrough).toBe(count ? tick(count * stride) : null);
        expect(result.bars.at(-1)?.close).toBe(count ? 100 + count * stride : undefined);
      }
    }
  });

  it('does not use a later available 5m fragment as a 15m close', () => {
    const regular = decision('10:57:30', '15m');
    expect(regular).toMatchObject({ historyBars: 6, expectedThrough: utc('10:45:00'), sourceThrough: utc('10:45:00') });
    expect(decision('10:57:30', '5m')).toMatchObject({ historyBars: 20, expectedThrough: utc('10:55:00') });
    const data = fixture({ asOf: ist('10:57:30'), asKnownAt: ist('16:00:00'), interval: '15m' });
    data.bars.splice(18);
    expect(project(data)).toEqual(regular);
  });

  it('compares UTC and +05:30 as instants, even when the UTC calendar date differs', () => {
    const data = fixture();
    data.bars[0] = { end: ist('09:20:00'), knownAt: ist('09:20:00'), close: 101 };
    expect(project({ ...data, asOf: utc('15:30:00'), asKnownAt: '2026-08-05T10:00:00Z' })).toEqual(project(fixture()));
    const midnight = project(fixture({ asOf: '2026-08-04T18:30:00Z' }));
    expect(midnight).toEqual(decision('00:00:00', '5m', '15:30:00'));
    expect(midnight.open).toBe('2026-08-05T03:45:00.000Z');
    expect(midnight.close).toBe('2026-08-05T10:00:00.000Z');
  });

  it.each(intervals)('caps a post-close request at 15:30 without using the next day (%s)', interval => {
    const close = decision('15:30:00', interval);
    const after = decision('16:00:00', interval);
    expect(after).toMatchObject({ sessionState: 'closed', reason: 'fresh', historyBars: interval === '5m' ? 75 : 25, through: utc('15:30:00') });
    expect(after.historyChecksum).toBe(close.historyChecksum);
    expect(after.checksum).not.toBe(close.checksum);
    expect(after.bars).toEqual(close.bars);
    expect(after.bars.at(-1)).toEqual({ end: tick(75), close: 175 });
  });

  it('withholds a 15m bucket for a missing interior constituent and never fabricates an alternate close', () => {
    const data = fixture({ interval: '15m', asOf: tick(3), bars: [sample(1), sample(3)] });
    expect(project(data)).toMatchObject({
      reason: 'gap', missingEnds: [tick(2)], sourceThrough: tick(3), expectedThrough: tick(3), through: null,
      status: 'unavailable', bars: [], historyChecksum: hash([]),
    });
    data.bars.pop();
    expect(project(data)).toMatchObject({ reason: 'stale', missingEnds: [tick(2), tick(3)], sourceThrough: tick(1) });
    expect(project({ ...data, bars: [] })).toMatchObject({ reason: 'stale', sourceThrough: null });
  });

  it('includes invisible-to-shape constituents in the receipt and canonicalizes version order', () => {
    const data = fixture({ interval: '15m', asOf: tick(3), bars: [sample(3), sample(1), sample(2)] });
    const original = project(data);
    expect(original.checksum).toEqual(hash([
      'generated-intraday-session-v1', data.mode, data.source, data.symbolId, data.timezone, '5m', '15m',
      tick(3), tick(75), tick(0), tick(75), tick(3), 'fresh',
      [[tick(1), tick(1), 101], [tick(2), tick(2), 102], [tick(3), tick(3), 103]], hash([{ end: tick(3), close: 103 }]),
    ]));
    data.bars.reverse();
    expect(project(data)).toEqual(original);
    data.bars.push({ ...sample(2, 204), knownAt: tick(4) });
    const revised = project(data);
    expect(revised.historyChecksum).toBe(original.historyChecksum);
    expect(revised.checksum).not.toBe(original.checksum);
    expect(Object.isFrozen(revised.bars[0])).toBe(true);
    expect(Object.isFrozen(revised.missingEnds)).toBe(true);
  });

  it('does not consult the wall clock or future values', () => {
    const data = fixture({ asOf: tick(3), asKnownAt: tick(3) });
    const expected = project(data);
    data.bars.push({ end: tick(1), knownAt: tick(4), get close(): number { throw new Error('LOOKAHEAD'); } });
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => { throw new Error('WALL_CLOCK'); });
    try {
      expect(project(data)).toEqual(expected);
    } finally { clock.mockRestore(); }
  });
});

describe('strict source and scope', () => {
  it('rejects wrong offsets, clocks, calendar dates, decision order and timezone aliases', () => {
    for (const asOf of ['2026-08-05', '2026-08-05T04:00:00', '2026-08-05T04:00:00+00:00',
      '2026-08-05T04:00:00+05:00', '2026-08-05T24:00:00+05:30', '2026-08-04T18:29:59.999Z',
      '2026-08-05T18:30:00Z', '2026-08-05T07:00:60Z']) {
      expect(() => project(fixture({ asOf }))).toThrow();
    }
    expect(() => project(fixture({ asKnownAt: ist('15:29:59.999') }))).toThrow('KNOWLEDGE_BEFORE_CUTOFF');
    for (const patch of [{ timezone: 'IST' }, { symbolId: 0 }, { mode: 'real' }, { source: 'NSE' },
      { sourceInterval: '1m' }, { interval: '1m' }, { interval: '30m' }, { interval: '1h' }, { interval: '1D' }]) {
      expect(() => project({ ...fixture(), ...patch } as IntradaySessionInput)).toThrow('INVALID_SESSION_INPUT');
    }
  });

  it('rejects early publications, off-grid and overnight rows, wrong identity fields and duplicate timezone aliases', () => {
    const row = sample(1);
    for (const patch of [
      { knownAt: ist('09:19:59.999') }, { end: tick(0) }, { end: ist('09:19:59') },
      { end: '2026-08-04T10:00:00Z' }, { knownAt: '2026-08-06T03:45:00Z' },
      { end: tick(76), knownAt: tick(76) }, { close: 0 }, { close: NaN }, { close: Infinity },
      { symbolId: 999 }, { interval: '1m' }, { volume: 0 },
    ]) expect(() => project(fixture({ bars: [{ ...row, ...patch }], asKnownAt: ist('16:00:00') }))).toThrow();
    expect(() => project(fixture({ bars: [row, { ...row, knownAt: ist('09:20:00') }] }))).toThrow('AMBIGUOUS_PUBLICATION');
  });
});

describe('six generated tapes', () => {
  it.each(intervals)('prioritizes a stale final source and observes exact release boundaries for %s', interval => {
    const reasons = (price: string, knowledge: string) => [1, 2, 3, 4, 5, 6].map(i =>
      demo(920000 + i, ist(price), ist(knowledge), interval).reason);
    expect(reasons('14:16:00', '14:16:00')).toEqual(['fresh', 'fresh', 'stale', 'gap', 'gap', 'fresh']);
    expect(reasons('14:16:00', '14:50:00')).toEqual(['fresh', 'fresh', 'fresh', 'gap', 'fresh', 'fresh']);
    expect(reasons('15:30:00', '15:30:19.999')).toEqual(Array(6).fill('stale'));
    expect(reasons('15:30:00', '15:30:20')).toEqual(['fresh', 'fresh', 'stale', 'gap', 'fresh', 'fresh']);
    expect(reasons('15:30:00', '15:32:00')).toEqual(['fresh', 'fresh', 'fresh', 'gap', 'fresh', 'fresh']);
    expect(reasons('15:30:00', '15:40:00')).toEqual(Array(6).fill('fresh'));
  });

  it('applies the terminal correction only at its publication and does not alter earlier receipts', () => {
    const original = demo(920006, ist('15:30:00'), ist('15:34:59.999'), '15m');
    const corrected = demo(920006, ist('15:30:00'), ist('15:35:00'), '15m');
    expect(original.bars.at(-1)?.close).toBe(173.76);
    expect(corrected.bars.at(-1)?.close).toBe(176.26);
    expect(original.bars.slice(0, -1)).toEqual(corrected.bars.slice(0, -1));
    expect(original.historyChecksum).not.toBe(corrected.historyChecksum);
    expect(demo(920006, utc('15:30:00'), utc('15:34:59.999'), '15m')).toEqual(original);
    expect(() => demo(920000, ist('15:30:00'), ist('15:35:00'), '5m')).toThrow('UNSUPPORTED_SESSION_FIXTURE');
  });
});
