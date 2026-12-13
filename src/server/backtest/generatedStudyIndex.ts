/** A target-only, generated study index. No provider, persistence, job,
 * images, observed prices or exchange calendar. Each series is ONE complete
 * snapshot published on the requested generated session, not a revision log. */
import {agreedFamily} from '../../shared/patternFamily';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ChartConditionSchema, evaluateChartCondition, type ChartCondition } from '../../shared/chartConditions';
import { compare, finalTrace, minmax, resample, round, MIN_RELATIVE_CLOSE_RANGE } from '../../shared/chartScore';
import { buildGeneratedOfflineIndex, type GeneratedIndexInput, type GeneratedIndexQuery } from './generatedOfflineIndex';

const MAX_MEMBERS = 2051;
const HISTORY = 320;
const METHOD = 'generated-offline-study-v1';
type Series = GeneratedIndexInput['series'][number] & { knownAt: string };
type Member = Pick<Series, 'symbolId' | 'ticker'>;
export type GeneratedStudyInput = Omit<GeneratedIndexInput, 'series'> & { series: Series[] };
export type GeneratedStudyQuery = GeneratedIndexQuery & { sameFamily?: true; condition?: ChartCondition; minScore?: number };

const reasons = () => ({
  missing: 0, duplicate: 0, identity: 0, interval: 0, invalid: 0,
  history: 0, gap: 0, stale: 0, future: 0, flat: 0,
});
type Reason = keyof ReturnType<typeof reasons>;
type Entry = Member & {
  closes: number[]; vector: number[]; checksum: string; historyChecksum: string;
};
type Guard = ReturnType<typeof buildGeneratedOfflineIndex>;
type Evidence = { value: number; close: number; historyBars: number; checksum: string };
type Candidate = { entry: Entry; metrics: ReturnType<typeof compare>; evidence?: Evidence };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const row = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x);
const date = z.iso.date();

// The reference index has already checked the target is an exact demo weekday.
function datesThrough(asOf: string) {
  const dates: string[] = [];
  for (let t = Date.parse(asOf + 'T00:00:00Z'); dates.length < HISTORY; t -= 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() % 6 !== 0) dates.push(d.toISOString().slice(0, 10));
  }
  return dates.reverse();
}

function inspect(raw: unknown, member: Member, days: string[], window: number): Reason | Entry {
  if (!row(raw) || raw.symbolId !== member.symbolId || raw.ticker !== member.ticker) return 'identity';
  if (raw.interval !== '1D') return 'interval';
  if (!Array.isArray(raw.bars) || raw.bars.length > HISTORY || Object.keys(raw).length !== 5) return 'invalid';
  if (!raw.bars.length) return 'history';
  const asOf = days[HISTORY - 1];
  const closes: number[] = [];
  let gap = false;
  for (const bar of raw.bars) {
    if (!row(bar) || Object.keys(bar).length !== 2 || typeof bar.date !== 'string' ||
        typeof bar.close !== 'number' || !Number.isFinite(bar.close) || bar.close <= 0) return 'invalid';
    if (bar.date !== days[closes.length]) {
      if (!date.safeParse(bar.date).success) return 'invalid';
      if (bar.date > asOf) return 'future';
      gap = true;
    }
    closes.push(bar.close);
  }
  if (raw.bars.at(-1).date < asOf) return 'stale';
  if (raw.knownAt !== asOf) return 'invalid';
  if (closes.length !== HISTORY) return 'history';
  if (gap) return 'gap';
  const tail = closes.slice(-window);
  const high = Math.max(...tail);
  const vector = minmax(resample(tail));
  if (!vector || (high - Math.min(...tail)) / high < MIN_RELATIVE_CLOSE_RANGE) return 'flat';
  // Canonical date/close serialization. Never retain input objects or metadata.
  const bars = closes.map((close, i) => ({ date: days[i], close }));
  return {
    symbolId: member.symbolId, ticker: member.ticker, closes, vector,
    checksum: digest(bars.slice(-window)), historyChecksum: digest(bars),
  };
}

export function buildGeneratedStudyIndex(raw: unknown) {
  if (!row(raw) || !Array.isArray(raw.series) || raw.series.length > 2 * MAX_MEMBERS ||
      !Array.isArray(raw.memberships) || raw.memberships.length > 64 ||
      raw.memberships.some(m => !row(m) || !Array.isArray(m.members) || m.members.length > MAX_MEMBERS)) {
    throw new Error('INVALID_INDEX_INPUT');
  }
  // Use the existing authority on source, membership version, exact targets,
  // and query shape. Validate the envelope before touching 320-bar histories.
  const guard = buildGeneratedOfflineIndex({ ...raw, series: [] });
  const { membership, asOf, window } = guard.manifest;
  const input = raw as GeneratedStudyInput;
  const cohort = input.memberships.find(m => m.knownAt === membership.knownAt &&
    m.effectiveFrom === membership.effectiveFrom && m.effectiveUntil === membership.effectiveUntil)!;
  const members = [...cohort.members].sort((a, b) => a.symbolId - b.symbolId);
  const days = datesThrough(asOf);
  const byId = new Map<number, unknown>(), duplicateIds = new Set<number>();
  const seen = new Set<string>(), duplicateTickers = new Set<string>();
  for (const item of raw.series) {
    if (!row(item)) continue;
    if (typeof item.ticker === 'string') {
      if (seen.has(item.ticker)) duplicateTickers.add(item.ticker);
      seen.add(item.ticker);
    }
    if (typeof item.symbolId !== 'number') continue;
    if (byId.has(item.symbolId)) duplicateIds.add(item.symbolId);
    byId.set(item.symbolId, item);
  }

  const counts = reasons(), entries: Entry[] = [];
  const hash = createHash('sha256').update(JSON.stringify([METHOD, HISTORY, days[0], asOf]));
  for (const member of members) {
    const { symbolId, ticker } = member;
    const item = duplicateIds.has(symbolId) || duplicateTickers.has(ticker) ? 'duplicate'
      : !byId.has(symbolId) ? 'missing' : inspect(byId.get(symbolId), member, days, window);
    // A rejected history contributes only its reason, never an unknown price.
    hash.update(JSON.stringify([symbolId, ticker, typeof item === 'string' ? item : item.historyChecksum]));
    if (typeof item === 'string') counts[item]++;
    else entries.push(item);
  }

  // Bind the snapshot to the original shape-only projection. The reference
  // builder independently rechecks every admitted identity and trailing date.
  const tailDays = days.slice(-window);
  const projection = buildGeneratedOfflineIndex({
    ...input,
    series: entries.map(({ symbolId, ticker, closes }) => ({
      symbolId, ticker, interval: '1D',
      bars: closes.slice(-window).map((close, i) => ({ date: tailDays[i], close })),
    })),
  }).manifest;
  if (projection.coverage.evaluated !== entries.length) throw new Error('INVALID_PROJECTION');
  const coverage = Object.freeze({
    requested: members.length, evaluated: entries.length, unavailable: members.length - entries.length,
    reasons: Object.freeze(counts),
  });
  const manifest = Object.freeze({
    ...projection, coverage, method: METHOD, historyBars: HISTORY, historyStart: days[0],
    projectionChecksum: projection.checksum, checksum: hash.update(projection.checksum).digest('hex'),
  });
  return seal(manifest, guard, entries);
}

const filterSchema = z.strictObject({
  condition: ChartConditionSchema.optional(), minScore: z.number().int().min(0).max(100).optional(),
}).refine(f => (f.condition === undefined) === (f.minScore === undefined));

function seal<M extends Pick<Guard['manifest'], 'start' | 'asOf' | 'window' | 'coverage'>>(manifest: M, guard: Guard, entries: Entry[]) {
  return Object.freeze({
    manifest,
    search(raw: unknown) {
      if (!row(raw)) throw new Error('INVALID_QUERY');
      const { condition: request, minScore: floor, sameFamily, ...shape } = raw;
      if (sameFamily !== undefined && (sameFamily !== true || request !== undefined)) throw new Error('INVALID_QUERY');
      guard.search(shape); // exact target, limit, finite bounds and flat-trace checks
      const filter = filterSchema.safeParse({ condition: request, minScore: floor });
      if (!filter.success) throw new Error('INVALID_QUERY');
      const { condition, minScore } = filter.data;
      const { trace, limit = 8 } = shape as GeneratedIndexQuery;
      const query = minmax(resample(trace))!;
      const family = sameFamily ? agreedFamily(query) : undefined;
      if (sameFamily && !family) throw new Error('AMBIGUOUS_PATTERN');
      let excluded = 0;
      const qualified: Candidate[] = [];
      let conditionMiss = 0, belowScore = 0;
      for (const entry of entries) {
        if (family && agreedFamily(entry.vector) !== family) { excluded++; continue; }
        let evidence: Evidence | undefined;
        if (condition) {
          const test = evaluateChartCondition(condition, entry.closes);
          if (test.status === 'miss') { conditionMiss++; continue; }
          // Every valid study fits the exact 320-bar history. Any other failure
          // indicates a broken invariant, not a negative match.
          if (test.status !== 'match') throw new Error('INVALID_STUDY');
          evidence = Object.freeze({
            value: test.value, close: test.close, historyBars: test.historyBars, checksum: entry.historyChecksum,
          });
        }
        const metrics = compare(query, entry.vector);
        // Same inclusive, displayed one-decimal floor as chartSimilarity.
        if (minScore !== undefined && round(metrics.score, 1) < minScore) { belowScore++; continue; }
        qualified.push({ entry, metrics, evidence });
      }
      qualified.sort((a, b) => b.metrics.score - a.metrics.score ||
        b.metrics.shapeCorrelation - a.metrics.shapeCorrelation || a.entry.symbolId - b.entry.symbolId);
      const matches = qualified.slice(0, limit).map(({ entry, metrics, evidence }) => Object.freeze({
        symbolId: entry.symbolId, ticker: entry.ticker, start: manifest.start, through: manifest.asOf,
        bars: manifest.window, trace: Object.freeze(finalTrace(entry.vector)), checksum: entry.checksum,
        score: round(metrics.score, 1), normalizedFit: round(metrics.normalizedFit, 4),
        shapeCorrelation: round(metrics.shapeCorrelation, 4), slopeCorrelation: round(metrics.slopeCorrelation, 4),
        ...(evidence ? { ruleEvidence: evidence } : {}),
      }));
      const coverage = Object.freeze({
        ...manifest.coverage, qualified: qualified.length, filteredOut: conditionMiss + belowScore + excluded,
        conditionMiss, belowScore,
      });
      return Object.freeze({
        ...(family ? {family:{name:family,matching:qualified.length,excluded}} : {}),
        ...manifest, coverage, trace: Object.freeze(finalTrace(query)), matches: Object.freeze(matches),
        ...(condition ? { condition: Object.freeze(condition), minScore } : {}),
      });
    },
  });
}

export type GeneratedStudyResult = ReturnType<ReturnType<typeof buildGeneratedStudyIndex>['search']>;
