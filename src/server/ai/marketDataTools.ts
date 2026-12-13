import { parseExactRule } from './marketRuleParser';
import type { MarketToolCall, MarketToolEvidence, MarketToolResult } from '../../shared/contracts/market-tools';
import type { OHLCVBar, StockTrendData, StrategyAST, SymbolMeta } from '../../shared/strategy/types';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import { validateStrategy } from '../../shared/strategy/schema';
import { ALL_SYMBOLS, filterSymbolsByUniverse, UNIVERSE_OPTIONS, type MarketUniverseType } from '../data/symbols';
import { getMarketSeries, MarketDataError, validateDate, type DataMode } from '../data/marketSeries';
import { calculateMarketMovers, calculateStockTrends } from '../data/smartApi';
import { localCreateFromPrompt } from './heuristics';

type DataCall = Exclude<MarketToolCall, { name: 'market_scan' } | { name: 'market_backtest' }>;
type DataName = DataCall['name'];
export type DataToolResult = MarketToolResult<DataName, Record<string, unknown>>;
export const MAX_SNAPSHOT_SYMBOLS = 96;
export const MAX_SERIES_ROWS = 2000;
export const DEFAULT_SERIES_ROWS = 250;
// Reserve room for the enclosing API receipt, display message and metadata.
export const MAX_SERIES_RESULT_BYTES = 480 * 1024;
const DEMO_SOURCE = 'DETERMINISTIC_DEMO_V1';
const DEMO_WARNING = 'Generated demo bars; not observed prices or an official exchange calendar.';
const LOCAL_WARNING = 'Bundled reference catalog; it is not verified current exchange membership or a quote feed.';

const evidence = (mode: MarketToolEvidence['mode'], source: string, warnings: string[], asOf?: string): MarketToolEvidence =>
  ({ mode, source, warnings, ...(asOf ? { asOf } : {}) });
const local = (source: string, ...warnings: string[]) => evidence('local', source, warnings);
const demo = (asOf?: string, ...warnings: string[]) => evidence('demo', DEMO_SOURCE, [DEMO_WARNING, ...warnings], asOf);
const ok = (tool: DataName, data: Record<string, unknown>, ev: MarketToolEvidence): DataToolResult =>
  ({ tool, status: 'ok', data, evidence: ev });
const unavailable = (tool: DataName, code: string, message: string): DataToolResult =>
  ({ tool, status: 'unavailable', code, message, evidence: evidence('unknown', 'NO_AUTHORIZED_OBSERVED_SOURCE', [message]) });
const invalid = (tool: DataName, code: string, message: string): DataToolResult =>
  ({ tool, status: 'error', code, message });
const identity = ({ id, ticker, name, exchange, sector, indices }: SymbolMeta) => ({ id, ticker, name, exchange, sector, indices: indices ?? [] });
const byId = (id: number) => ALL_SYMBOLS.find(s => s.id === id);

function resolveInstrument(ticker: string | undefined, id: number | undefined) {
  const candidates = ticker === undefined ? [] : ALL_SYMBOLS.filter(s => s.ticker.toUpperCase() === ticker.trim().toUpperCase());
  const numeric = id === undefined ? undefined : byId(id);
  if (id !== undefined && !numeric) throw new MarketDataError('UNKNOWN_SYMBOL', 'No bundled instrument has that symbol ID.');
  if (ticker !== undefined && !candidates.length) throw new MarketDataError('UNKNOWN_SYMBOL', 'No bundled instrument has that exact ticker. Try market_symbols.');
  if (numeric && ticker !== undefined && !candidates.some(s => s.id === numeric.id)) throw new MarketDataError('SYMBOL_MISMATCH', 'Ticker and symbol ID do not describe the same instrument.');
  if (!numeric && candidates.length > 1) throw new MarketDataError('AMBIGUOUS_SYMBOL', 'Several instruments have that ticker. Specify the exact symbol ID from market_symbols.');
  const instrument = numeric ?? candidates[0];
  if (!instrument) throw new MarketDataError('SYMBOL_REQUIRED', 'Provide a ticker or symbol ID.');
  return instrument;
}

const reference = () => getMarketSeries(ALL_SYMBOLS[0].id, { mode: 'demo' });
function universeOf(input: string = 'NIFTY_50'): MarketUniverseType {
  const canonical = input.toUpperCase();
  const alias: Record<string, MarketUniverseType | undefined> = { NIFTY50: 'NIFTY_50', BANKNIFTY: 'BANK_NIFTY', INDICES: 'POPULAR_INDICES' };
  const selected = Object.hasOwn(alias, canonical) ? alias[canonical] : canonical;
  const known = UNIVERSE_OPTIONS.find(entry => entry.id === selected);
  if (!known) throw new MarketDataError('UNKNOWN_UNIVERSE', 'Choose an ID from market_universes.');
  return known.id;
}

function compact(row: StockTrendData) {
  // Closing price of a generated bar, never LTP. Exclude modeled derivatives.
  return { id: row.id, symbolId: row.id, ticker: row.ticker, name: row.name, exchange: row.exchange, sector: row.sector,
    date: row.date, timestamp: row.timestamp, close: row.ltp, high: row.high, low: row.low, volume: row.volume, changePercent: row.changePercent,
    changePct: row.changePercent, volumeRatio: row.volumeRatio, fiftyTwoWeekHigh: row.fiftyTwoWeekHigh, fiftyTwoWeekLow: row.fiftyTwoWeekLow, rsi: row.rsi,
    ema20: row.ema20, sma50: row.sma50, sma200: row.sma200, trend: row.trend, trendLabel: row.trendLabel, signal: row.signal,
    signalLabel: row.signalLabel, momentumScore: row.momentumScore, score: row.momentumScore, dataBasis: DEMO_SOURCE };
}

const wireBar = ({date,timestamp,open,high,low,close,volume}: OHLCVBar): OHLCVBar => ({date,timestamp,open,high,low,close,volume});
function countLabels(values: string[]) {
  return values.reduce<Record<string, number>>((counts, label) => {
    counts[label] = (counts[label] ?? 0) + 1;
    return counts;
  }, {});
}

type SnapshotCall = Extract<DataCall, {name: 'market_movers' | 'market_trends'}>;
type FixtureLab = import('../data/fixtureLab').FixtureLab;
const SNAPSHOT_HISTORY = 252;

function mostRecentFixtureWeekday(cutoff: string, previous = false): string {
  const day = new Date(cutoff + 'T00:00:00Z');
  if (previous) day.setUTCDate(day.getUTCDate() - 1);
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

function snapshot(call: SnapshotCall, mode: DataMode, fixtureLab?: FixtureLab): DataToolResult {
  if (mode !== 'demo') return unavailable(call.name, 'OBSERVATIONS_UNAVAILABLE', 'No observed market snapshot is authorized for this local research tool. Demo bars were not substituted.');
  if (call.args.cacheOnly === false) return unavailable(call.name, 'LIVE_REFRESH_DISABLED', 'Live refresh is not available. Omit cacheOnly to use the separately labeled generated-on-demand demo.');
  const cache = call.args.cacheOnly === true;
  if (cache && !fixtureLab) return unavailable(call.name, 'CACHE_DISABLED', 'No SQLite fixture store is enabled. No bars were generated or substituted.');
  const universe = universeOf(call.args.universe);
  const date = call.args.date ? validateDate(call.args.date) : undefined;
  const maxRows = call.name === 'market_movers' ? Math.min(call.args.rows ?? 5, 10) : Math.min(call.args.rows ?? 8, 50);
  const pool = filterSymbolsByUniverse(universe).filter(symbol =>
    universe === 'POPULAR_INDICES' ? symbol.ticker.startsWith('^') || symbol.indices?.includes(universe) : !symbol.ticker.startsWith('^'),
  ).sort((a, b) => a.id - b.id);
  if (!pool.length) return unavailable(call.name, 'NO_CATALOG_MEMBERS', 'The bundled catalog has no eligible instruments for that universe.');

  let latestSession: string, rankingDate: string, comparisonDate: string;
  let staged = 0, missingCached = 0, older = 0, insufficientHistory = 0;
  const trends: StockTrendData[] = [];
  if (cache && fixtureLab) {
    latestSession = fixtureLab.report.through;
    if (date && (date > latestSession || date < '2024-01-01')) {
      return unavailable(call.name, 'OUT_OF_COVERAGE', 'The requested date is outside the staged SQLite fixture window ending ' + latestSession + '. No bars were generated or substituted.');
    }
    rankingDate = mostRecentFixtureWeekday(date ?? latestSession);
    comparisonDate = mostRecentFixtureWeekday(rankingDate, true);
    const stagedIds = new Set(fixtureLab.fixture.symbolIds);
    const cachedMembers = pool.filter(symbol => stagedIds.has(symbol.id));
    // The prepared SQLite store guarantees at most 96 staged IDs. Refuse,
    // rather than silently sampling differently, if an inconsistent lab is supplied.
    if (cachedMembers.length > MAX_SNAPSHOT_SYMBOLS) return unavailable(call.name, 'CACHE_UNVERIFIED', 'The staged fixture exceeds its verified instrument bound.');
    staged = cachedMembers.length;
    for (const symbol of cachedMembers) {
      const series = fixtureLab.read(symbol.id, undefined, rankingDate);
      if (!series) { missingCached++; continue; }
      const { bars, provenance } = series;
      if (provenance.mode !== 'demo' || provenance.source !== DEMO_SOURCE || provenance.symbolId !== symbol.id
        || !provenance.coverage.startsWith('fixture-sqlite-') || provenance.calendarVersion !== 'weekday-demo-v1'
        || provenance.adjustment !== 'unadjusted' || provenance.asOf !== bars.at(-1)?.date || provenance.asOf > rankingDate) {
        return unavailable(call.name, 'CACHE_UNVERIFIED', 'The staged SQLite candle evidence did not match the expected fixture. No bars were substituted.');
      }
      if (provenance.asOf < rankingDate) { older++; continue; }
      if (bars.length < SNAPSHOT_HISTORY || bars.at(-2)?.date !== comparisonDate) { insufficientHistory++; continue; }
      trends.push(calculateStockTrends(bars, symbol, rankingDate));
    }
    if (!trends.length) {
      return unavailable(call.name, 'CACHE_MISS', 'The staged SQLite fixture has no comparable ' + universe + ' rows for ' + rankingDate + ' vs ' + comparisonDate + '. No bars were generated or substituted.');
    }
  } else {
    const base = reference();
    const selected = date ? base.bars.filter(bar => bar.date <= date) : base.bars;
    if (selected.length < SNAPSHOT_HISTORY) return unavailable(call.name, 'INSUFFICIENT_HISTORY', 'Fewer than 252 generated sessions exist through that date; no market trend or 52-week ranking was inferred.');
    latestSession = base.provenance.asOf;
    rankingDate = selected.at(-1)!.date;
    comparisonDate = selected.at(-2)!.date;
    // This is the standard demo menu: generated on demand, not a cache read.
    for (const symbol of pool.slice(0, MAX_SNAPSHOT_SYMBOLS)) {
      const { bars } = getMarketSeries(symbol.id, {mode: 'demo', asOf: rankingDate});
      trends.push(calculateStockTrends(bars, symbol, rankingDate));
    }
  }

  const m = calculateMarketMovers(trends, universe, date, [{date: rankingDate, label: rankingDate, fullLabel: rankingDate, dayOfWeek: '', isLatest: true}]);
  const rows = (list: StockTrendData[]) => list.slice(0, maxRows).map(compact);
  const coverage = { catalog: pool.length, evaluated: trends.length, notEvaluated: pool.length - trends.length, sample: trends.length !== pool.length,
    ...(cache ? { staged, notStaged: pool.length - staged, older, missingCached, insufficientHistory } : {}) };
  const dataBasis = cache ? 'staged_sqlite_fixture' : 'generated_on_demand';
  const scopeSummary = cache ? 'Staged SQLite generated fixture only; no on-demand fallback.' : 'Generated on demand; no cache inspected.';
  // Catalog tags describe simulated baskets, not actual index members.
  const nominalCount = universe==='NIFTY_50' ? 50 : universe==='BSE_SENSEX' ? 30 : null;
  const notice = ['NSE','BSE','ALL'].includes(universe)
    ? 'Simulated catalog of '+pool.length+'; not verified exchange listings.'
    : universe==='POPULAR_INDICES' ? 'Simulated basket of '+pool.length+'; not observed index prices.'
    : 'Simulated basket of '+pool.length+'; not the '+(nominalCount ?? 'actual')+' index constituents.'
      +(universe==='BANK_NIFTY'?' May include non-bank stocks.':'');
  const ev = demo(rankingDate, scopeSummary, notice,
    ...(coverage.sample ? [cache ? 'Rankings and breadth cover only the staged fixtures with matching comparison dates, not the whole market.'
      : 'Rankings describe a bounded catalog sample in instrument-ID order, not the whole market.'] : []));
  const marketBreadth = { ...m.marketBreadth, advanceDeclineRatio: m.marketBreadth.declines ? m.marketBreadth.advanceDeclineRatio : null };
  const breadthSummary = 'Breadth: ' + marketBreadth.advances + ' advanced, ' + marketBreadth.declines + ' declined, ' + marketBreadth.unchanged
    + ' unchanged (' + rankingDate + ' vs ' + comparisonDate + '; evaluated instruments only).';
  const common = { universe, requestedRows: call.args.rows ?? null, rowsPerListLimit: maxRows, requestedDate: date ?? null,
    asOf: rankingDate, comparisonDate, formattedDate: m.formattedDate, dateSnapped: date !== undefined && date !== rankingDate,
    isHistorical: rankingDate < latestSession, mode: 'demo', status: coverage.sample ? 'partial' : 'demo_basket',
    coverage, source: DEMO_SOURCE, dataBasis, scopeSummary, sourceCoverage: { [DEMO_SOURCE]: trends.length },
    observationDates: { earliest: rankingDate, latest: rankingDate, staleSymbols: older },
    count: trends.length, totalFiltered: trends.length, cacheOnly: cache, cacheInspected: cache,
    marketBreadth, breadth: marketBreadth, breadthSummary, sectorHeatmap: m.sectorHeatmap,
    sectorCount: m.sectorHeatmap.length, membership: {basis:'bundled_catalog',verified:false,nominalCount,notice},
  };
  if (call.name === 'market_movers') {
    // Scope ranking differences to this tool. Do not change the scanner UI's
    // historical eight-row limit or its own volume watch threshold.
    const sorted = [...trends].sort((a,b) => b.changePercent - a.changePercent || a.id - b.id);
    const topGainers = rows(sorted.filter(row=>row.changePercent>0));
    const topLosers = rows(trends.filter(row=>row.changePercent<0).sort((a,b)=>a.changePercent-b.changePercent||a.id-b.id));
    const volumeCandidates = trends.filter(row=>row.date===rankingDate && row.avg20Volume>0 && Number.isFinite(row.volumeRatio));
    const volumeShockers = rows(volumeCandidates.filter(row=>row.volumeRatio>=1.25).sort((a,b)=>b.volumeRatio-a.volumeRatio||a.id-b.id));
    const nearFiftyTwoWeekHigh = rows(m.nearFiftyTwoWeekHigh);
    const nearFiftyTwoWeekLow = rows(m.nearFiftyTwoWeekLow);
    return ok(call.name, { ...common, topGainers, topLosers, volumeShockers, nearFiftyTwoWeekHigh, nearFiftyTwoWeekLow,
      volumeCoverage: { compared: volumeCandidates.length, older, missing: (cache ? staged : trends.length) - volumeCandidates.length - older },
      volumeThreshold: 1.25,
      gainers: topGainers, losers: topLosers, volume: volumeShockers, nearHigh: nearFiftyTwoWeekHigh, nearLow: nearFiftyTwoWeekLow }, ev);
  }
  const momentum = [...trends].sort((a, b) => b.momentumScore - a.momentumScore || a.id - b.id);
  // Use disjoint sets; a single instrument is not simultaneously a laggard.
  const width = Math.min(maxRows, Math.floor(momentum.length / 2));
  return ok(call.name, { ...common, trendCounts: countLabels(trends.map(r => r.trend)), signalCounts: countLabels(trends.map(r => r.signal)),
    leaders: rows(momentum.slice(0, width || 1)), laggards: width ? rows(momentum.slice(-width).reverse()) : [] }, ev);
}

/** Parse one exact daily RSI predicate or give explicitly unreviewed template suggestions. */
export function parseLocalMarketRule(rule: string, symbolId: number): {
  method: 'local_rule' | 'local_heuristic'; pattern: string | null; candidates: { name: string; strategy: StrategyAST }[];
} {
  if (!byId(symbolId)) throw new MarketDataError('UNKNOWN_SYMBOL', 'No bundled instrument has that symbol ID.');
  const match = /^RSI(?:\s*\(\s*(\d{1,3})\s*\)|\s*(\d{1,3}))?\s*(?:is\s+)?(at least|at most|above|over|below|under|>=|<=|>|<)\s*(\d{1,3}(?:\.\d{1,4})?)(?:\s+on\s+(?:the\s+)?daily(?:\s+timeframe)?)?\s*[?!.]?$/i.exec(rule.trim());
  if (match) {
    const period = Number(match[1] ?? match[2] ?? 14);
    const threshold = Number(match[4]);
    if (!Number.isInteger(period) || period < 2 || period > 252 || threshold < 0 || threshold > 100) {
      throw new MarketDataError('RULE_OUT_OF_RANGE', 'Use an RSI period of 2–252 and a threshold from 0 to 100.');
    }
    const comparison = match[3].toLowerCase();
    const operator = ['above', 'over', '>'].includes(comparison) ? 'gt'
      : ['below', 'under', '<'].includes(comparison) ? 'lt'
      : ['at least', '>='].includes(comparison) ? 'gte' : 'lte';
    const name = 'RSI(' + period + ') ' + comparison + ' ' + threshold;
    const fallback = STRATEGY_TEMPLATES.find(t => t.id === 'rsi_mean_reversion')!;
    const checked = validateStrategy({
      ...fallback.strategy, name,
      description: 'Exact daily RSI screen entry. Backtest sizing, risk, execution and costs are template assumptions, not user instructions.',
      universe: { symbolId, timeframe: '1D' }, indicators: [{id:'tool_rsi', type:'RSI', params:{period}}],
      rules: { entry: [{leftIndicator:'tool_rsi', operator, rightValue:threshold}], exit: [] },
    });
    if (!checked.success || !checked.data) throw new MarketDataError('RULE_UNSUPPORTED', 'This RSI rule could not be represented in the local strategy engine.');
    return { method: 'local_rule', pattern: 'RSI threshold', candidates: [{name, strategy:checked.data}] };
  }
  const exact = parseExactRule(rule, symbolId);
  if (exact) return exact;
  // Compound conditions or numeric RSI requests must not silently become a template.
  if (/\bRSI\b/i.test(rule) && /\d|above|below|>=|<=|>|</i.test(rule)) {
    throw new MarketDataError('RULE_UNSUPPORTED', 'The local tool only parses one explicit RSI threshold (e.g. RSI(14) above 60). Pass a validated strategy for a compound rule.');
  }
  const result = localCreateFromPrompt(rule, symbolId);
  const candidates = result.variations.flatMap(variation => {
    const checked = validateStrategy(variation.strategy);
    return checked.success && checked.data ? [{ name: variation.name, strategy: checked.data }] : [];
  }).slice(0, 3);
  if (!candidates.length) throw new MarketDataError('RULE_UNSUPPORTED', 'The local pattern library could not produce a valid draft. Use a built-in strategy or provide a validated strategy AST.');
  return { method: 'local_heuristic', pattern: result.detectedPattern ?? null, candidates };
}

/** Executes validated, read-only tool calls against existing local code. Does not contact a provider,
 * refresh a cache, save a strategy, propose an order, or submit a job. Mode comes from trusted server config. */
export async function executeDataTool(call: DataCall, options: {mode: DataMode; now?: Date; fixtureLab?: FixtureLab}): Promise<DataToolResult> {
  const {mode,fixtureLab} = options;
  try {
    switch (call.name) {
      case 'market_status': {
        const access = { ...(fixtureLab && mode==='demo'?{fixtureLab:fixtureLab.report}:{}), mode, configuredMode: mode, provider: 'none', fallback: 'none', quoteProvider: 'none', cacheInspected: false,
          observedCoverage: null, lastFetchAt: null, dbMB: null, liveQuotes: false, networkAccess: false, catalogSize: ALL_SYMBOLS.length };
        if (mode !== 'demo') return ok(call.name, { ...access, datasetKind: 'none_authorized',
          symbols: null, bars: null, firstDate: null, lastDate: null, ageDays: null, staleSymbols: null, coverageByDate: [] },
        local('LOCAL_TOOL_STATUS', 'This status does not inspect any observed provider cache or verify a connection.'));
        const series = reference();
        const now = options.now ?? new Date();
        const day = Date.parse(now.toISOString().slice(0,10) + 'T00:00:00Z');
        const ageDays = Math.max(0,Math.round((day - Date.parse(series.provenance.asOf + 'T00:00:00Z')) / 86_400_000));
        const symbols = ALL_SYMBOLS.length;
        const bars = symbols * series.bars.length;
        const coverageByDate = series.bars.slice(-10).reverse().map(bar => ({date:bar.date, symbols}));
        return ok(call.name, { ...access, datasetKind: 'generated_on_demand', source: DEMO_SOURCE, symbols, bars, generatedInstruments: symbols,
          generatedSessionsPerInstrument: series.bars.length, generatedBarCount: bars, firstDate: series.provenance.actualRange.start,
          lastDate: series.provenance.asOf, ageDays, staleSymbols: 0, coverageByDate },
        demo(series.provenance.asOf, 'Age is relative to the last generated session, not a measure of live-data freshness.'));
      }
      case 'market_universes':
        return ok(call.name, { count: UNIVERSE_OPTIONS.length, universes: UNIVERSE_OPTIONS.map(({id, label, category, description}) => {
          const catalogSymbols = filterSymbolsByUniverse(id).filter(s => id === 'POPULAR_INDICES' || !s.ticker.startsWith('^')).length;
          return { id, label, category, description, catalogSymbols, cap: Math.min(catalogSymbols, MAX_SNAPSHOT_SYMBOLS),
            snapshotSymbolCap: MAX_SNAPSHOT_SYMBOLS, observedCoverage: null };
        }) }, local('BUNDLED_SYMBOL_CATALOG', LOCAL_WARNING));
      case 'market_symbols': {
        const phrase = (call.args.query ?? '').trim().toUpperCase();
        const limit = Math.min(call.args.limit ?? 10, 50);
        const rank = (ticker:string) => ticker.toUpperCase() === phrase ? 0 : ticker.toUpperCase().startsWith(phrase) ? 1 : 2;
        const matches = ALL_SYMBOLS.filter(s => s.ticker.toUpperCase().includes(phrase) || s.name.toUpperCase().includes(phrase))
          .sort((a, b) => rank(a.ticker) - rank(b.ticker) || a.ticker.localeCompare(b.ticker) || a.id - b.id);
        const asOf = mode === 'demo' ? reference().provenance.asOf : undefined;
        const count = Math.min(matches.length, limit);
        return ok(call.name, { query: call.args.query, count, matched: matches.length, returned: count, cacheInspected:false, symbols: matches.slice(0, limit).map(s => ({
          ...identity(s), ...(fixtureLab && mode==='demo'?{fixtureCoverage:fixtureLab.coverage(s.id)}:{}), hasData: mode === 'demo', availabilityBasis: mode === 'demo' ? 'generated_on_demand' : 'no_authorized_local_observation',
          lastCachedDate: null, lastGeneratedDate: asOf ?? null, lastDate: asOf ?? null,
          dataSource: mode === 'demo' ? DEMO_SOURCE : null, source: mode === 'demo' ? DEMO_SOURCE : null,
        })) }, mode === 'demo' ? demo(asOf, LOCAL_WARNING, 'Generated series are not cached or observed.')
          : local('BUNDLED_SYMBOL_CATALOG', LOCAL_WARNING, 'hasData=false means no observed data is available to this tool. No provider cache was inspected.'));
      }
      case 'market_strategy': {
        if (call.args.id) {
          const template = STRATEGY_TEMPLATES.find(t => t.id === call.args.id?.toLowerCase());
          if (!template) return invalid(call.name, 'UNKNOWN_TEMPLATE', 'Choose a strategy ID from market_strategy without arguments.');
          const checked = validateStrategy(template.strategy);
          if (!checked.success || !checked.data) return unavailable(call.name, 'TEMPLATE_UNSUPPORTED', 'The local template does not pass the current executable strategy validation.');
          const { id, name, category, description, suitability, expectedWinRate } = template;
          return ok(call.name, { id, name, category, description, suitability, expectedWinRate, strategy: checked.data },
            local('BUILT_IN_TEMPLATES', 'A template is a draft, not a backtest or market result.'));
        }
        const templates = STRATEGY_TEMPLATES.map(({id, name, category, description, suitability, expectedWinRate}) => ({id, name, category, description, suitability, expectedWinRate}));
        return ok(call.name, { count: templates.length, templates }, local('BUILT_IN_TEMPLATES', 'Only native Stragy strategy definitions are listed.'));
      }
      case 'market_parse': {
        const id = call.args.symbolId ?? STRATEGY_TEMPLATES[0].strategy.universe.symbolId;
        const parsed = parseLocalMarketRule(call.args.rule, id);
        if (call.args.symbolId !== undefined && parsed.candidates.some(candidate => candidate.strategy.universe.symbolId !== id)) {
          return invalid(call.name, 'SYMBOL_MISMATCH', 'A ticker in the rule conflicts with the explicit symbol ID.');
        }
        return ok(call.name, parsed,
          parsed.method === 'local_rule'
            ? local(parsed.pattern === 'RSI threshold' ? 'DETERMINISTIC_RSI_RULE' : 'DETERMINISTIC_MARKET_RULE', 'Review all strategy assumptions before use.')
            : local('LOCAL_KEYWORD_PATTERN', 'Keyword lookup only. A candidate is not proof that every requested rule was understood. Review all rules before use.'));
      }
      case 'market_calendar': {
        if (mode !== 'demo') return unavailable(call.name, 'OBSERVATIONS_UNAVAILABLE', 'No observed session calendar is authorized. Generated weekdays were not substituted.');
        const series = reference();
        const requested = call.args.date;
        const relative = requested === 'today' || requested === 'yesterday';
        const civilDay = new Date((options.now ?? new Date()).getTime() + 330 * 60_000 - (requested === 'yesterday' ? 86_400_000 : 0)).toISOString().slice(0, 10);
        const target = relative ? civilDay : requested === undefined ? series.provenance.asOf : validateDate(requested);
        const found = series.bars.filter(bar => bar.date <= target).at(-1);
        if (!found) return unavailable(call.name, 'OUT_OF_COVERAGE', 'The requested day precedes the generated calendar.');
        const dates = series.bars.slice(-16).map(bar => bar.date).reverse();
        return ok(call.name, { requested: requested ?? null, requestedDate: target, resolvedDate: found.date, snapped: found.date !== target,
          isSnapped: found.date !== target, isHistorical: found.date < series.provenance.asOf, mode: 'demo',
          firstDate: series.provenance.actualRange.start, minDate: series.provenance.actualRange.start, maxDate: series.provenance.asOf,
          latestSession: series.provenance.asOf, latestSessionDate: series.provenance.asOf, dateBasis: 'Asia/Kolkata civil day',
          sessionCount: series.bars.length, totalSessions: series.bars.length, recentSessions: dates, recentDates: dates.slice(0, 10), holidaysVerified: false },
        demo(found.date));
      }
      case 'market_movers':
      case 'market_trends':
        return snapshot(call, mode, fixtureLab);
      case 'market_quote': {
        // Intentionally no call to SmartAPI status, auth or quote endpoints.
        return unavailable(call.name, 'LIVE_QUOTES_UNAVAILABLE', 'Live quotes require an authorized broker feed. None is accessed by this tool, and generated or previous prices were not substituted.');
      }
      case 'market_series': {
        if (mode !== 'demo') return unavailable(call.name, 'OBSERVATIONS_UNAVAILABLE', 'No observed series is authorized for this local research tool. Demo bars were not substituted.');
        const { ticker, symbolId, start, end, asOf } = call.args;
        const symbol = resolveInstrument(ticker, symbolId);
        if (asOf && start && validateDate(start) > validateDate(asOf)) return invalid(call.name, 'INVALID_RANGE', 'Start exceeds the requested cutoff.');
        if (call.args.cacheOnly && !fixtureLab)
          return unavailable(call.name,'CACHE_DISABLED','No SQLite fixture store was enabled. Nothing was fetched or substituted.');
        const series = call.args.cacheOnly ? fixtureLab?.read(symbol.id,start,end ?? asOf)
          : getMarketSeries(symbol.id, { mode: 'demo', start, end, asOf });
        if (!series) return unavailable(call.name,'CACHE_MISS','There are no verified cached demo bars in this window. Nothing was fetched or substituted.');
        const {provenance} = series;
        const instrument = identity(symbol);
        const limit = Math.min(call.args.limit ?? DEFAULT_SERIES_ROWS, MAX_SERIES_ROWS);
        const totalBars = series.bars.length;
        const finish = (count: number, byteCapped: boolean) => {
          const bars = series.bars.slice(totalBars - count).map(wireBar);
          const truncated = bars.length < totalBars;
          return ok(call.name, { instrument, symbol:instrument, bars, matchedBars:totalBars, returnedBars:bars.length, count:bars.length, totalBars,
            truncated, responseCapped:truncated, byteCapped, requestedLimit:call.args.limit ?? null, limit, rowLimit:MAX_SERIES_ROWS,
            requested:{ start:start ?? null, end:end ?? null, asOf:asOf ?? null }, requestedRange:provenance.requestedRange,
            overallActualRange:provenance.actualRange, actualRange:provenance.actualRange, returnedRange:{start:bars[0]?.date,end:bars.at(-1)?.date},
            mode, source:provenance.source, freshness:provenance.freshness, adjustment:provenance.adjustment, calendarVersion:provenance.calendarVersion,
            coverage:provenance.coverage, checksum:provenance.checksum, snapshotChecksum:provenance.checksum, checksumBars:totalBars,
            checksumScope:'selected-range-before-limit', checksumBasis:'entire selected range before response row limit',
            cache:call.args.cacheOnly?{hit:true,bars:totalBars,lastDate:provenance.asOf,lastFetchAt:null,
              storage:'sqlite',...fixtureLab!.coverage(symbol.id)}:{hit:false,bars:null,lastDate:null,lastFetchAt:null},
          }, demo(provenance.asOf, ...(call.args.cacheOnly ? provenance.warnings : []), ...(truncated ? ['Most recent rows shown; use a larger limit or a shorter requested range for more detail.'] : [])));
        };
        let count = Math.min(limit,totalBars);
        let out = finish(count,false);
        if (Buffer.byteLength(JSON.stringify(out)) <= MAX_SERIES_RESULT_BYTES) return out;
        // Protect the API budget even if future validated fixtures contain larger numbers.
        let lower = 0, upper = count - 1;
        while (lower < upper) {
          const candidate = Math.ceil((lower+upper)/2);
          if (Buffer.byteLength(JSON.stringify(finish(candidate,true))) <= MAX_SERIES_RESULT_BYTES) lower = candidate;
          else upper = candidate - 1;
        }
        count = lower;
        out = finish(count,true);
        return count && Buffer.byteLength(JSON.stringify(out)) <= MAX_SERIES_RESULT_BYTES ? out
          : unavailable(call.name,'RESPONSE_BUDGET','The daily series exceeds the bounded response size. Request a shorter range.');
      }
    }
  } catch (error) {
    if (error instanceof MarketDataError) {
      if (error.code === 'OUT_OF_COVERAGE') return unavailable(call.name, error.code, 'No generated bars fall inside the requested range.');
      return invalid(call.name, error.code, error.message);
    }
    return invalid(call.name, 'LOCAL_TOOL_ERROR', 'The local data tool could not complete.');
  }
}
