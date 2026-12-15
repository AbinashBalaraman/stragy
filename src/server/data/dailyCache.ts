import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { OHLCVBar } from '../../shared/strategy/types';
import type { ProviderObservation } from './marketSeries';

/**
 * Shared best-effort daily-candle cache for broker providers.
 *
 * Daily bars change once per session. Re-downloading all 50 NIFTY names on
 * every market snapshot is what turns a provider hiccup into a rate-limit
 * cascade. This cache stays valid across the overnight/weekend gap until the
 * next weekday 15:30 IST close boundary, when a newer completed bar exists.
 *
 * The cache is never authoritative: the caller still validates bars, and a
 * corrupt, oversized, wrong-symbol or stale entry is ignored.
 */
interface CachedDaily {
  version: 1;
  source: string;
  ticker: string;
  fetchedAt: string;
  bars: OHLCVBar[];
  evidence: ProviderObservation['evidence'];
  checksum: string;
}

const IST_OFFSET_MS = 19_800_000;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 2_000_000;
const MAX_FILES = 200;
const TABLE = 'stragy_daily_cache';
// In-process prefetch so one durable query loads a whole universe and later
// provider loads in the same process hit memory instead of repeating I/O.
const prefetched = new Map<string, ProviderObservation>();
const prefetchedKey = (source: string, id: number, ticker: string) => `${source}:${id}:${ticker}`;
function rememberPrefetched(key: string, value: ProviderObservation): void {
  prefetched.set(key, value);
  if (prefetched.size > 512) prefetched.delete(prefetched.keys().next().value!);
}

let pgPool: import('pg').Pool | null = null;
let pgReady: Promise<import('pg').Pool | null> | null = null;

async function postgresPool(): Promise<import('pg').Pool | null> {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) return null;
  if (pgPool) return pgPool;
  if (pgReady) return pgReady;
  pgReady = (async () => {
    try {
      const { Pool } = await import('pg');
      const needsSsl = !/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)/.test(connectionString);
      const pool = new Pool({ connectionString, max: 2, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000, ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}) });
      pgPool = pool;
      return pool;
    } catch {
      return null;
    }
  })();
  return pgReady;
}

let schemaReady: Promise<void> | null = null;
/**
 * Create the cache table once on the server process. Workers only read/write
 * existing rows, so they do not pay schema DDL round-trips on every job.
 */
export function ensureDailyCacheSchema(): Promise<void> {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    const pool = await postgresPool();
    if (!pool) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      source text NOT NULL,
      symbol_id integer NOT NULL,
      ticker text NOT NULL,
      data jsonb NOT NULL,
      payload text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (source, symbol_id)
    ); ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS payload text;`);
  })().catch(error => {
    schemaReady = null;
    throw error;
  });
  return schemaReady;
}

export async function closeDailyCache(): Promise<void> {
  const pool = pgPool;
  pgPool = null;
  pgReady = null;
  if (pool) await pool.end().catch(() => undefined);
}

function validCached(value: unknown, source: string, ticker: string, now: number): ProviderObservation | undefined {
  const cached = value as CachedDaily;
  if (cached?.version !== 1 || cached.source !== source || cached.ticker !== ticker) return undefined;
  if (!Array.isArray(cached.bars) || !cached.bars.length || !cached.evidence) return undefined;
  // Current rows hash canonical field order; pre-migration rows hashed the
  // JSONB key order. Accept either hash of these exact bars, never a mismatch.
  const rawHash = createHash('sha256').update(JSON.stringify(cached.bars)).digest('hex');
  if (cached.checksum !== checksum(cached.bars) && cached.checksum !== rawHash) return undefined;
  if (!cacheFresh(cached.fetchedAt, now)) return undefined;
  return { bars: cached.bars, evidence: cached.evidence, fetchedAt: cached.fetchedAt };
}

function cacheRoot(source: string): string {
  return path.join(process.cwd(), '.cache', 'daily', source);
}
/** Most recent weekday 15:30 IST close boundary at or before now. */
export function lastCloseBoundary(now = Date.now()): number {
  const shiftedNow = now + IST_OFFSET_MS;
  const current = new Date(shiftedNow);
  let candidate = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate(), 15, 30, 0, 0);
  while (candidate > shiftedNow || [0, 6].includes(new Date(candidate).getUTCDay())) {
    candidate -= 86_400_000;
  }
  return candidate - IST_OFFSET_MS;
}
export function cacheFresh(fetchedAt: string, now = Date.now()): boolean {
  const fetched = Date.parse(fetchedAt);
  if (!Number.isFinite(fetched) || fetched > now || now - fetched > MAX_AGE_MS) return false;
  // Daily bars change at the 15:30 IST close on weekdays. A snapshot fetched
  // after the most recent close remains valid through the next morning and
  // weekend; a pre-close snapshot is invalidated once that day closes.
  return fetched >= lastCloseBoundary(now);
}
/**
 * Hash the canonical bar field order, not object key insertion order. JSONB
 * round-trips reorder keys; canonicalization keeps valid cached rows usable
 * without weakening the integrity check or forcing a cold provider refetch.
 */
export function cacheChecksum(bars: OHLCVBar[]): string {
  return createHash('sha256').update(JSON.stringify(bars.map(bar => ({
    date: bar.date, timestamp: bar.timestamp, open: bar.open, high: bar.high,
    low: bar.low, close: bar.close, volume: bar.volume,
  })))).digest('hex');
}
const checksum = cacheChecksum;

export async function readDailyCache(
  source: string,
  id: number,
  ticker: string,
  now = Date.now(),
): Promise<ProviderObservation | undefined> {
  const key = prefetchedKey(source, id, ticker);
  const memory = prefetched.get(key);
  if (memory) {
    if (cacheFresh(memory.fetchedAt ?? '', now)) return memory;
    prefetched.delete(key);
  }
  try {
    const file = path.join(cacheRoot(source), `${id}.json`);
    const stat = await fs.stat(file);
    if (stat.isFile() && stat.size <= MAX_BYTES) {
      const value = JSON.parse(await fs.readFile(file, 'utf8'));
      const valid = validCached(value, source, ticker, now);
      if (valid) { rememberPrefetched(key, valid); return valid; }
    }
  } catch { /* fall through to durable Postgres cache */ }
  try {
    const pool = await postgresPool();
    if (!pool) return undefined;
    const result = await pool.query(
      `SELECT COALESCE(payload, data::text) AS raw FROM ${TABLE} WHERE source = $1 AND symbol_id = $2 AND ticker = $3`,
      [source, id, ticker],
    );
    const value = result.rows[0]?.raw;
    if (!value) return undefined;
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    const valid = validCached(parsed, source, ticker, now);
    if (!valid) return undefined;
    rememberPrefetched(key, valid);
    // Warm the local file cache after a durable hit for the rest of this instance.
    const directory = cacheRoot(source);
    await fs.mkdir(directory, { recursive: true }).catch(() => undefined);
    await fs.writeFile(path.join(directory, `${id}.json`), JSON.stringify(parsed), 'utf8').catch(() => undefined);
    return valid;
  } catch {
    return undefined;
  }
}

/**
 * One-shot batch warm-up for a universe: parallel local file reads, then a
 * single Postgres query for misses. This replaces 50 sequential durable reads
 * in a fresh worker process and warms the local files for later jobs.
 */
export async function prefetchDailyCaches(
  source: string,
  entries: readonly { id: number; ticker: string }[],
  now = Date.now(),
): Promise<void> {
  const unique = [...new Map(entries.map(entry => [entry.id, { id: entry.id, ticker: entry.ticker }])).values()];
  if (!unique.length) return;
  const misses: { id: number; ticker: string }[] = [];
  await Promise.all(unique.map(async entry => {
    const key = prefetchedKey(source, entry.id, entry.ticker);
    const memory = prefetched.get(key);
    if (memory && cacheFresh(memory.fetchedAt ?? '', now)) return;
    if (memory) prefetched.delete(key);
    try {
      const file = path.join(cacheRoot(source), `${entry.id}.json`);
      const stat = await fs.stat(file);
      if (stat.isFile() && stat.size <= MAX_BYTES) {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
        const valid = validCached(parsed, source, entry.ticker, now);
        if (valid) { rememberPrefetched(key, valid); return; }
      }
    } catch { /* fall through to durable cache */ }
    misses.push(entry);
  }));
  if (!misses.length) return;
  try {
    const pool = await postgresPool();
    if (!pool) return;
    const result = await pool.query(
      `SELECT symbol_id, ticker, COALESCE(payload, data::text) AS raw FROM ${TABLE} WHERE source = $1 AND symbol_id = ANY($2::int[])`,
      [source, misses.map(entry => entry.id)],
    );
    const rows = new Map<number, { ticker: string; raw: unknown }>();
    for (const row of result.rows) rows.set(Number(row.symbol_id), { ticker: String(row.ticker), raw: row.raw });
    const directory = cacheRoot(source);
    await fs.mkdir(directory, { recursive: true }).catch(() => undefined);
    await Promise.all(misses.map(async entry => {
      const row = rows.get(entry.id);
      if (!row || row.ticker !== entry.ticker) return;
      try {
        const parsed = typeof row.raw === 'string' ? JSON.parse(row.raw) : row.raw;
        const valid = validCached(parsed, source, entry.ticker, now);
        if (!valid) return;
        rememberPrefetched(prefetchedKey(source, entry.id, entry.ticker), valid);
        await fs.writeFile(path.join(directory, `${entry.id}.json`), JSON.stringify(parsed), 'utf8').catch(() => undefined);
      } catch { /* ignore corrupt or mismatched durable entry */ }
    }));
  } catch {
    // Prefetch is an optimization; individual reads still fail closed if unavailable.
  }
}

export async function writeDailyCache(
  source: string,
  id: number,
  ticker: string,
  observation: ProviderObservation,
): Promise<void> {
  const directory = cacheRoot(source);
  const temporary = path.join(directory, `${id}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.mkdir(directory, { recursive: true });
    const value: CachedDaily = {
      version: 1,
      source,
      ticker,
      fetchedAt: observation.fetchedAt ?? new Date().toISOString(),
      bars: observation.bars,
      evidence: observation.evidence,
      checksum: checksum(observation.bars),
    };
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text) > MAX_BYTES) return;
    rememberPrefetched(prefetchedKey(source, id, ticker), { bars: value.bars, evidence: value.evidence, fetchedAt: value.fetchedAt });
    await fs.writeFile(temporary, text, { flag: 'wx' });
    await fs.rename(temporary, path.join(directory, `${id}.json`));
    // Mirror to Postgres so a Render restart/deploy does not force a cold
    // 50-symbol Angel refetch. Best-effort: the file cache still works alone.
    await postgresPool().then(pool => pool?.query(
      `INSERT INTO ${TABLE} (source, symbol_id, ticker, data, payload, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, now())
       ON CONFLICT (source, symbol_id) DO UPDATE SET ticker = EXCLUDED.ticker, data = EXCLUDED.data, payload = EXCLUDED.payload, updated_at = now()`,
      [source, id, ticker, text, text],
    )).catch(() => undefined);
    const names = (await fs.readdir(directory)).filter(name => /^\d+\.json$/.test(name));
    if (names.length > MAX_FILES) {
      const entries = await Promise.all(names.map(async name => ({
        name,
        time: (await fs.stat(path.join(directory, name)).catch(() => undefined))?.mtimeMs ?? 0,
      })));
      entries.sort((a, b) => a.time - b.time);
      await Promise.all(entries.slice(0, entries.length - MAX_FILES).map(entry => fs.unlink(path.join(directory, entry.name)).catch(() => undefined)));
    }
  } catch {
    // Cache is best-effort; never replace a valid observation with a synthesized one.
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
}

export function cachedEvidence(
  observation: ProviderObservation,
  note: string,
): ProviderObservation {
  return {
    ...observation,
    evidence: {
      ...observation.evidence,
      warnings: [...observation.evidence.warnings, note],
    },
  };
}
