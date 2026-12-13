import { minimumToolHistory } from '../backtest/scanner';
import { calculateAllIndicators } from '../backtest/indicators';
import { evaluateConditionMatch } from '../backtest/rules';
import { parseBacktestResult } from '../../shared/contracts/research';
import { parseScanResult, type ScanResult } from '../../shared/contracts/scanner-results';
import type { MarketToolCall, MarketToolEvidence, MarketToolResult } from '../../shared/contracts/market-tools';
import { validateStrategy } from '../../shared/strategy/schema';
import { canonicalStrategySignature } from '../../shared/strategy/backtestReview';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import type { BacktestResponse, StrategyAST, SymbolMeta } from '../../shared/strategy/types';
import { stageGeneratedDemoCache, type StageGeneratedDemoCacheOptions } from '../backtest/demoCacheSnapshot';
import { resolveRequestWindow, validateRequestWindow } from '../backtest/requestWindow';
import { getMarketSeries, MarketDataError, validateDate, type MarketSeries } from '../data/marketSeries';
import { ALL_SYMBOLS, UNIVERSE_OPTIONS, filterSymbolsByUniverse, type MarketUniverseType } from '../data/symbols';
import { JobError, type ResearchPayload } from '../jobs/manager';
import type { AppJobService, JobView } from '../app';
import { parseLocalMarketRule } from './marketDataTools';

export type JobToolCall = Extract<MarketToolCall, { name: 'market_scan' | 'market_backtest' }>;
type ToolName = JobToolCall['name'];

export interface JobToolContext {
  /** Must be derived from the server's private, local-only demo gate, never from a tool call. */
  demoEnabled: boolean;
  jobs?: Pick<AppJobService, 'enqueue' | 'get'> & Partial<Pick<AppJobService, 'cancel'>>;
  signal?: AbortSignal;
  /** Trusted opaque nonce stable across retries of exactly this action. */
  idempotencyKey?: string;
  currentStrategy?: StrategyAST;
  /** Bundled program-owned fixture recipe selected outside the tool arguments. */
  demoCache?: StageGeneratedDemoCacheOptions;
  /** An HTTP deadline smaller than the worker deadline; a pending job is not a result. */
  waitMs?: number;
}

type Receipt = { kind: 'job_receipt'; jobId: string; state: 'queued' | 'running' };
export type ScanMatchedRule = { ruleNumber:number; actualLeft:number; actualRight:number; matchedDate?:string };
type GeneratedScanRow = {
  ticker:string; symbolId:number; through:string; generatedClose:number; source:string;
};
export type ScanNearMiss = GeneratedScanRow & {
  failedRule:{ruleNumber:number; actualLeft:number|null; actualRight:number|null};
  passedRules:number; entryRules:number;
};
export type ScanSummary = {
  kind: 'scan'; jobId: string; universe: string; requested: number; evaluated: number;
  /** The exact validated request AST. Rebind one confirmed row explicitly for a backtest. */
  strategy: StrategyAST;
  matched: number; unavailable: number; failed: number; totalDemoUniverse: number; symbolOffset: number;
  membership: {basis:'bundled_catalog'; verified:false; kind:'stocks'|'indices'; nominalCount:number|null; notice:string};
  truncated:boolean; deadline:{reached:boolean};
  earlierThanCutoff: number; insufficientWarmup: number; requestedCutoff?: string;
  cache?: { storage:'sqlite'|'memory'; coverage: 'generated-only'; stagedSymbols: number; fullBundledCatalog: boolean; generatedOverlay: boolean };
  rows: (GeneratedScanRow & {matchedRules:ScanMatchedRule[]})[];
  nearMisses: ScanNearMiss[];
  /** Candidates checked for diagnostics, not exchange or near-miss coverage. */
  nearMissSamples: number;
  failures: {ticker:string;symbolId:number;code:string}[];
};
type BacktestSummary = {
  kind: 'backtest'; jobId: string; backtestId: string; ticker: string;
  start: string; through: string; bars: number; warmupBars: number; requestedRange:{start?:string;end?:string};
  metrics: BacktestResponse['metrics']; costs: BacktestResponse['costs'];
  robustness: {
    monteCarlo: Pick<BacktestResponse['robustness']['monteCarlo'], 'status' | 'reason' | 'simulationsCount' | 'medianMaxDrawdown'>;
    trainTestSplit: BacktestResponse['robustness']['trainTestSplit'];
    sensitivityStatus: BacktestResponse['robustness']['sensitivityHeatmap']['status'];
  };
  equityCurve?: BacktestResponse['equityCurve']; ledger?: BacktestResponse['ledger'];
};
export type JobToolResult = MarketToolResult<ToolName, Receipt | ScanSummary | BacktestSummary>;

const MAX_SCAN_SYMBOLS = 200;
const MAX_MATCH_ROWS = 100;
const MAX_MATCH_RULE_DETAILS = 6;
const MAX_FAILURE_DETAILS = 10;
const MAX_NEAR_MISSES = 5;
const MAX_NEAR_MISS_PROBES = 16;
const safeFailureCodes = new Set(['OUT_OF_COVERAGE','INSUFFICIENT_HISTORY','IDENTITY_UNVERIFIED','EVALUATION_FAILED']);
const WARNINGS = ['Deterministic generated demo bars, not observed market prices.', 'Simulation only. No orders, broker data, or trading.'];
const BASE_SOURCE = 'DETERMINISTIC_DEMO_V1';
const OVERLAY_SOURCE = 'DETERMINISTIC_DEMO_V1_STAGED_OVERLAY';
const demoEvidence = (asOf?: string, source = BASE_SOURCE, cache = false): MarketToolEvidence => ({
  mode: 'demo', source, ...(asOf ? { asOf } : {}), warnings: cache
    ? [...WARNINGS, 'Staged generated cache fixture only. It is not NSE bhavcopy or an observed exchange cache.'] : WARNINGS,
});

class ToolRejected extends Error {
  constructor(public code: string, message: string, public unavailable = false) { super(message); }
}

function strategyInput(value: unknown): StrategyAST {
  let raw: unknown = value;
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw) > 64 * 1024) throw new ToolRejected('INVALID_STRATEGY', 'The strategy JSON exceeds the local budget.');
    try { raw = JSON.parse(raw); }
    catch { throw new ToolRejected('INVALID_STRATEGY', 'Pass a validated strategy object or valid JSON.'); }
  }
  const parsed = validateStrategy(raw);
  if (!parsed.success || !parsed.data) throw new ToolRejected('INVALID_STRATEGY', 'The strategy failed validation. Use a supported daily strategy from Builder.');
  return parsed.data;
}

function fixedInstrument(ticker: string | undefined, id: number | undefined, fallback: number): SymbolMeta {
  const choices = ticker ? ALL_SYMBOLS.filter(s => s.ticker.toUpperCase() === ticker.trim().toUpperCase()) : null;
  const match = choices ? choices.filter(s => id === undefined || s.id === id)
    : ALL_SYMBOLS.filter(s => s.id === (id ?? fallback));
  if (match.length !== 1) throw new ToolRejected('UNKNOWN_OR_CONFLICTING_INSTRUMENT', 'Give one exact demo ticker, or use a matching symbol ID.');
  return match[0];
}

function normalizeUniverse(name: string | undefined) {
  const key = (name ?? 'NIFTY_50').toUpperCase();
  const aliases: Record<string, string> = { NIFTY50: 'NIFTY_50', BANKNIFTY: 'BANK_NIFTY', INDICES: 'POPULAR_INDICES' };
  const u = UNIVERSE_OPTIONS.find(item => item.id === (aliases[key] ?? key));
  if (!u) throw new ToolRejected('UNKNOWN_UNIVERSE', 'Choose a universe listed by market_universes.');
  return u.id;
}

function compileRule(query: string, requestedSymbol?: number, current?: StrategyAST): StrategyAST {
  const raw = query.trim();
  const base = strategyInput(current ?? STRATEGY_TEMPLATES[0].strategy);
  const selected = fixedInstrument(undefined, requestedSymbol, base.universe.symbolId);
  const temporal = /^(?:find\s+)?(?:nifty\s+50\s+)?rsi(?:\s*\(\s*14\s*\))?\s+oversold(?:\s+stocks)?\s+after\s+(?:recently|previously)\s+overbought$/i.test(raw);
  if (!temporal) {
    try {
      const parsed = parseLocalMarketRule(raw, selected.id);
      const candidate = parsed.candidates[0];
      if (parsed.method === 'local_rule' && candidate) return strategyInput(candidate.strategy);
    } catch (error) { if (!(error instanceof MarketDataError)) throw error; }
    throw new ToolRejected('UNSUPPORTED_QUERY', 'Use an exact RSI, EMA/SMA or volume comparison, template ID, or a validated strategy.');
  }
  return strategyInput({
    ...base, name: 'Generated-data RSI reversal screen',
    universe:{symbolId:selected.id, instrumentId:'legacy:' + selected.id, ticker:selected.ticker, timeframe:'1D'},
    indicators:[{id:'screen_rsi',type:'RSI',params:{period:14}}],
    rules:{entry:[
      {leftIndicator:'screen_rsi',operator:'lt',rightValue:30},
      {leftIndicator:'screen_rsi',operator:'gte',rightValue:70,lookback:{bars:20,includeCurrent:false,match:'any'}},
    ],exit:[]},
  });
}

function demoMembership(universe:string, size:number):ScanSummary['membership'] {
  const isIndex=universe==='POPULAR_INDICES';
  const nominalCount=universe==='NIFTY_50'?50:universe==='BSE_SENSEX'?30:null;
  const notice=isIndex ? 'Simulated basket of '+size+' indices, not observed index prices.'
    : ['NSE','BSE','ALL'].includes(universe) ? 'Simulated catalog of '+size+' stocks, not verified exchange listings.'
      : 'Simulated basket of '+size+' stocks, not the '+(nominalCount ?? 'actual')+' index constituents.'
        +(universe==='BANK_NIFTY'?' May include non-bank stocks.':'');
  return {basis:'bundled_catalog',verified:false,kind:isIndex?'indices':'stocks',nominalCount,notice};
}

type PreparedScan = {
  payload: Extract<ResearchPayload, { kind: 'scan' }>;
  totalDemoUniverse: number; symbolOffset: number; expectedIds: number[];
  generatedOverlay: boolean;
};
function prepareScan(args: Extract<JobToolCall, {name:'market_scan'}>['args'], current?: StrategyAST, fixture?: StageGeneratedDemoCacheOptions): PreparedScan {
  if (args.refreshSymbols)
    throw new ToolRejected('PROVIDER_REFRESH_UNAVAILABLE', 'Provider refresh needs an authorized observed source. No request was sent.', true);
  if (!args.cacheOnly && (args.fullCatalog || args.bhavcopyOverlay))
    throw new ToolRejected('INVALID_CACHE_SCOPE', 'Full catalog and the generated overlay analogue require cacheOnly.');
  if (args.cacheOnly && (!fixture || (args.bhavcopyOverlay && !fixture.overlay)))
    throw new ToolRejected('OBSERVED_SCAN_UNAVAILABLE', 'No trusted generated-cache fixture is staged for this scope. An observed cache or actual bhavcopy cannot be substituted.', true);
  if ((args.strategy === undefined) === (args.query === undefined))
    throw new ToolRejected('INVALID_SCAN_INPUT', 'Provide exactly one rule query or validated strategy.');
  if (args.date !== undefined) validateDate(args.date);
  const strategy = args.strategy === undefined ? compileRule(args.query!, args.symbolId, current) : strategyInput(args.strategy);
  if (Buffer.byteLength(JSON.stringify(strategy)) > 64 * 1024)
    throw new ToolRejected('INVALID_STRATEGY','The validated scan strategy exceeds the local handoff budget.');
  const universe = normalizeUniverse(args.universe);
  // A named equity basket also carries its benchmark as a lookup tag.
  // Separate these BEFORE shortlist validation, pagination or coverage counts.
  const indices=universe==='POPULAR_INDICES';
  const all=filterSymbolsByUniverse(universe as MarketUniverseType)
    .filter(s=>s.ticker.startsWith('^')===indices);
  const catalog = args.cacheOnly ? [...all].sort((a,b)=>a.id-b.id) : all;
  const explicit = args.symbolIds; // symbolId is only the parser's draft seed, not a one-stock universe.
  const chosen = explicit === undefined ? catalog : catalog.filter(s => explicit.includes(s.id));
  if (explicit && chosen.length !== explicit.length) throw new ToolRejected('INVALID_SCAN_SCOPE', indices
    ? 'Use only demo index IDs in POPULAR_INDICES.'
    : 'Use distinct demo stock IDs in the selected basket. For indices, choose POPULAR_INDICES.');
  const symbolOffset = args.symbolOffset ?? 0;
  const scopeLimit = args.fullCatalog ? 2500 : MAX_SCAN_SYMBOLS;
  const maxSymbols = args.maxSymbols ?? scopeLimit;
  if (!Number.isInteger(symbolOffset) || symbolOffset < 0 || !Number.isInteger(maxSymbols) || maxSymbols < 1 || maxSymbols > scopeLimit)
    throw new ToolRejected('INVALID_SCAN_SCOPE', 'The generated scan scope exceeds its bounded catalog or batch limit.');
  if (args.fullCatalog && (explicit || symbolOffset !== 0 || chosen.length > maxSymbols || (universe !== 'NSE' && universe !== 'ALL')))
    throw new ToolRejected('INVALID_SCAN_SCOPE', 'Full catalog needs NSE or ALL, without an offset or shortlist, and a sufficient catalog limit.');
  const selected = chosen.slice(symbolOffset, symbolOffset + maxSymbols);
  if (!selected.length) throw new ToolRejected('EMPTY_SCAN_SCOPE', 'No demo symbols matched that selection.');
  const limit = args.limit ?? 30;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_MATCH_ROWS)
    throw new ToolRejected('INVALID_SCAN_LIMIT', 'Return between 1 and 100 matching rows.');
  const cache = args.cacheOnly ? fixture : undefined;
  const asOf = args.date ?? (args.bhavcopyOverlay ? cache?.overlay?.generatedSession : cache?.baseThrough);
  const expectedIds=selected.map(s=>s.id);
  return {
    payload: { kind:'scan', strategy, universe, mode:'demo', limit, asOf,
      ...(cache ? {demoCache:{fixture:cache,scope:{universe,asOf,stocksOnly:indices?undefined:true,symbolIds:explicit,symbolOffset,maxSymbols,fullCatalog:args.fullCatalog,overlay:args.bhavcopyOverlay,rows:limit}}}
        : {demoSymbolIds:expectedIds}),
    },
    totalDemoUniverse:all.length, symbolOffset, expectedIds,
    generatedOverlay:Boolean(cache && args.bhavcopyOverlay && asOf && asOf > cache.baseThrough),
  };
}

async function scanNearMisses(
  prepared: PreparedScan, scan: ScanResult, known: Map<number,SymbolMeta>, source: string, signal?: AbortSignal,
) {
  const nearMisses:ScanNearMiss[] = [];
  let nearMissSamples = 0;
  const {strategy,asOf,demoCache} = prepared.payload;
  // One failed condition out of one is a non-match, not a useful near miss.
  if (strategy.rules.entry.length < 2 || scan.succeeded === scan.matched || signal?.aborted) return {nearMisses,nearMissSamples};
  try {
    const matched = new Set(scan.matches.map(row=>row.symbolId));
    const failed = new Set(scan.errors.map(row=>row.symbolId));
    const shortlist = prepared.expectedIds.filter(id=>!matched.has(id)&&!failed.has(id)).slice(0,MAX_NEAR_MISS_PROBES);
    if (!shortlist.length) return {nearMisses,nearMissSamples};
    const staged = demoCache ? demoCache.fixture.sqlite
      ? (await import('../data/fixtureLab')).readFixtureSnapshot(demoCache.fixture)
      : stageGeneratedDemoCache(demoCache.fixture) : undefined;
    const minimum = minimumToolHistory(strategy);
    for (const id of shortlist) {
      if (signal?.aborted || nearMisses.length === MAX_NEAR_MISSES) break;
      const symbol = known.get(id);
      if (!symbol) continue;
      let series: MarketSeries | undefined;
      try {
        series = demoCache ? staged?.read(id,{asOf,overlay:demoCache.scope.overlay}) : getMarketSeries(id,{mode:'demo',asOf});
      } catch { continue; } // Never silently generate a substitute for a missing staged row.
      if (!series || series.bars.length < minimum || series.provenance.mode !== 'demo' ||
          series.provenance.source !== source || series.provenance.symbolId !== id) continue;
      const last = series.bars.at(-1);
      if (!last || last.date !== series.provenance.asOf || (asOf && last.date > asOf)) continue;
      let indicators;
      try { indicators = calculateAllIndicators(series.bars,strategy.indicators); }
      catch { continue; }
      const at = series.bars.length - 1;
      const decisions = strategy.rules.entry.map(rule=>evaluateConditionMatch(rule,at,indicators,series.bars).matched);
      nearMissSamples++;
      // Candidates outside the returned row limit can still be full matches.
      if (decisions.filter(matched=>!matched).length !== 1) continue;
      const index = decisions.indexOf(false), rule = strategy.rules.entry[index];
      const left = rule.leftValue ?? indicators[rule.leftIndicator]?.[at];
      const right = rule.rightIndicator ? indicators[rule.rightIndicator]?.[at] : rule.rightValue;
      const finite = (value:number|null|undefined) => typeof value === 'number' && Number.isFinite(value) ? value : null;
      nearMisses.push({ticker:symbol.ticker,symbolId:id,through:last.date,generatedClose:last.close,source,
        passedRules:decisions.length-1,entryRules:decisions.length, failedRule:{
          ruleNumber:index+1, // A preceding-window test is not explained by today's values.
          actualLeft:rule.lookback ? null : finite(left), actualRight:rule.lookback ? null : finite(right),
        }});
    }
  } catch { /* Optional local diagnostics cannot invalidate the worker's verified result. */ }
  return {nearMisses,nearMissSamples};
}

function prepareBacktest(args: Extract<JobToolCall, {name:'market_backtest'}>['args']) {
  if ((args.strategy === undefined) === (args.template === undefined))
    throw new ToolRejected('INVALID_BACKTEST_INPUT', 'Provide exactly one validated strategy or existing app template.');
  const source = args.strategy ?? STRATEGY_TEMPLATES.find(t => t.id === args.template)?.strategy;
  if (source === undefined) throw new ToolRejected('UNKNOWN_TEMPLATE', 'Use a backtest template ID available in the app’s strategy catalog.');
  const draft = strategyInput(source);
  const selected = fixedInstrument(args.ticker, args.symbolId, draft.universe.symbolId);
  const strategy = strategyInput(selected.id === draft.universe.symbolId ? draft : {
    ...draft, universe: { symbolId: selected.id, instrumentId: 'legacy:' + selected.id, ticker: selected.ticker, timeframe: draft.universe.timeframe },
  });
  const window = { start: args.start, end: args.end, asOf: args.end };
  validateRequestWindow(window);
  if (args.initialCapital !== undefined && (!Number.isFinite(args.initialCapital) || args.initialCapital < 100 || args.initialCapital > 1e9))
    throw new ToolRejected('INVALID_CAPITAL', 'Use positive starting capital within the demo budget.');
  if (args.simulations !== undefined && (!Number.isInteger(args.simulations) || args.simulations < 1 || args.simulations > 500 || args.robustness === false))
    throw new ToolRejected('INVALID_SIMULATIONS', 'Choose 1–500 simulations with robustness enabled.');
  // This uses only bundled deterministic data, even if this process has credentials for another service.
  const series = getMarketSeries(selected.id, { mode: 'demo', end: args.end });
  const required = minimumToolHistory(strategy,true);
  // Without an explicit start, reserve warm-up history before the first
  // eligible simulation session. Never silently move an explicit start.
  const prior = Math.max(0, required-1);
  if (series.bars.length <= prior) throw new ToolRejected('INSUFFICIENT_HISTORY','The selected cutoff does not leave enough generated sessions for indicator warm-up. Nothing was run.');
  const bounds = resolveRequestWindow(series, { ...window,start:args.start ?? series.bars[prior].date });
  if (bounds.provenance.warmupBars < prior)
    throw new ToolRejected('INSUFFICIENT_HISTORY','This strategy needs at least ' + prior + ' previous sessions for warm-up. Only ' + bounds.provenance.warmupBars + ' precede the requested start. Choose a later start. Nothing was run.');
  return {
    kind: 'backtest' as const, strategy, bars: series.bars, provenance: bounds.provenance,
    options: { ...bounds.options, initialCapital: args.initialCapital, simulations: args.simulations, robustness: args.robustness },
  };
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function waitForJob(jobs: NonNullable<JobToolContext['jobs']>, id: string, waitMs: number): Promise<JobView> {
  const timeout = Date.now() + (Number.isFinite(waitMs) ? Math.min(26_000, Math.max(0, waitMs)) : 12_000);
  for (;;) {
    const job = jobs.get(id);
    if (!job) throw new ToolRejected('JOB_EXPIRED', 'The local job status expired. Start a new explicit request if needed.');
    if (job.status === 'succeeded' && job.result) return job;
    if (job.status === 'failed' && job.error && typeof job.error === 'object' && 'code' in job.error && job.error.code === 'JOB_TIMEOUT')
      throw new ToolRejected('JOB_BUDGET_EXHAUSTED', 'The local worker reached its execution budget. No result or partial scores are available.', true);
    if (job.status === 'cancelled' || job.status === 'failed' || job.status === 'succeeded')
      throw new ToolRejected('JOB_NOT_COMPLETED', 'The local research job did not produce a validated result. No figures were reported.');
    if (job.status !== 'queued' && job.status !== 'running') throw new ToolRejected('INVALID_JOB_STATUS','The local worker returned an invalid receipt.');
    if (Date.now() >= timeout) return job;
    await delay(35);
  }
}

export async function executeJobTool(call: JobToolCall, context: JobToolContext): Promise<JobToolResult> {
  const tool = call.name;
  const fail = (status: 'error' | 'unavailable', code: string, message: string): JobToolResult => ({ tool, status, code, message });
  if (context.demoEnabled !== true) return fail('unavailable','PRIVATE_DEMO_REQUIRED','This tool runs only in a trusted local generated-data workspace.');
  if (!context.jobs) return fail('unavailable','JOB_RUNNER_UNAVAILABLE','Build and start the local research worker.');
  const key = context.idempotencyKey;
  if (!key || !/^[A-Za-z0-9_.:-]{1,80}$/.test(key)) return fail('error','REQUEST_ID_REQUIRED','A stable local request ID is required, so this job cannot be submitted twice.');
  try {
    const prepared = call.name === 'market_scan' ? prepareScan(call.args, context.currentStrategy, context.demoCache) : null;
    const payload = prepared ? prepared.payload : call.name === 'market_backtest' ? prepareBacktest(call.args) : null;
    if (!payload) throw new ToolRejected('UNSUPPORTED_TOOL', 'No research job was submitted.');
    if (context.signal?.aborted) return fail('error','JOB_CANCELLED','The request was cancelled before the job started.');
    const request = context.jobs.enqueue(payload, 'market-tool:' + key);
    const cancel = () => context.jobs?.cancel?.(request.id);
    context.signal?.addEventListener('abort',cancel,{once:true});
    let job: JobView;
    try { job = await waitForJob(context.jobs, request.id, context.waitMs ?? 12_000); }
    finally { context.signal?.removeEventListener('abort',cancel); }
    if (job.status === 'queued' || job.status === 'running')
      return { tool, status:'ok', data:{ kind:'job_receipt', jobId:job.id, state:job.status }, evidence:demoEvidence() };

    if (prepared) {
      const scan = parseScanResult(job.result);
      const ids = new Set(prepared.expectedIds);
      const known = new Map(ALL_SYMBOLS.filter(symbol=>ids.has(symbol.id)).map(symbol=>[symbol.id,symbol]));
      const expectedSource = prepared.generatedOverlay ? OVERLAY_SOURCE : BASE_SOURCE;
      const fixture = prepared.payload.demoCache?.fixture;
      const membership=demoMembership(prepared.payload.universe,prepared.totalDemoUniverse);
      const ev=demoEvidence(scan.observationDates?.latest,expectedSource,!!fixture);
      const evidence={...ev,warnings:[...(ev.warnings ?? []),membership.notice]};
      const failedIds=new Set(scan.errors.map(e=>e.symbolId));
      if (scan.mode !== 'demo' || scan.universe !== prepared.payload.universe || scan.requested !== ids.size ||
        scan.attempted !== ids.size || scan.asOf !== prepared.payload.asOf ||
        scan.offset!==0 || scan.limit!==prepared.payload.limit || scan.matches.length!==Math.min(scan.limit,scan.matched) ||
        failedIds.size!==scan.errors.length || scan.errors.some(e=>!known.has(e.symbolId)) ||
        scan.matches.some(m=>failedIds.has(m.symbolId)) ||
        Object.keys(scan.sourceCoverage).some(source => source !== expectedSource) ||
        new Set(scan.matches.map(row=>row.symbolId)).size !== scan.matches.length ||
        scan.matches.some(m => known.get(m.symbolId)?.ticker !== m.ticker || m.provenance.mode !== 'demo' ||
          m.provenance.source !== expectedSource || m.provenance.symbolId !== m.symbolId || m.provenance.asOf !== m.lastDate ||
          Boolean(scan.asOf && m.lastDate > scan.asOf)))
        throw new ToolRejected('INVALID_DEMO_EVIDENCE', 'The scan result did not match the verified generated-data request.');
      const insufficientWarmup=scan.errors.filter(error=>error.code==='INSUFFICIENT_HISTORY').length;
      if (!scan.succeeded) return { tool, status:'unavailable', code:insufficientWarmup?'INSUFFICIENT_HISTORY':'NO_DEMO_COVERAGE',
        message:scan.universe.replaceAll('_',' ')+' · '+membership.notice+' No scores: 0 of ' + scan.requested + ' requested '+membership.kind+' were evaluated (' + scan.unavailable + ' unavailable, ' + scan.failed + ' failed).'
          + (scan.asOf?' Requested cutoff: ' + scan.asOf + '.':'')
          + (insufficientWarmup?' Generated history was too short for the requested indicators and full lookback.'
            :' No generated bars were usable at that cutoff. A zero-match conclusion would be misleading.'),
        evidence };
      const diagnostic = await scanNearMisses(prepared,scan,known,expectedSource,context.signal);
      const failures = scan.errors.flatMap(error=>{
        const ticker = known.get(error.symbolId)?.ticker;
        return ticker ? [{ticker,symbolId:error.symbolId,code:safeFailureCodes.has(error.code)?error.code:'EVALUATION_FAILED'}] : [];
      }).slice(0,MAX_FAILURE_DETAILS);
      return { tool, status:'ok', data:{ kind:'scan', jobId:job.id, universe:scan.universe, requested:scan.requested,
        strategy:structuredClone(prepared.payload.strategy), ...diagnostic, failures,
        truncated:scan.matches.length < scan.matched,deadline:{reached:false},
        evaluated:scan.succeeded, matched:scan.matched, unavailable:scan.unavailable, failed:scan.failed,
        earlierThanCutoff:scan.observationDates?.staleSymbols??0, insufficientWarmup, requestedCutoff:scan.asOf,
        totalDemoUniverse:prepared.totalDemoUniverse, symbolOffset:prepared.symbolOffset, membership,
        ...(fixture?{cache:{storage:fixture.sqlite?'sqlite' as const:'memory' as const,coverage:'generated-only' as const,stagedSymbols:fixture.symbolIds.filter(id=>ids.has(id)).length,
          fullBundledCatalog:prepared.payload.demoCache!.scope.fullCatalog===true,generatedOverlay:prepared.generatedOverlay}}:{}),
        rows:scan.matches.map(m=>({ticker:m.ticker,symbolId:m.symbolId,through:m.lastDate,generatedClose:m.lastClose,source:m.provenance.source,
          matchedRules:m.matchedRules.slice(0,MAX_MATCH_RULE_DETAILS).map((r,index)=>({
            ruleNumber:index+1,actualLeft:r.actualLeft,actualRight:r.actualRight,
            ...(r.matchedDate ? {matchedDate:r.matchedDate} : {}),
          }))})),
      }, evidence };
    }

    if (call.name !== 'market_backtest' || payload.kind !== 'backtest') throw new ToolRejected('UNSUPPORTED_TOOL','No backtest result was reported.');
    const result = parseBacktestResult(job.result);
    const start = result.bars[0].date, through = result.bars.at(-1)!.date;
    const actual = result.provenance as typeof payload.provenance | undefined;
    if (actual?.mode !== 'demo' || actual.source !== 'DETERMINISTIC_DEMO_V1' ||
        actual.checksum !== payload.provenance.checksum || actual.symbolId !== payload.strategy.universe.symbolId ||
        result.symbol.id !== payload.strategy.universe.symbolId ||
        canonicalStrategySignature(result.strategy) !== canonicalStrategySignature(payload.strategy) || start !== payload.provenance.evaluationRange.start ||
        through !== payload.provenance.evaluationRange.end ||
        result.metrics.initialCapital !== (call.args.initialCapital ?? 100000))
      throw new ToolRejected('INVALID_DEMO_EVIDENCE', 'The backtest result did not match the verified instrument and demo window.');
    const { status, reason, simulationsCount, medianMaxDrawdown } = result.robustness.monteCarlo;
    return { tool, status:'ok', data:{
      kind:'backtest', jobId:job.id, backtestId:result.backtestId, ticker:result.symbol.ticker, start, through,
      requestedRange:{start:call.args.start,end:call.args.end},bars:result.bars.length, warmupBars:payload.provenance.warmupBars, metrics:result.metrics, costs:result.costs,
      robustness:{ monteCarlo:{status, reason, simulationsCount, medianMaxDrawdown},
        trainTestSplit:result.robustness.trainTestSplit, sensitivityStatus:result.robustness.sensitivityHeatmap.status },
      ...(call.args.includeEquityCurve ? {equityCurve:result.equityCurve} : {}),
      ...(call.args.includeLedger ? {ledger:result.ledger ?? []} : {}),
    }, evidence:{...demoEvidence(through),warnings:[
      ...WARNINGS, ...(result.warnings ?? []).slice(0,10),
      ...(call.args.start && call.args.start !== start ? ['The requested start resolves to ' + start + ', the next available generated session.'] : []),
      ...(call.args.end && call.args.end !== through ? ['The requested end resolves to ' + through + ', the last available generated session.'] : []),
    ]} };
  } catch (error) {
    if (error instanceof ToolRejected) return fail(error.unavailable ? 'unavailable' : 'error', error.code, error.message);
    if (error instanceof JobError && error.code === 'IDEMPOTENCY_CONFLICT') return fail('error',error.code,'This request ID already belongs to different inputs. No second run was started.');
    if (error instanceof JobError && error.code === 'QUEUE_FULL') return fail('unavailable',error.code,'The local research queue is busy. No second run was started.');
    if (error instanceof MarketDataError && ['OUT_OF_COVERAGE','INVALID_RANGE','INVALID_DATE'].includes(error.code))
      return fail('error',error.code,'Choose a valid window covered by the generated data; no market data was fetched.');
    return fail('error','INVALID_LOCAL_RESULT','The local worker did not return a validated result. No prices, performance, or matches were reported.');
  }
}

export function describeJobTool(result: JobToolResult): string {
  if (result.status !== 'ok') return result.message;
  const value = result.data;
  if (value.kind === 'job_receipt') return 'The generated-data research job was accepted and is still ' + value.state + '. No result yet. Job ID: ' + value.jobId + '.';
  if (value.kind === 'scan') {
    const examples = value.rows.map(row => row.ticker + ' (' + row.through + ')').join(', ');
    const scoped = value.requested !== value.totalDemoUniverse ? ', a subset of the ' + value.totalDemoUniverse + '-symbol demo universe' : '';
    const label = value.cache ? (value.cache.fullBundledCatalog ? 'Full bundled-catalog check' : 'Cache-only scan') + (value.cache.storage==='sqlite'?' on SQLite generated fixtures':' on staged generated fixtures') : 'Generated-data scan';
    return value.universe.replaceAll('_',' ')+' · '+value.membership.notice+' '
      + label + ': ' + value.matched + ' matches among ' + value.evaluated + ' evaluated '+value.membership.kind+' (' + value.requested + ' requested' + scoped + '; ' + value.unavailable + ' unavailable, ' + value.failed + ' failed).'
      + (value.requestedCutoff ? ' Requested cutoff: ' + value.requestedCutoff + '.' : '')
      + (result.evidence?.asOf ? ' Latest generated session: ' + result.evidence.asOf + '.' : '')
      + (value.cache ? ' ' + value.earlierThanCutoff + ' evaluated instruments had an earlier session than the requested cutoff.' : '')
      + (value.insufficientWarmup ? ' ' + value.insufficientWarmup + ' had insufficient warm-up.' : '')
      + (examples ? ' Returned ' + value.rows.length + ' matching rows: ' + examples + '.' : '')
      + (value.nearMisses.length ? ' In ' + value.nearMissSamples + ' diagnostic checks, found ' + value.nearMisses.length
        + ' near misses (not matches): ' + value.nearMisses.map(row=>row.ticker+' ('+row.through+', rule '+row.failedRule.ruleNumber+')').join(', ') + '.' : '')
      + (value.cache ? ' Coverage was limited to staged fixtures' + (value.cache.generatedOverlay ? ' with a generated append, not NSE bhavcopy.' : '.') : '')
      + ' These are not observed market prices or trade signals.';
  }
  return 'Generated-data backtest for ' + value.ticker + ', ' + value.start + ' to ' + value.through + ': '
    + value.bars + ' sessions after ' + value.warmupBars + ' warm-up bars, ' + value.metrics.totalTrades + ' closed simulated trades, '
    + value.metrics.totalReturnPercent.toFixed(2) + '% simulated return and ' + value.metrics.maxDrawdownPercent.toFixed(2)
    + '% maximum drawdown. No orders were placed. Run ID: ' + value.backtestId + '.';
}
