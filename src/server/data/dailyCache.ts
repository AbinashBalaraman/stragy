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
    if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
    const value = JSON.parse(await fs.readFile(file, 'utf8')) as CachedDaily;
    if (value?.version !== 1 || value.source !== source || value.ticker !== ticker) return undefined;
    if (!Array.isArray(value.bars) || !value.bars.length || !value.evidence) return undefined;
    if (value.checksum !== checksum(value.bars) || !cacheFresh(value.fetchedAt, now)) return undefined;
    return { bars: value.bars, evidence: value.evidence, fetchedAt: value.fetchedAt };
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
