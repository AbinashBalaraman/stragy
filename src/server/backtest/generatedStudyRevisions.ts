/** Deterministic, generated-only restatements. The target session, membership
 * and original series publication are fixed; corrections become knowable only
 * on their own release dates. No I/O, external providers or shared caches. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { minmax, resample, MIN_RELATIVE_CLOSE_RANGE } from '../../shared/chartScore';
import type { GeneratedCorrectionBatch } from './generatedCorrectionStore';
import { buildGeneratedStudyIndex, type GeneratedStudyInput } from './generatedStudyIndex';

const TARGET = '2026-08-05';
const MAX_BATCHES = 31; // 32 releases including the original projection
const MAX_CHANGES = 128;
const day = z.iso.date();
const token = z.string().regex(/^[a-f0-9]{64}$/);
const correction = z.strictObject({
  expectedRevision: token,
  publishedOn: day,
  expectedChanges: z.number().int().min(1).max(MAX_CHANGES),
  changes: z.array(z.strictObject({
    symbolId: z.number().int().positive(),
    ticker: z.string().regex(/^[A-Z0-9][A-Z0-9&.-]{0,31}$/),
    date: day,
    previousClose: z.number().finite().positive(),
    close: z.number().finite().positive(),
  })).min(1).max(MAX_CHANGES),
});

function verifyChain(seedChecksum: string, timeline: readonly GeneratedCorrectionBatch[]) {
  if (!token.safeParse(seedChecksum).success || !Array.isArray(timeline)) throw new Error('INVALID_TIMELINE');
  if (timeline.length > MAX_BATCHES) throw new Error('SNAPSHOT_LIMIT');
  let publishedOn = TARGET, revision = seedChecksum;
  let parentRevision: string | null = null;
  const batches: GeneratedCorrectionBatch[] = [];
  for (const raw of timeline) {
    if (!Array.isArray(raw?.changes) || raw.changes.length > MAX_CHANGES) throw new Error('INVALID_CORRECTION');
    const parsed = correction.safeParse(raw);
    if (!parsed.success) throw new Error('INVALID_CORRECTION');
    const batch = parsed.data;
    if (batch.expectedRevision !== revision) throw new Error('STALE_REVISION');
    if (batch.publishedOn <= publishedOn) throw new Error('NON_MONOTONIC_PUBLICATION');
    if (batch.expectedChanges !== batch.changes.length) throw new Error('PARTIAL_CORRECTION');
    const seen = new Set<string>();
    const payload = batch.changes.map(({ symbolId, ticker, date, previousClose, close }) => {
      const key = symbolId + ':' + date;
      if (seen.has(key)) throw new Error('DUPLICATE_CORRECTION');
      seen.add(key);
      if (previousClose === close) throw new Error('UNCHANGED_CLOSE');
      return [symbolId, ticker, date, previousClose, close];
    });
    parentRevision = revision;
    publishedOn = batch.publishedOn;
    revision = createHash('sha256').update(JSON.stringify([
      'generated-study-revision-v1', parentRevision, publishedOn, payload,
    ])).digest('hex');
    batches.push(batch);
  }
  return { revision, parentRevision, publishedOn, batches };
}

/** Journal link check only. A writer must also rebuild the full study against
 * its actual seed: a matching digest alone cannot validate corrected prices. */
export function studyRevisionToken(seedChecksum: string, batches: readonly GeneratedCorrectionBatch[]) {
  return verifyChain(seedChecksum, batches).revision;
}

type Series = GeneratedStudyInput['series'][number];

// A single journal authorizes all shape windows. Never publish a correction
// that silently drops the same instrument when a different window is selected.
function ensureAllWindows(series: Series) {
  const tail = series.bars.slice(-120).map(b => b.close);
  for (const window of [20, 40, 60, 120]) {
    const closes = tail.slice(-window);
    const high = Math.max(...closes);
    if ((high - Math.min(...closes)) / high < MIN_RELATIVE_CLOSE_RANGE || !minmax(resample(closes))) {
      throw new Error('INCOMPLETE_PROJECTION');
    }
  }
}

function validateSeed(seed: GeneratedStudyInput) {
  if (seed?.asOf !== TARGET || !Array.isArray(seed.memberships) || seed.memberships.length !== 1) {
    throw new Error('UNSUPPORTED_REVISION_TARGET');
  }
  const cohort = seed.memberships[0];
  if (cohort?.effectiveFrom !== TARGET || cohort.effectiveUntil !== '2026-08-08' || cohort.knownAt !== '2026-08-04') {
    throw new Error('UNSUPPORTED_MEMBERSHIP');
  }
  const index = buildGeneratedStudyIndex(seed);
  if (index.manifest.status !== 'complete' || seed.series.length !== index.manifest.coverage.requested) {
    throw new Error('INCOMPLETE_PROJECTION');
  }
  // Window-independent, identity-bound commitment to the exact original 320
  // dates and prices. Complete coverage above proves the declared roster is
  // exactly the set of unique identities below, including publication dates.
  const hash = createHash('sha256').update(JSON.stringify([
    'generated-study-seed-v1', seed.mode, seed.source, seed.universe, seed.interval, seed.asOf,
    cohort.effectiveFrom, cohort.effectiveUntil, cohort.knownAt, cohort.expected,
  ]));
  for (const item of [...seed.series].sort((a, b) => a.symbolId - b.symbolId)) {
    ensureAllWindows(item);
    hash.update(JSON.stringify([
      item.symbolId, item.ticker, item.knownAt, item.bars.map(bar => [bar.date, bar.close]),
    ]));
  }
  return { index, seedChecksum: hash.digest('hex') };
}

export function studySeedChecksum(seed: GeneratedStudyInput): string {
  return validateSeed(seed).seedChecksum;
}

function select(timeline: readonly GeneratedCorrectionBatch[], asKnownOn: string) {
  if (!day.safeParse(asKnownOn).success) throw new Error('INVALID_KNOWLEDGE_DATE');
  if (asKnownOn < TARGET) throw new Error('UNAVAILABLE_AT_KNOWLEDGE_DATE');
  if (!Array.isArray(timeline)) throw new Error('INVALID_TIMELINE');
  if (timeline.length > MAX_BATCHES) throw new Error('SNAPSHOT_LIMIT');
  const visible: GeneratedCorrectionBatch[] = [];
  let future = false;
  for (const batch of timeline) {
    // No prices, parent links, counts or other content of a later publication
    // can influence the earlier answer, including its proof.
    if (!day.safeParse(batch?.publishedOn).success) throw new Error('INVALID_PUBLICATION_DATE');
    if (batch.publishedOn > asKnownOn) { future = true; continue; }
    if (future) throw new Error('NON_MONOTONIC_PUBLICATION');
    visible.push(batch);
  }
  return visible;
}

function rebuild(seed: GeneratedStudyInput, visible: GeneratedCorrectionBatch[]) {
  const rows = seed.series.slice();
  const byId = new Map(rows.map((entry, index) => [entry.symbolId, index]));
  for (const batch of visible) {
    // Validate every prior close against the same pre-release version first.
    // Chain validation has already ruled out duplicates, extraneous fields,
    // non-positive prices and incomplete declarations.
    const edits = batch.changes.map(({ symbolId, ticker, date, previousClose, close }) => {
      const i = byId.get(symbolId);
      if (i === undefined || rows[i].ticker !== ticker) throw new Error('UNKNOWN_INSTRUMENT');
      const j = rows[i].bars.findIndex(bar => bar.date === date);
      if (j < 0) throw new Error('OUTSIDE_TARGET');
      if (rows[i].bars[j].close !== previousClose) throw new Error('STALE_CLOSE');
      return { i, j, date, close };
    });
    const touched = new Set<number>();
    for (const { i, j, date, close } of edits) {
      if (!touched.has(i)) {
        rows[i] = { ...rows[i], bars: rows[i].bars.slice() };
        touched.add(i);
      }
      rows[i].bars[j] = { date, close };
    }
    for (const i of touched) ensureAllWindows(rows[i]);
  }
  // Original knownAt still describes the seed only. This derived projection
  // is never released without its distinct publication chain and asKnownOn.
  const index = buildGeneratedStudyIndex({ ...seed, series: rows });
  if (index.manifest.status !== 'complete') throw new Error('INCOMPLETE_PROJECTION');
  return index;
}

/** One dated, immutable view. The query repeats only the market target and
 * shape/study settings. Changing the knowledge date requires a fresh build. */
export function buildGeneratedStudyRevision(
  seed: GeneratedStudyInput, timeline: readonly GeneratedCorrectionBatch[], asKnownOn: string,
) {
  const visible = select(timeline, asKnownOn);
  const { index, seedChecksum } = validateSeed(seed);
  const { revision, parentRevision, publishedOn, batches } = verifyChain(seedChecksum, visible);
  const projection = batches.length ? rebuild(seed, batches) : index;
  return seal(projection, Object.freeze({
    seedChecksum, revision, parentRevision, publishedOn, asKnownOn, sequence: batches.length,
  }));
}

export type StudyRevisionProof = Readonly<{
  seedChecksum: string; revision: string; parentRevision: string | null;
  publishedOn: string; asKnownOn: string; sequence: number;
}>;

// Capture only the selected index and its proof, never the source, journal,
// prior releases or unselected future prices.
function seal(index: ReturnType<typeof buildGeneratedStudyIndex>, revisionProof: StudyRevisionProof) {
  return Object.freeze({
    ...revisionProof,
    manifest: Object.freeze({ ...index.manifest, revisionProof }),
    search(query: unknown) {
      return Object.freeze({ ...index.search(query), revisionProof });
    },
  });
}

export type GeneratedStudyRevision = ReturnType<typeof buildGeneratedStudyRevision>;
export type GeneratedStudyRevisionResult = ReturnType<GeneratedStudyRevision['search']>;
