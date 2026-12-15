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
 * cascade. This cache keeps verified bars for 18 hours, and invalidates a
 * morning download once the same day's close is available.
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

const MAX_AGE_MS = 18 * 60 * 60 * 1000;
const MAX_BYTES = 2_000_000;
const MAX_FILES = 200;
const TABLE = 'stragy_daily_cache';

let pgPool: import('pg').Pool | null = null;
let pgReady: Promise<import('pg').Pool | null> | null = null;

async function postgresPool(): Promise<import('pg').Pool | null> {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) return null;
  if (pgReady) return pgReady;
  pgReady = (async () => {
    try {
      const { Pool } = await import('pg');
      const needsSsl = !/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)/.test(connectionString);
      const pool = new Pool({ connectionString, max: 2, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000, ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}) });
      const client = await pool.connect();
      try {
        await client.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
          source text NOT NULL,
          symbol_id integer NOT NULL,
          ticker text NOT NULL,
          data jsonb NOT NULL,
          payload text,
          updated_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (source, symbol_id)
        )`);
        await client.query(`ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS payload text`);
      } finally { client.release(); }
      pgPool = pool;
      return pool;
    } catch {
      return null;
    }
  })();
  return pgReady;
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
  if (cached.checksum !== checksum(cached.bars) || !cacheFresh(cached.fetchedAt, now)) return undefined;
  return { bars: cached.bars, evidence: cached.evidence, fetchedAt: cached.fetchedAt };
}

function cacheRoot(source: string): string {
  return path.join(process.cwd(), '.cache', 'daily', source);
}
function ist(ms: number): Date {
  return new Date(ms + 19_800_000);
}
function afterClose(ms: number): boolean {
  const date = ist(ms);
  return date.getUTCHours() * 60 + date.getUTCMinutes() >= 15 * 60 + 30;
}
export function cacheFresh(fetchedAt: string, now = Date.now()): boolean {
  const fetched = Date.parse(fetchedAt);
  if (!Number.isFinite(fetched) || fetched > now || now - fetched > MAX_AGE_MS) return false;
  // Do not serve a pre-close snapshot after the close; the completed bar is new.
  if (afterClose(now) && !afterClose(fetched)) return false;
  return true;
}
function checksum(bars: OHLCVBar[]): string {
  return createHash('sha256').update(JSON.stringify(bars)).digest('hex');
}

export async function readDailyCache(
  source: string,
  id: number,
  ticker: string,
  now = Date.now(),
): Promise<ProviderObservation | undefined> {
  try {
    const file = path.join(cacheRoot(source), `${id}.json`);
    const stat = await fs.stat(file);
    if (stat.isFile() && stat.size <= MAX_BYTES) {
      const value = JSON.parse(await fs.readFile(file, 'utf8'));
      const valid = validCached(value, source, ticker, now);
      if (valid) return valid;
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
    // Warm the local file cache after a durable hit for the rest of this instance.
    const directory = cacheRoot(source);
    await fs.mkdir(directory, { recursive: true }).catch(() => undefined);
    await fs.writeFile(path.join(directory, `${id}.json`), JSON.stringify(parsed), 'utf8').catch(() => undefined);
    return valid;
  } catch {
    return undefined;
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
    await fs.writeFile(temporary, text, { flag: 'wx' });
    await fs.rename(temporary, path.join(directory, `${id}.json`));
    // Mirror to Postgres so a Render restart/deploy does not force a cold
    // 50-symbol Angel refetch. Best-effort: the file cache still works alone.
    await postgresPool().then(pool => pool?.query(
      `INSERT INTO ${TABLE} (source, symbol_id, ticker, data, payload, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $4, now())
       ON CONFLICT (source, symbol_id) DO UPDATE SET ticker = EXCLUDED.ticker, data = EXCLUDED.data, payload = EXCLUDED.payload, updated_at = now()`,
      [source, id, ticker, text],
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
