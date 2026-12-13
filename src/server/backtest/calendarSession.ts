/** Fictional, explicitly scheduled sessions only. This is not a venue
 * calendar, licensed series, live clock or claim of exchange coverage. */
import { createHash } from 'node:crypto';

const STEP = 300_000;
const OFFSET = 330 * 60_000;
const METHOD = 'generated-calendar-session-v1';
const targets = ['2026-08-06', '2026-08-07', '2026-08-10'] as const;
const calendar = [
  { date: '2026-08-05', kind: 'regular', count: 75, before: 0 },
  { date: '2026-08-06', kind: 'closed', count: 0, before: 75 },
  { date: '2026-08-07', kind: 'short', count: 20, before: 75 },
  { date: '2026-08-08', kind: 'closed', count: 0, before: 95 },
  { date: '2026-08-09', kind: 'closed', count: 0, before: 95 },
  { date: '2026-08-10', kind: 'regular', count: 75, before: 95 },
] as const;
export type CalendarInterval = '5m' | '15m';
export type CalendarReason = 'fresh' | 'closed-session' | 'no-complete-bar' | 'stale' | 'gap';
type ScheduledDay = typeof calendar[number];
type Slot = [string, string | null, number | null];

const iso = (ms: number) => new Date(ms).toISOString();
const clock = (date: string, time: string) => Date.parse(date + 'T' + time + '+05:30');
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function instant(value: string) {
  if (typeof value !== 'string' ||
      !/^2026-08-(?:0[5-9]|10)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?(?:Z|\+05:30)$/.test(value)) {
    throw new Error('INVALID_CALENDAR_INSTANT');
  }
  return Date.parse(value);
}

// Session boundaries restart the aggregation. The final two 5m slots of
// the short day do not become inputs to the next session's first 15m close.
function plan(day: ScheduledDay, price: number, stride: number) {
  const start = clock(day.date, '09:15:00');
  const end = start + day.count * STEP;
  const elapsed = Math.max(0, Math.floor((Math.min(price, end) - start) / STEP));
  const expectedBars = Math.floor(elapsed / stride);
  return Object.freeze({
    date: day.date, kind: day.kind,
    open: day.count ? iso(start) : null,
    close: day.count ? iso(end) : null,
    expectedThrough: expectedBars ? iso(start + expectedBars * stride * STEP) : null,
    expectedBars, discardedSourceBars: elapsed % stride,
  });
}

const lateRelease = clock('2026-08-10', '15:40:00');
const correctedAt = clock('2026-08-10', '15:35:00');
function sourceSlot(i: number, day: ScheduledDay, n: number, knowledge: number): Slot {
  const end = clock(day.date, '09:15:00') + n * STEP;
  // The generator ordinal includes all scheduled source closes, even ones
  // omitted by a wider cadence. Arrival order never changes the price path.
  const u = day.before + n;
  let cents = 10000 + 1200 * i + (i - 3) * u + ((u * 17 * i) % 53) * 3
    + Math.round(160 * Math.sin((u + i) / (i + 2)));
  let publication = end + (i === 3 ? 120 : 20) * 1000;
  if (day.kind === 'short') {
    if ((i === 4 && n === 11) || (i === 2 && n === 20)) publication = lateRelease;
    if (i === 6 && n === 18 && knowledge >= correctedAt) {
      publication = correctedAt;
      cents += 250;
    }
  }
  return publication <= knowledge ? [iso(end), iso(publication), cents / 100] : [iso(end), null, null];
}

/** Fixed demo IDs 930001–930006. Price time determines required slots;
 * knowledge time determines the publication visible for each one. All prior
 * complete buckets are part of the study warm-up, not just the shape tail. */
export function demoCalendarSession(symbolId: number, asOf: string, asKnownAt: string, interval: CalendarInterval) {
  if (!Number.isInteger(symbolId) || symbolId < 930001 || symbolId > 930006) throw new Error('UNKNOWN_CALENDAR_ID');
  if (interval !== '5m' && interval !== '15m') throw new Error('UNSUPPORTED_INTERVAL');
  const price = instant(asOf), knowledge = instant(asKnownAt);
  const localDay = iso(price + OFFSET).slice(0, 10);
  const session = targets.find(date => date === localDay);
  if (!session) throw new Error('UNSUPPORTED_CALENDAR_TARGET');
  if (knowledge < price || knowledge > clock('2026-08-10', '16:00:00')) throw new Error('INVALID_KNOWLEDGE_INSTANT');
  const stride = interval === '5m' ? 1 : 3;
  const days = calendar.filter(day => day.date <= session);
  const schedule = days.map(day => plan(day, price, stride));
  const target = schedule[schedule.length - 1];
  const { expectedThrough } = target;
  const expectedBars = schedule.reduce((total, d) => total + d.expectedBars, 0);

  const slots: Slot[] = [], missingEnds: string[] = [];
  const bars: { end: string; close: number }[] = [];
  let sourceThrough: string | null = null;
  // A closed date or a target with no completed bucket never borrows the
  // preceding session. Still disclose scheduled counts, not missing prices.
  if (expectedThrough !== null) {
    for (const [j, day] of days.entries()) {
      for (let n = 1; n <= schedule[j].expectedBars * stride; n++) {
        const slot = sourceSlot(symbolId - 930000, day, n, knowledge);
        slots.push(slot);
        if (slot[1] === null) missingEnds.push(slot[0]);
        else sourceThrough = slot[0];
      }
    }
  }
  const reason: CalendarReason = target.kind === 'closed' ? 'closed-session'
    : !expectedThrough ? 'no-complete-bar' : sourceThrough !== expectedThrough ? 'stale'
      : missingEnds.length ? 'gap' : 'fresh';
  const through = reason === 'fresh' ? expectedThrough : null;
  if (reason === 'fresh') {
    // Each day's required source count is an exact multiple of stride.
    for (let i = stride - 1; i < slots.length; i += stride) {
      bars.push(Object.freeze({ end: slots[i][0], close: slots[i][2]! }));
    }
  }
  const historyChecksum = digest(bars);
  const mode = 'demo', source = 'DETERMINISTIC_DEMO_V1', timezone = 'Asia/Kolkata', sourceInterval = '5m';
  const checksum = digest([
    METHOD, mode, source, symbolId, timezone, sourceInterval, interval, iso(price), iso(knowledge),
    session, schedule, reason, slots, historyChecksum,
  ]);
  Object.freeze(schedule);
  Object.freeze(bars);
  Object.freeze(missingEnds);
  return Object.freeze({
    mode, source, method: METHOD, symbolId, interval, sourceInterval, timezone,
    asOf: iso(price), asKnownAt: iso(knowledge), session, reason, expectedThrough, sourceThrough, through,
    expectedBars, historyBars: bars.length, bars, missingEnds, historyChecksum, checksum, schedule,
  });
}

export type CalendarSessionResult = ReturnType<typeof demoCalendarSession>;
