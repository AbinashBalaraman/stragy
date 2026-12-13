/** In-process, generated-only close corrections for a single fixed daily
 * target. No provider, filesystem, activation switch, or cross-worker lock. */
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {buildGeneratedOfflineIndex, type GeneratedIndexInput} from './generatedOfflineIndex';

const maxSnapshots = 32;
const maxChanges = 4096;
const day = z.iso.date().refine(d => d >= '1900-01-01');
const correction = z.strictObject({
  expectedRevision: z.string().regex(/^[0-9a-f]{64}$/),
  publishedOn: day,
  expectedChanges: z.number().int().min(1).max(maxChanges),
  changes: z.array(z.strictObject({
    symbolId: z.number().int().positive(),
    ticker: z.string().regex(/^[A-Z0-9][A-Z0-9&.-]{0,31}$/),
    date: day,
    previousClose: z.number().finite().positive(),
    close: z.number().finite().positive(),
  })).min(1).max(maxChanges),
});
export type GeneratedCorrectionBatch = z.input<typeof correction>;

function makeSnapshot(source: GeneratedIndexInput, publishedOn: string, parentRevision: string|null) {
  const index = buildGeneratedOfflineIndex(source);
  if (index.manifest.status !== 'complete' || source.series.length !== index.manifest.coverage.requested) {
    throw new Error('INCOMPLETE_PROJECTION');
  }
  if (!day.safeParse(publishedOn).success || publishedOn < index.manifest.asOf) {
    throw new Error('INVALID_PUBLICATION_DATE');
  }
  // Content can be corrected back to an old value. The chain still has a
  // distinct revision, so a writer holding that old token cannot publish.
  const revision = createHash('sha256')
    .update(JSON.stringify(['demo-correction-v1', parentRevision, publishedOn, index.manifest.checksum]))
    .digest('hex');
  const release = {revision, parentRevision, publishedOn};
  return Object.freeze({
    ...release,
    manifest: Object.freeze({...index.manifest, ...release}),
    search(query: unknown) {
      return Object.freeze({...index.search(query), ...release});
    },
  });
}
export type GeneratedCorrectionSnapshot = ReturnType<typeof makeSnapshot>;

function stage(base: GeneratedIndexInput, batch: GeneratedCorrectionBatch): GeneratedIndexInput {
  if (batch.expectedChanges !== batch.changes.length) throw new Error('PARTIAL_CORRECTION');
  const byId = new Map(base.series.map((row, i) => [row.symbolId, i]));
  const seen = new Set<string>();
  const series = base.series.slice();
  for (const {symbolId, ticker, date, previousClose, close} of batch.changes) {
    const key = symbolId + ':' + date;
    if (seen.has(key)) throw new Error('DUPLICATE_CORRECTION');
    seen.add(key);
    const i = byId.get(symbolId);
    if (i === undefined || series[i].ticker !== ticker) throw new Error('UNKNOWN_INSTRUMENT');
    const j = series[i].bars.findIndex(bar => bar.date === date);
    if (j < 0) throw new Error('OUTSIDE_TARGET');
    if (series[i].bars[j].close !== previousClose) throw new Error('STALE_CLOSE');
    if (previousClose === close) throw new Error('UNCHANGED_CLOSE');
    // Copy on first write. Never mutate caller rows, even when two input
    // instruments originally shared the same bar or array object.
    if (series[i] === base.series[i]) series[i] = {...series[i], bars:series[i].bars.slice()};
    series[i].bars[j] = {date, close};
  }
  return {...base, series};
}

/** publishedOn is the date of the seed release, not its market cutoff.
 * read() selects the last release knowable by the requested day's end.
 * One release per date; membership stays fixed as known at the target. */
export function createGeneratedCorrectionStore(seed: GeneratedIndexInput, publishedOn: string) {
  const source = structuredClone(seed);
  let state = {source, snapshots: [makeSnapshot(source, publishedOn, null)]};
  return Object.freeze({
    head(): GeneratedCorrectionSnapshot {
      return state.snapshots.at(-1)!;
    },
    read(knownOn: string): GeneratedCorrectionSnapshot {
      if (!day.safeParse(knownOn).success) throw new Error('INVALID_KNOWLEDGE_DATE');
      for (let i = state.snapshots.length - 1; i >= 0; i--) {
        if (state.snapshots[i].publishedOn <= knownOn) return state.snapshots[i];
      }
      throw new Error('UNAVAILABLE_AT_KNOWLEDGE_DATE');
    },
    publish(raw: unknown): GeneratedCorrectionSnapshot {
      const observed = state;
      const head = observed.snapshots.at(-1)!;
      const parsed = correction.safeParse(raw);
      if (!parsed.success) throw new Error('INVALID_CORRECTION');
      const batch = parsed.data;
      if (batch.expectedRevision !== head.revision) throw new Error('STALE_REVISION');
      if (batch.publishedOn <= head.publishedOn) throw new Error('NON_MONOTONIC_PUBLICATION');
      if (observed.snapshots.length >= maxSnapshots) throw new Error('SNAPSHOT_LIMIT');
      const next = stage(observed.source, batch);
      const snapshot = makeSnapshot(next, batch.publishedOn, head.revision);
      const candidate = {source: next, snapshots: [...observed.snapshots, snapshot]};
      // One synchronous compare-and-swap boundary. Even a re-entrant writer
      // during input validation must not be overwritten by this publication.
      if (state !== observed) throw new Error('STALE_REVISION');
      state = candidate;
      return snapshot;
    },
  });
}
