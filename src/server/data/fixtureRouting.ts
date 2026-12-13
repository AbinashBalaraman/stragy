import { ALL_SYMBOLS, UNIVERSE_OPTIONS, filterSymbolsByUniverse, type MarketUniverseType } from '../../shared/data/symbols';
import { MarketDataError } from './marketSeries';

/** Fixed synthetic fixture time; it is not a market-data retrieval receipt. */
export const FIXTURE_MEMBERSHIP_FETCHED_AT = '2026-09-30T11:15:00.000Z';
export const FIXTURE_ROUTING_CLOCK = '2026-09-30T12:00:00.000Z';
export const FIXTURE_FRESH_MS = 24 * 60 * 60 * 1000;
const DEMO_CONSTITUENTS = ['RELIANCE', 'TCS', 'INFY', 'HDFCBANK'] as const;
const MAX_FIXTURE_BATCH = 200;

function day(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00.000Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function timestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && new Date(at).toISOString() === value;
}

function checkClock(asOf: string, now: Date): number {
  if (!day(asOf)) throw new MarketDataError('FIXTURE_INVALID_DATE', 'Use one valid ISO calendar date for the requested cutoff.');
  const utc = now.getTime();
  if (!Number.isFinite(utc)) throw new MarketDataError('FIXTURE_INVALID_CLOCK', 'The fixture clock is not valid.');
  return utc;
}

export interface FixtureMembership {
  mode: 'fixture';
  universe: MarketUniverseType;
  source: 'FIXTURE_NIFTY50_MEMBERSHIP' | 'BUNDLED_INSTRUMENT_CATALOG';
  requestedAsOf: string;
  effectiveAsOf: null;
  fetchedAt: string | null;
  ageHours: number | null;
  freshness: 'fresh' | 'stale' | 'unknown';
  coverage: 'partial' | 'unknown';
  requested: number | null;
  mapped: number;
  unmapped: number | null;
  memberIds: number[];
  warnings: string[];
}

/** Membership evidence is never inferred from the requested bar cutoff or a bundled catalog. */
export function describeFixtureMembership(universe: MarketUniverseType, asOf: string, now = new Date()): FixtureMembership {
  const utc = checkClock(asOf, now);
  if (!UNIVERSE_OPTIONS.some(x => x.id === universe)) throw new MarketDataError('FIXTURE_INVALID_UNIVERSE', 'Unknown fixture universe.');
  if (universe !== 'NIFTY_50') {
    const ids = filterSymbolsByUniverse(universe).map(x => x.id);
    return {
      mode:'fixture', universe, source:'BUNDLED_INSTRUMENT_CATALOG',
      requestedAsOf:asOf, effectiveAsOf:null, fetchedAt:null, ageHours:null,
      freshness:'unknown', coverage:'unknown', requested:null, mapped:ids.length,
      unmapped:null, memberIds:ids.slice(0, MAX_FIXTURE_BATCH),
      warnings:[
        'Bundled instruments are not verified exchange or index membership.',
        'Neither a current nor a point-in-time constituent list is available for this fixture universe.',
        ...(ids.length > MAX_FIXTURE_BATCH ? ['Member IDs are a bounded catalog sample, not the full result of a scan.'] : []),
      ],
    };
  }
  const ids = DEMO_CONSTITUENTS.flatMap(ticker => {
    const rows = ALL_SYMBOLS.filter(x => x.exchange === 'NSE' && x.ticker === ticker);
    return rows.length === 1 ? [rows[0].id] : [];
  });
  const age = utc - Date.parse(FIXTURE_MEMBERSHIP_FETCHED_AT);
  const freshness = age < 0 ? 'unknown' : age >= FIXTURE_FRESH_MS ? 'stale' : 'fresh';
  return {
    mode:'fixture', universe, source:'FIXTURE_NIFTY50_MEMBERSHIP', requestedAsOf:asOf,
    effectiveAsOf:null, fetchedAt:FIXTURE_MEMBERSHIP_FETCHED_AT,
    ageHours:age < 0 ? null : age / 3_600_000, freshness, coverage:'partial',
    requested:50, mapped:ids.length, unmapped:50-ids.length, memberIds:ids,
    warnings:[
      'Only a synthetic membership sample is available; it is not an official constituent list.',
      'A retrieval timestamp is not an effective membership date. Historical research can have survivorship bias.',
      ...(freshness === 'stale' ? ['The fixture membership retrieval is at least 24 hours old.'] : []),
      ...(freshness === 'unknown' ? ['The fixture retrieval lies after the supplied clock; freshness is unknown.'] : []),
    ],
  };
}

export type FixtureProvider = 'FIXTURE_PRIMARY' | 'FIXTURE_FALLBACK';
export type FixtureBasis = 'fixture-raw' | 'fixture-split-adjusted';
type Path = 'cache' | 'primary' | 'fallback';
type AttemptOutcome = 'selected' | 'unavailable' | 'invalid_batch' | 'basis_mismatch';

export interface FixtureRow {
  symbolId: number;
  observedAsOf: string;
  fetchedAt: string;
  source: FixtureProvider;
  adjustment: FixtureBasis;
}

export interface FixtureBatch {
  source: FixtureProvider;
  adjustment: FixtureBasis;
  rows: readonly FixtureRow[];
}

/** Local injected fixtures only. Do not pass market transport functions here. */
export type FixtureLoader = () => FixtureBatch | null | Promise<FixtureBatch | null>;
export interface FixtureRoutingOptions {
  mode: 'cache-only' | 'primary-fallback';
  symbolIds: readonly number[];
  asOf: string;
  now?: Date;
  expectedAdjustment?: FixtureBasis;
  cache?: FixtureBatch;
  primary?: FixtureLoader;
  fallback?: FixtureLoader;
}

export interface FixtureRoutingEvidence {
  dataMode: 'fixture';
  routeMode: FixtureRoutingOptions['mode'];
  status: 'available' | 'partial' | 'unavailable';
  path: Path | null;
  source: FixtureProvider | null;
  adjustment: FixtureBasis | null;
  requestedAsOf: string;
  observedRange: { earliest: string; latest: string } | null;
  fetchedAt: string | null;
  freshness: 'fresh' | 'stale' | 'unknown';
  coverage: { requested: number; evaluated: number; missing: number; missingSymbolIds: number[] };
  attempts: { path: Path; outcome: AttemptOutcome }[];
  warnings: string[];
}

type Checked =
  | { outcome: 'selected'; batch: FixtureBatch; earliest: string; latest: string; fetchedAt: string; stale: boolean }
  | { outcome: Exclude<AttemptOutcome, 'selected'> };

function inspectBatch(
  value: FixtureBatch | null | undefined, options: FixtureRoutingOptions, utc: number,
  expectedSource?: FixtureProvider,
): Checked {
  if (!value) return {outcome:'unavailable'};
  const {source, adjustment, rows} = value;
  if ((source !== 'FIXTURE_PRIMARY' && source !== 'FIXTURE_FALLBACK')
    || (expectedSource && expectedSource !== source)
    || (adjustment !== 'fixture-raw' && adjustment !== 'fixture-split-adjusted')
    || !Array.isArray(rows) || rows.length > options.symbolIds.length) return {outcome:'invalid_batch'};
  if (!rows.length) return {outcome:'unavailable'};
  const requested = new Set(options.symbolIds);
  const seen = new Set<number>();
  let earliest = options.asOf, latest = '', fetchedAt = '';
  let stale = false;
  for (const row of rows) {
    if (!row || !requested.has(row.symbolId) || seen.has(row.symbolId) || row.source !== source || row.adjustment !== adjustment
      || !day(row.observedAsOf) || row.observedAsOf > options.asOf || !timestamp(row.fetchedAt)
      || row.fetchedAt.slice(0, 10) < row.observedAsOf || Date.parse(row.fetchedAt) > utc) return {outcome:'invalid_batch'};
    seen.add(row.symbolId);
    earliest = row.observedAsOf < earliest ? row.observedAsOf : earliest;
    latest = row.observedAsOf > latest ? row.observedAsOf : latest;
    fetchedAt = row.fetchedAt > fetchedAt ? row.fetchedAt : fetchedAt;
    stale ||= utc - Date.parse(row.fetchedAt) >= FIXTURE_FRESH_MS;
  }
  if (options.expectedAdjustment && options.expectedAdjustment !== adjustment) return {outcome:'basis_mismatch'};
  return {outcome:'selected', batch:value, earliest, latest, fetchedAt, stale};
}

/** Select at most one cohort. A partial primary cohort is never filled with fallback rows. */
export async function routeFixtureSeries(options: FixtureRoutingOptions): Promise<FixtureRoutingEvidence> {
  const utc = checkClock(options.asOf, options.now ?? new Date(FIXTURE_ROUTING_CLOCK));
  if (!['cache-only','primary-fallback'].includes(options.mode)
    || !options.symbolIds.length || options.symbolIds.length > MAX_FIXTURE_BATCH
    || new Set(options.symbolIds).size !== options.symbolIds.length
    || options.symbolIds.some(x => !Number.isSafeInteger(x) || x < 1)
    || (options.expectedAdjustment !== undefined && !['fixture-raw','fixture-split-adjusted'].includes(options.expectedAdjustment))) {
    throw new MarketDataError('FIXTURE_INVALID_SCOPE', 'Choose one routing mode and 1–200 distinct fixture instruments with a supported adjustment basis.');
  }
  const attempts: FixtureRoutingEvidence['attempts'] = [];
  const warnings = ['Synthetic routing exercise only. Nothing here is an observed exchange price or broker result.'];
  let path: Path | null = null;
  let result: Extract<Checked, {outcome:'selected'}> | null = null;
  const tryBatch = (candidatePath: Path, checked: Checked) => {
    attempts.push({path:candidatePath, outcome:checked.outcome});
    if (checked.outcome === 'selected') { path = candidatePath; result = checked; }
    else if (checked.outcome === 'invalid_batch') warnings.push('An invalid or mixed-source/basis ' + candidatePath + ' cohort was discarded whole.');
    else if (checked.outcome === 'basis_mismatch') warnings.push('The ' + candidatePath + ' cohort did not meet the explicitly requested adjustment basis.');
  };
  const tryLoader = async (candidatePath: 'primary' | 'fallback', source: FixtureProvider, loader: FixtureLoader | undefined) => {
    let batch: FixtureBatch | null = null;
    try { batch = loader ? await loader() : null; } catch { /* Do not reveal raw exception text. */ }
    tryBatch(candidatePath, inspectBatch(batch, options, utc, source));
  };

  if (options.mode === 'cache-only') {
    warnings.push('Cache-only: neither provider fixture loader is contacted, including on a cache miss.');
    tryBatch('cache', inspectBatch(options.cache, options, utc));
  } else {
    await tryLoader('primary', 'FIXTURE_PRIMARY', options.primary);
    if (!result) {
      await tryLoader('fallback', 'FIXTURE_FALLBACK', options.fallback);
      if (result) warnings.push('Using one fallback fixture cohort and its own adjustment basis; no primary rows were merged.');
    }
  }

  const chosen = result as Extract<Checked, {outcome:'selected'}> | null;
  const present = new Set(chosen?.batch.rows.map(x => x.symbolId));
  const missing = options.symbolIds.filter(x => !present.has(x));
  if (!chosen) warnings.push('No usable fixture cohort. Missing observations are not zero prices and do not prove zero matches.');
  if (chosen && missing.length) warnings.push('Partial coverage; retained the selected cohort without borrowing rows from an alternate source.');
  if (chosen?.stale) warnings.push('At least one selected retrieval is at least 24 hours old.');
  if (chosen && chosen.earliest !== chosen.latest) warnings.push('Selected observations span different sessions; not suitable for same-session cross-symbol rankings.');
  if (chosen && chosen.latest !== options.asOf) warnings.push('Latest observation predates the requested cutoff.');
  return {
    dataMode:'fixture', routeMode:options.mode,
    status:chosen ? missing.length ? 'partial' : 'available' : 'unavailable',
    path, source:chosen?.batch.source ?? null, adjustment:chosen?.batch.adjustment ?? null,
    requestedAsOf:options.asOf,
    observedRange:chosen ? {earliest:chosen.earliest,latest:chosen.latest} : null,
    fetchedAt:chosen?.fetchedAt ?? null,
    freshness:chosen ? chosen.stale ? 'stale' : 'fresh' : 'unknown',
    coverage:{requested:options.symbolIds.length,evaluated:present.size,missing:missing.length,missingSymbolIds:missing},
    attempts, warnings,
  };
}

export function describeFixtureQuoteBoundary() {
  return {
    mode:'fixture' as const, available:false as const, source:null, brokerPolls:0 as const,
    reason:'Real quotes need an explicitly authorized broker feed. No poll was made and no generated or closing price was substituted.',
  };
}

/** Baseline scenarios for status panels and test evidence; no live credentials, endpoints or prices. */
export async function fixtureRoutingSummary() {
  const options = {symbolIds:[1,2],asOf:'2026-09-30',now:new Date(FIXTURE_ROUTING_CLOCK)} as const;
  const batch: FixtureBatch = {
    source:'FIXTURE_FALLBACK', adjustment:'fixture-raw',
    rows:options.symbolIds.map(symbolId => ({
      symbolId, observedAsOf:'2026-09-29', fetchedAt:'2026-09-30T11:00:00.000Z',
      source:'FIXTURE_FALLBACK' as const, adjustment:'fixture-raw' as const,
    })),
  };
  let cacheOnlyLoaderInvocations = 0;
  const forbidden = () => { cacheOnlyLoaderInvocations++; return batch; };
  const [cacheHit, cacheMiss, fallback, none, wrongBasis] = await Promise.all([
    routeFixtureSeries({...options,mode:'cache-only',cache:batch,primary:forbidden,fallback:forbidden}),
    routeFixtureSeries({...options,mode:'cache-only',primary:forbidden,fallback:forbidden}),
    routeFixtureSeries({...options,mode:'primary-fallback',primary:()=>null,fallback:()=>batch}),
    routeFixtureSeries({...options,mode:'primary-fallback',primary:()=>null,fallback:()=>null}),
    routeFixtureSeries({...options,mode:'primary-fallback',expectedAdjustment:'fixture-split-adjusted',primary:()=>null,fallback:()=>batch}),
  ]);
  return {mode:'fixture' as const, cacheHit, cacheMiss, cacheOnlyLoaderInvocations, fallback, none, wrongBasis, quote:describeFixtureQuoteBoundary()};
}
