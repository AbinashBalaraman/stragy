/** Private, offline correctness exercise. No provider, route, persistent store or
 * observed data support. A caller's synthetic fixture is not evidence of rights,
 * exchange membership, a real session calendar or the quality of the score. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  compare, minmax, resample, MIN_RELATIVE_CLOSE_RANGE, MIN_USER_RANGE,
} from '../../shared/chartScore';

const maxStocks = 10_000;
const session = z.iso.date().refine(d => d >= '1900-01-01');
const positiveId = z.number().int().positive();
const member = z.strictObject({
  symbolId: positiveId,
  ticker: z.string().regex(/^[A-Z0-9][A-Z0-9&.-]{0,31}$/),
});
type Member = z.infer<typeof member>;
const scope = {
  universe: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  asOf: session,
  interval: z.literal('1D'),
  window: z.union([z.literal(20), z.literal(40), z.literal(60), z.literal(120)]),
};
const cohort = z.strictObject({
  effectiveFrom: session, effectiveUntil: session, knownAt: session,
  expected: positiveId.max(maxStocks), members: z.array(member).max(maxStocks),
}).refine(x => x.effectiveFrom < x.effectiveUntil);
const payload = z.strictObject({
  ...scope, mode: z.literal('demo'), source: z.literal('DETERMINISTIC_DEMO_V1'),
  memberships: z.array(cohort).max(64),
  series: z.array(z.unknown()).max(maxStocks * 2),
});
const bars = z.array(z.strictObject({ date: session, close: z.number().finite().positive() })).max(120);
const series = member.extend({interval: z.literal('1D'), bars});
const search = z.strictObject({
  ...scope, trace: z.array(z.number().finite().min(0).max(1)).min(16).max(128),
  limit: positiveId.max(8).default(8),
});
export type GeneratedIndexInput = Omit<z.infer<typeof payload>, 'series'> & {
  series: z.infer<typeof series>[];
};
export type GeneratedIndexQuery = z.input<typeof search>;

const atMidnight = (day: string) => Date.parse(day + 'T00:00:00Z');
/** One exact daily target. Weekends are not silently moved to Friday. */
function weekdayWindow(asOf: string, count: number) {
  const dates: string[] = [];
  for (let t = atMidnight(asOf); dates.length < count; t -= 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() % 6 !== 0) dates.push(d.toISOString().slice(0, 10));
  }
  if (dates[0] !== asOf) throw new Error('NON_SESSION_TARGET');
  return dates.reverse();
}

function selectCohort(input: z.infer<typeof payload>) {
  // Intervals are [effectiveFrom, effectiveUntil). A future announcement
  // cannot replace who was knowably eligible at the requested close.
  const valid = input.memberships.filter(m =>
    m.knownAt <= input.asOf && m.effectiveFrom <= input.asOf && input.asOf < m.effectiveUntil);
  if (valid.length !== 1) throw new Error(valid.length ? 'AMBIGUOUS_MEMBERSHIP' : 'UNAVAILABLE_MEMBERSHIP');
  const {members, expected, ...version} = valid[0];
  if (members.length !== expected ||
      new Set(members.map(s => s.symbolId)).size !== expected ||
      new Set(members.map(s => s.ticker)).size !== expected) {
    throw new Error('INVALID_MEMBERSHIP');
  }
  return {members: [...members].sort((a,b) => a.symbolId - b.symbolId), expected, ...version};
}

function isRow(row: unknown): row is Record<string, unknown> {
  return typeof row === 'object' && row !== null && !Array.isArray(row);
}

const emptyReasons = () => ({
  missing: 0, duplicate: 0, identity: 0, interval: 0, invalid: 0,
  history: 0, gap: 0, stale: 0, future: 0, flat: 0,
});
type Reason = keyof ReturnType<typeof emptyReasons>;
type Prepared = {vector: number[]; closes: number[]};

function prepare(row: unknown, target: Member, dates: string[]): Prepared | Reason {
  if (!isRow(row) || row.symbolId !== target.symbolId || row.ticker !== target.ticker) return 'identity';
  if (row.interval !== '1D') return 'interval';
  if (!Array.isArray(row.bars) || row.bars.length > dates.length) return 'invalid';
  const parsed = series.safeParse(row);
  if (!parsed.success) return 'invalid';
  const rows = parsed.data.bars;
  const last = dates[dates.length - 1];
  if (!rows.length) return 'history';
  if (rows.some(r => r.date > last)) return 'future';
  if (rows[rows.length - 1].date < last) return 'stale';
  if (rows.length !== dates.length) return 'history';
  if (rows.some((r, i) => r.date !== dates[i])) return 'gap';
  const closes = rows.map(r => r.close);
  const high = Math.max(...closes);
  const vector = minmax(resample(closes));
  return !vector || (high - Math.min(...closes)) / high < MIN_RELATIVE_CLOSE_RANGE
    ? 'flat' : {vector, closes};
}

/** Caller supplies a complete generated cohort and target-only histories, not
 * an archive. Unknown/ambiguous membership blocks the entire build. Individual
 * rejected histories are counted, never repaired, padded or scored. */
export function buildGeneratedOfflineIndex(raw: unknown) {
  if (isRow(raw) && raw.interval !== '1D') throw new Error('UNSUPPORTED_INTERVAL');
  const parsed = payload.safeParse(raw);
  if (!parsed.success) throw new Error('INVALID_INDEX_INPUT');
  const {mode, source, universe, interval, asOf, window} = parsed.data;
  const dates = weekdayWindow(asOf, window);
  const {members, expected, ...membership} = selectCohort(parsed.data);
  const target = Object.freeze({
    mode, source, universe, interval, asOf, window, start: dates[0],
    calendar: 'weekday-demo-v1', adjustment: 'unadjusted-demo',
    method: 'generated-offline-close-shape-v1', membership: Object.freeze(membership),
  });
  const byId = new Map<number, unknown>();
  const duplicateIds = new Set<number>();
  const seenTickers = new Set<string>();
  const duplicateTickers = new Set<string>();
  for (const row of parsed.data.series) {
    if (!isRow(row)) continue;
    if (typeof row.ticker === 'string') {
      if (seenTickers.has(row.ticker)) duplicateTickers.add(row.ticker);
      seenTickers.add(row.ticker);
    }
    if (typeof row.symbolId !== 'number') continue;
    if (byId.has(row.symbolId)) duplicateIds.add(row.symbolId);
    byId.set(row.symbolId, row);
  }
  const reasons = emptyReasons();
  const entries: (Member & {vector: number[]})[] = [];
  const digest = createHash('sha256').update(JSON.stringify(target));
  for (const m of members) {
    const item = duplicateIds.has(m.symbolId) || duplicateTickers.has(m.ticker) ? 'duplicate'
      : !byId.has(m.symbolId) ? 'missing' : prepare(byId.get(m.symbolId), m, dates);
    // Hash the projection actually admitted to this snapshot, in stable ID
    // order, not any unrelated cohort, input ordering or rejected raw data.
    digest.update(JSON.stringify([m.symbolId, m.ticker, typeof item === 'string' ? item : item.closes]));
    if (typeof item === 'string') reasons[item]++;
    else entries.push({...m, vector: item.vector});
  }
  const evaluated = entries.length;
  const coverage = Object.freeze({
    requested: expected, evaluated, unavailable: expected - evaluated, reasons: Object.freeze(reasons),
  });
  const status = evaluated === 0 ? 'unavailable' : evaluated === expected ? 'complete' : 'partial';
  const manifest = Object.freeze({
    ...target, status, coverage, checksum: digest.digest('hex'),
    warning: 'Generated weekday fixture only. Coverage is relative to its declared members, not an exchange.',
  });
  return sealIndex(manifest, entries);
}

type Entry = Member & {vector: number[]};
type Target = {universe: string; interval: '1D'; window: number; asOf: string};
/** Capture no caller-owned rows or dated histories. Only the selected target's
 * private vectors survive; each response is fresh, with no array aliases. */
function sealIndex<M extends Target>(manifest: M, entries: Entry[]) {
  return Object.freeze({
    manifest,
    search(raw: unknown) {
      if (isRow(raw) && raw.interval !== '1D') throw new Error('UNSUPPORTED_INTERVAL');
      const parsed = search.safeParse(raw);
      if (!parsed.success) throw new Error('INVALID_QUERY');
      const {universe, asOf, interval, window, trace, limit} = parsed.data;
      if (universe !== manifest.universe || asOf !== manifest.asOf ||
          interval !== manifest.interval || window !== manifest.window) throw new Error('TARGET_MISMATCH');
      const line = resample(trace);
      const query = minmax(line);
      if (!query || Math.max(...trace) - Math.min(...trace) < MIN_USER_RANGE ||
          Math.max(...line) - Math.min(...line) < MIN_USER_RANGE) throw new Error('FLAT_TRACE');
      const rows = entries.map(({symbolId, ticker, vector}) => ({symbolId, ticker, ...compare(query, vector)}));
      rows.sort((a,b) => b.score - a.score || b.shapeCorrelation - a.shapeCorrelation || a.symbolId - b.symbolId);
      const matches = Object.freeze(rows.slice(0, limit).map(r => Object.freeze(r)));
      return Object.freeze({...manifest, matches});
    },
  });
}
