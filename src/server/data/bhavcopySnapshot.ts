import { gzip, gunzip } from 'node:zlib';
import type { SymbolMeta } from '../../shared/strategy/types';
import { MarketDataError, snapshotSeries, validateDate, type MarketSeries, type ProviderEvidence } from './marketSeries';
import { loadBhavcopyWindow, type BhavcopyWindow } from './bhavcopy';
import { lastCloseBoundary } from './dailyCache';

/**
 * Compact NSE bhavcopy history snapshot stored in Postgres.
 *
 * One compressed row carries the configured NSE catalog's approximate
 * split/bonus-adjusted bhavcopy history. Full-market scans read this once in
 * memory instead of issuing one rate-limited Angel request per symbol.
 * Recent published sessions are appended from NSE archives and persisted back
 * best-effort so the snapshot stays current across deployments.
 */
export type BhavcopyCompactBar = [date: string, open: number, high: number, low: number, close: number, volume: number];

export interface BhavcopySnapshot {
  version: 1;
  generatedAt: string;
  dates: string[];
  lastDate: string;
  sessions: number;
  /** Configured catalog ticker -> official NSE bhavcopy ticker when they differ. */
  aliases: Record<string, string>;
  /** Official NSE bhavcopy ticker -> compact adjusted daily bars. */
  symbols: Record<string, BhavcopyCompactBar[]>;
}

const TABLE = 'stragy_bhavcopy_snapshot';
const IST_OFFSET_MS = 19_800_000;
const CONTINUITY_TOLERANCE = 0.01;
const MAX_OVERLAY_SESSIONS = 60;
const MAX_STALE_GAP_DAYS = 7;

function gzipBuffer(input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => gzip(input, { level: 6 }, (error, result) => error ? reject(error) : resolve(result)));
}
function gunzipBuffer(input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => gunzip(input, (error, result) => error ? reject(error) : resolve(result)));
}

let pgPool: import('pg').Pool | null = null;
let pgReady: Promise<import('pg').Pool | null> | null = null;
let schemaReady: Promise<void> | null = null;
let cachedSnapshot: BhavcopySnapshot | undefined;
let snapshotPending: Promise<BhavcopySnapshot | undefined> | undefined;

async function postgresPool(): Promise<import('pg').Pool | null> {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) return null;
  if (pgPool) return pgPool;
  if (pgReady) return pgReady;
  pgReady = (async () => {
    try {
      const { Pool } = await import('pg');
      const needsSsl = !/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)/.test(connectionString);
      const pool = new Pool({ connectionString, max: 1, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000, ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}) });
      pgPool = pool;
      return pool;
    } catch { return null; }
  })();
  return pgReady;
}

export async function ensureBhavcopySchema(): Promise<void> {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    const pool = await postgresPool();
    if (!pool) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      id text PRIMARY KEY,
      updated_at timestamptz NOT NULL DEFAULT now(),
      last_date text NOT NULL,
      sessions integer NOT NULL,
      symbols integer NOT NULL,
      payload bytea NOT NULL
    )`);
  })().catch(error => { schemaReady = null; throw error; });
  return schemaReady;
}

export async function closeBhavcopyStore(): Promise<void> {
  const pool = pgPool;
  pgPool = null;
  pgReady = null;
  schemaReady = null;
  cachedSnapshot = undefined;
  snapshotPending = undefined;
  if (pool) await pool.end().catch(() => undefined);
}

/** Test seam: drop in-process snapshot state. */
export function resetBhavcopySnapshotCacheForTests(): void {
  cachedSnapshot = undefined;
  snapshotPending = undefined;
}

function validSnapshot(value: unknown): value is BhavcopySnapshot {
  const candidate = value as BhavcopySnapshot;
  if (!candidate || candidate.version !== 1 || !Array.isArray(candidate.dates) || !candidate.dates.length) return false;
  if (typeof candidate.lastDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(candidate.lastDate)) return false;
  if (!candidate.symbols || typeof candidate.symbols !== 'object' || Array.isArray(candidate.symbols)) return false;
  if (!candidate.aliases || typeof candidate.aliases !== 'object' || Array.isArray(candidate.aliases)) return false;
  if (Object.keys(candidate.symbols).length === 0) return false;
  return true;
}

export async function loadBhavcopySnapshot(): Promise<BhavcopySnapshot | undefined> {
  if (cachedSnapshot) return cachedSnapshot;
  if (!snapshotPending) {
    snapshotPending = (async () => {
      try {
        await ensureBhavcopySchema();
        const pool = await postgresPool();
        if (!pool) return undefined;
        const result = await pool.query(`SELECT payload FROM ${TABLE} WHERE id = 'nse'`);
        const payload = result.rows[0]?.payload;
        if (!payload) return undefined;
        const compressed = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
        const parsed = JSON.parse((await gunzipBuffer(compressed)).toString('utf8')) as unknown;
        if (!validSnapshot(parsed)) return undefined;
        cachedSnapshot = parsed;
        return parsed;
      } catch {
        return undefined;
      }
    })();
  }
  try { return await snapshotPending; } finally { snapshotPending = undefined; }
}

export async function saveBhavcopySnapshot(snapshot: BhavcopySnapshot): Promise<void> {
  const pool = await postgresPool();
  if (!pool) return;
  await ensureBhavcopySchema();
  const payload = await gzipBuffer(Buffer.from(JSON.stringify(snapshot), 'utf8'));
  await pool.query(
    `INSERT INTO ${TABLE} (id, updated_at, last_date, sessions, symbols, payload)
     VALUES ('nse', now(), $1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET updated_at = now(), last_date = EXCLUDED.last_date,
       sessions = EXCLUDED.sessions, symbols = EXCLUDED.symbols, payload = EXCLUDED.payload`,
    [snapshot.lastDate, snapshot.sessions, Object.keys(snapshot.symbols).length, payload],
  );
  cachedSnapshot = snapshot;
}

export function latestCompletedSessionDate(now = Date.now()): string {
  return new Date(lastCloseBoundary(now) + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function weekdaysBetween(afterDate: string, throughDate: string): number {
  let cursor = Date.parse(afterDate + 'T00:00:00Z') + 86_400_000;
  const end = Date.parse(throughDate + 'T00:00:00Z');
  let count = 0;
  while (cursor <= end) {
    const day = new Date(cursor).getUTCDay();
    if (day !== 0 && day !== 6) count++;
    cursor += 86_400_000;
  }
  return count;
}

export interface NseBhavcopyContext {
  snapshot: BhavcopySnapshot;
  requestedAsOf: string;
  effectiveAsOf: string;
  overlayDates: string[];
  /** bhavcopy ticker -> number of newly appended sessions */
  overlays: Map<string, number>;
  overlayErrors: Map<string, string>;
  warnings: string[];
}

export interface NseBhavcopyContextOptions {
  loadWindow?: typeof loadBhavcopyWindow;
  now?: () => number;
  persist?: boolean;
  /** Test seam; production loads the durable Postgres snapshot. */
  snapshot?: BhavcopySnapshot;
}

export async function loadNseBhavcopyContext(asOf?: string, options: NseBhavcopyContextOptions = {}): Promise<NseBhavcopyContext> {
  const now = options.now?.() ?? Date.now();
  const latest = latestCompletedSessionDate(now);
  const requestedAsOf = asOf ? validateDate(asOf) : latest;
  const target = requestedAsOf > latest ? latest : requestedAsOf;
  const snapshot = options.snapshot ?? await loadBhavcopySnapshot();
  if (!snapshot) {
    throw new MarketDataError('BHAVCOPY_UNAVAILABLE', 'NSE bhavcopy history snapshot is not available. No broad-market scan was run; NIFTY_50 daily history is available separately.');
  }
  const warnings: string[] = [];
  if (requestedAsOf > latest) warnings.push('Requested asOf ' + requestedAsOf + ' is after the latest completed session ' + latest + '; using ' + latest + '.');
  const overlayDates: string[] = [];
  const overlays = new Map<string, number>();
  const overlayErrors = new Map<string, string>();
  let effectiveAsOf = target;
  if (target > snapshot.lastDate) {
    const needed = weekdaysBetween(snapshot.lastDate, target);
    const sessions = Math.min(MAX_OVERLAY_SESSIONS, Math.max(12, needed + 2));
    let window: BhavcopyWindow | undefined;
    let overlayError: string | undefined;
    try {
      window = await (options.loadWindow ?? loadBhavcopyWindow)(target, sessions, { tickers: new Set(Object.keys(snapshot.symbols)) });
    } catch (error) {
      overlayError = error instanceof Error ? error.message : String(error);
    }
    const newDates = (window?.dates ?? []).filter(date => date > snapshot.lastDate && date <= target);
    if (overlayError) {
      warnings.push('NSE bhavcopy overlay unavailable (' + overlayError.slice(0, 160) + '); broad scan used the stored snapshot through ' + snapshot.lastDate + '.');
      effectiveAsOf = snapshot.lastDate;
    } else if (!newDates.length) {
      warnings.push('No newer published NSE bhavcopy session than ' + snapshot.lastDate + ' was available for ' + target + '; broad scan used the stored snapshot.');
      effectiveAsOf = snapshot.lastDate;
    } else {
      effectiveAsOf = newDates[newDates.length - 1];
      let appendedTickers = 0;
      for (const [ticker, rows] of Object.entries(snapshot.symbols)) {
        if (!rows.length) continue;
        const lastRow = rows[rows.length - 1];
        const lastDate = lastRow[0];
        const lastClose = lastRow[4];
        const rawTail = (window?.byTicker.get(ticker) ?? [])
          .filter(bar => bar.date > lastDate && bar.date <= effectiveAsOf)
          .sort((a, b) => a.date.localeCompare(b.date));
        if (!rawTail.length) continue;
        const first = rawTail[0];
        const drift = lastClose > 0 && first.prevClose > 0 ? Math.abs(first.prevClose / lastClose - 1) : 0;
        const priceRatio = first.prevClose > 0 ? first.close / first.prevClose : 1;
        const volumeRatio = lastRow[5] > 0 ? first.volume / lastRow[5] : 1;
        const splitLike = priceRatio < 0.9 && volumeRatio > 1.2 && Math.abs(priceRatio * volumeRatio - 1) < 0.4;
        if (drift > CONTINUITY_TOLERANCE || splitLike) {
          overlayErrors.set(ticker, 'Cached series close ' + lastClose + ' disagrees with NSE previous close ' + first.prevClose + ' (' + (splitLike ? 'split/bonus-like move' : 'basis drift ' + (drift * 100).toFixed(1) + '%') + '); the series needs a provider refresh.');
          continue;
        }
        for (const bar of rawTail) rows.push([bar.date, bar.open, bar.high, bar.low, bar.close, bar.volume]);
        overlays.set(ticker, rawTail.length);
        appendedTickers++;
      }
      overlayDates.push(...newDates);
      snapshot.dates = [...new Set([...snapshot.dates, ...newDates])].sort();
      snapshot.lastDate = effectiveAsOf;
      snapshot.sessions = snapshot.dates.length;
      snapshot.generatedAt = new Date(now).toISOString();
      if (options.persist !== false) void saveBhavcopySnapshot(snapshot).catch(() => undefined);
      warnings.push(
        'Appended official NSE bhavcopy sessions ' + newDates[0] + '..' + newDates[newDates.length - 1]
        + ' to ' + appendedTickers + ' stored series for this screen. Bhavcopy rows are unadjusted exchange closes; continuity was checked against the previous close.',
      );
    }
  }
  if (effectiveAsOf < requestedAsOf && !warnings.some(w => w.includes('snapshot'))) {
    warnings.push('Requested asOf ' + requestedAsOf + '; latest available NSE bhavcopy session is ' + effectiveAsOf + '.');
  }
  return { snapshot, requestedAsOf, effectiveAsOf, overlayDates, overlays, overlayErrors, warnings };
}

function compactToBars(rows: readonly BhavcopyCompactBar[], cutoff: string): MarketSeries['bars'] {
  const bars: MarketSeries['bars'] = [];
  let previous = '';
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 6) continue;
    const [date, open, high, low, close, volume] = row;
    if (date > cutoff) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= previous) continue;
    if (![open, high, low, close, volume].every(Number.isFinite)) continue;
    if (Math.min(open, high, low, close) <= 0 || volume < 0) continue;
    if (high < Math.max(open, close) || low > Math.min(open, close) || low > high) continue;
    const timestamp = Date.parse(date + 'T10:00:00+05:30');
    if (!Number.isFinite(timestamp)) continue;
    bars.push({ date, timestamp, open, high, low, close, volume });
    previous = date;
  }
  return bars;
}

/** Build a verified, labelled daily series for a configured catalog symbol. */
export function bhavcopySeriesForSymbol(context: NseBhavcopyContext, symbol: SymbolMeta): MarketSeries {
  const snapshot = context.snapshot;
  let bhavcopyTicker: string | undefined;
  if (Object.hasOwn(snapshot.symbols, symbol.ticker)) bhavcopyTicker = symbol.ticker;
  else {
    const alias = snapshot.aliases[symbol.ticker];
    if (alias && Object.hasOwn(snapshot.symbols, alias)) bhavcopyTicker = alias;
  }
  if (!bhavcopyTicker) {
    throw new MarketDataError('OUT_OF_COVERAGE', 'No NSE bhavcopy history maps to catalog ticker ' + symbol.ticker + '.');
  }
  const continuity = context.overlayErrors.get(bhavcopyTicker);
  if (continuity) throw new MarketDataError('OUT_OF_COVERAGE', continuity);
  const rows = snapshot.symbols[bhavcopyTicker];
  const bars = compactToBars(rows, context.effectiveAsOf);
  if (!bars.length) throw new MarketDataError('OUT_OF_COVERAGE', 'No NSE bhavcopy bars for ' + symbol.ticker + ' at ' + context.effectiveAsOf + '.');
  const last = bars[bars.length - 1];
  if (context.effectiveAsOf && (Date.parse(context.effectiveAsOf) - Date.parse(last.date)) / 86_400_000 > MAX_STALE_GAP_DAYS) {
    throw new MarketDataError('OUT_OF_COVERAGE', 'Last NSE bhavcopy bar ' + last.date + ' is more than ' + MAX_STALE_GAP_DAYS + ' days before ' + context.effectiveAsOf + '; excluded from this current screen.');
  }
  const overlaid = (context.overlays.get(bhavcopyTicker) ?? 0) > 0;
  const aliasNote = bhavcopyTicker !== symbol.ticker ? 'Catalog ticker ' + symbol.ticker + ' mapped to NSE bhavcopy ticker ' + bhavcopyTicker + '.' : null;
  const evidence: ProviderEvidence = {
    source: overlaid ? 'NSE_BHAVCOPY_OVERLAY' : 'NSE_BHAVCOPY',
    providerSymbol: 'NSE:' + bhavcopyTicker,
    exchangeTimezone: 'Asia/Kolkata',
    providerMarketTime: new Date(last.timestamp).toISOString(),
    adjustment: 'NSE bhavcopy EOD history, approximately back-adjusted for splits/bonuses from observed price/volume signatures; not exchange-certified, not dividend-adjusted' + (overlaid ? ' with an unadjusted NSE bhavcopy tail' : ''),
    freshness: overlaid ? 'bhavcopy-overlay' : 'bhavcopy-snapshot',
    calendarVersion: 'nse-bhavcopy-eod',
    warnings: [
      "Owner's research use of official NSE bhavcopy archives; NSE terms apply to any public display and redistribution is not licensed",
      'NSE bhavcopy history is approximately split/bonus-adjusted from observed price/volume signatures; not exchange-certified and dividends are not adjusted',
      ...(overlaid ? ['Recent sessions appended from official NSE bhavcopy (' + context.effectiveAsOf + '); provisional screening data, not provider-adjusted'] : []),
      ...(aliasNote ? [aliasNote] : []),
      ...(context.overlays.size ? ['Bhavcopy overlay continuity was checked against each series previous close; symbols with a basis mismatch were excluded.'] : []),
    ],
  };
  return snapshotSeries(symbol.id, bars, { mode: 'real', asOf: context.effectiveAsOf }, 'real', new Date().toISOString(), evidence);
}
