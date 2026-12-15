import { IndicatorV2Schema, legacyOutputNames } from '../../shared/strategy/registry';
import type { GeneratedDemoCacheSnapshot } from './demoCacheSnapshot';
import { StrategyAST, SymbolMeta } from '../../shared/strategy/types';
import { filterSymbolsByUniverse, MarketUniverseType, normalizeUniverseId, UNIVERSE_OPTIONS } from '../data/symbols';
import { getMarketSeries,recordRetryDeadline,loadMarketSeries,MarketSeries,LoadMarketOptions,MarketDataError } from '../data/marketSeries';
import { resolveObservedUniverse, forEachMarketSymbol, type ObservedUniverse } from '../data/observedUniverse';
import { prefetchDailyCaches } from '../data/dailyCache';
import { loadNseBhavcopyContext, bhavcopySeriesForSymbol } from '../data/bhavcopySnapshot';
import { getDataMode } from '../data/marketSeries';
import { calculateAllIndicators, minimumResearchEntryBars } from './indicators';
import { evaluateRuleSet } from './engine';
import { evaluateConditionMatch } from './rules';
export interface ScanMatchResult{symbolId:number;ticker:string;name:string;sector:string;lastDate:string;lastClose:number;changePercent:number;matchedRules:{rule:string;actualLeft:number;actualRight:number;matchedIndex?:number;matchedDate?:string;currentActualLeft?:number;currentActualRight?:number}[];indicatorValues:Record<string,number>;provenance:MarketSeries['provenance'];}
export interface UniverseScanResponse{retryAt?:number;mode:'demo'|'real';universe:string;scanned:number;matched:number;scannedAt:string;dataSource:string;matches:ScanMatchResult[];requested:number;attempted:number;succeeded:number;unavailable:number;failed:number;asOf?:string;offset:number;limit:number;errors:{symbolId:number;code:string;message:string;ticker?:string}[];sourceCoverage:Record<string,number>;warnings:string[];observationDates?:{earliest:string;latest:string;staleSymbols:number};membership?:Omit<ObservedUniverse,'symbols'>;status?:'complete'|'partial'|'unavailable';}
export interface ScanOptions extends LoadMarketOptions{offset?:number;limit?:number;demoSymbolIds?:number[];}
function universe(name:string):SymbolMeta[]{const normalized=normalizeUniverseId(name);if(!UNIVERSE_OPTIONS.some(u=>u.id===normalized))throw new MarketDataError('INVALID_UNIVERSE','Unknown universe');return filterSymbolsByUniverse(normalized as MarketUniverseType).map(s=>({...s}));}
function initialize(name:string,symbols:SymbolMeta[],o:ScanOptions):UniverseScanResponse{const limit=o.limit??35,offset=o.offset??0;if(!Number.isInteger(limit)||limit<1||limit>500||!Number.isInteger(offset)||offset<0)throw new Error('Invalid pagination');return{mode:o.mode??getDataMode(),universe:name,scanned:0,matched:0,scannedAt:new Date().toISOString(),dataSource:'PROVENANCE_PER_SYMBOL',matches:[],requested:symbols.length,attempted:0,succeeded:0,unavailable:0,failed:0,asOf:o.asOf,offset,limit,errors:[],sourceCoverage:{},warnings:['Current membership survivorship bias','Partial coverage; no live streaming','Licensing and provider entitlement unverified']};}
function evaluate(sym:SymbolMeta,d:MarketSeries,strategy:StrategyAST,r:UniverseScanResponse,requiredBars:number):void{const bars=d.bars;if(bars.length<requiredBars)throw new MarketDataError('INSUFFICIENT_HISTORY','At least '+requiredBars+' bars required');const series=calculateAllIndicators(bars,strategy.indicators);const i=bars.length-1;const last=bars[i];r.succeeded++;const dates=r.observationDates??{earliest:last.date,latest:last.date,staleSymbols:0};dates.earliest=dates.earliest<last.date?dates.earliest:last.date;dates.latest=dates.latest>last.date?dates.latest:last.date;if(d.provenance.freshness.startsWith('stale'))dates.staleSymbols++;r.observationDates=dates;r.sourceCoverage[d.provenance.source]=(r.sourceCoverage[d.provenance.source]||0)+1;if(!evaluateRuleSet(strategy.rules.entry,i,series))return;r.matched++;const indicatorValues:Record<string,number>={};for(const ind of strategy.indicators){const v=series[ind.id]?.[i];if(typeof v==='number'&&Number.isFinite(v))indicatorValues[ind.id]=v;}r.matches.push({symbolId:sym.id,ticker:sym.ticker,name:sym.name,sector:sym.sector,lastDate:last.date,lastClose:last.close,changePercent:(last.close/bars[i-1].close-1)*100,matchedRules:strategy.rules.entry.map(x=>{const diagnostic=evaluateConditionMatch(x,i,series,bars);const at=diagnostic.mostRecentMatchingIndex??i;return {rule:x.leftIndicator+' '+x.operator+' '+(x.rightIndicator??x.rightValue),actualLeft:x.leftValue??series[x.leftIndicator]?.[at]??NaN,actualRight:x.rightIndicator?series[x.rightIndicator]?.[at]??NaN:x.rightValue??NaN,matchedIndex:diagnostic.mostRecentMatchingIndex,matchedDate:diagnostic.mostRecentMatchingDate,currentActualLeft:x.leftValue??series[x.leftIndicator]?.[i]??NaN,currentActualRight:x.rightIndicator?series[x.rightIndicator]?.[i]??NaN:x.rightValue??NaN};}),indicatorValues,provenance:d.provenance});}
function error(sym:SymbolMeta,e:unknown,r:UniverseScanResponse):void{recordRetryDeadline(r, e);const code=e instanceof MarketDataError?e.code:'EVALUATION_FAILED';if(['PROVIDER_UNAVAILABLE','OUT_OF_COVERAGE','INSUFFICIENT_HISTORY','PROVIDER_BUSY','IDENTITY_UNVERIFIED','PROVIDER_HTTP'].includes(code))r.unavailable++;else r.failed++;r.errors.push({symbolId:sym.id,code,message:e instanceof Error?e.message:'Scan failed'});}
function validateStrategy(s:StrategyAST):void{if(!s||!Array.isArray(s.indicators)||!Array.isArray(s.rules?.entry))throw new Error('Invalid strategy');}
export function scanUniverse(strategy:StrategyAST,name='nifty50',limit=35,o:ScanOptions={}):UniverseScanResponse{validateStrategy(strategy);const requiredBars=Math.max(30,minimumResearchEntryBars(strategy));const symbols=universe(name);const r=initialize(name,symbols,{...o,limit});for(const sym of symbols){r.attempted++;try{evaluate(sym,getMarketSeries(sym.id,o),strategy,r,requiredBars);}catch(e){error(sym,e,r);}}r.scanned=r.attempted;r.matches=r.matches.slice(r.offset,r.offset+r.limit);return r;}
export async function scanUniverseAsync(strategy:StrategyAST,name='nifty50',o:ScanOptions={}):Promise<UniverseScanResponse>{
 validateStrategy(strategy);const requiredBars=o.demoSymbolIds ? minimumToolHistory(strategy) : Math.max(30,minimumResearchEntryBars(strategy));const real=(o.mode??getDataMode())==='real';
 const universeId=normalizeUniverseId(name);
 if(o.demoSymbolIds&&(real||o.demoSymbolIds.length<1||o.demoSymbolIds.length>200||new Set(o.demoSymbolIds).size!==o.demoSymbolIds.length))throw new MarketDataError('INVALID_DEMO_SCOPE','A shortlist is available only in demo mode, with 1–200 distinct instruments.');
 const membership=real?await resolveObservedUniverse(universeId):undefined;
 const all=membership?.symbols??universe(universeId);
 const shortlist=o.demoSymbolIds&&new Set(o.demoSymbolIds);
 const symbols=shortlist?all.filter(s=>shortlist.has(s.id)):all;
 if(shortlist&&symbols.length!==shortlist.size)throw new MarketDataError('INVALID_DEMO_SCOPE','The shortlist contains unknown or out-of-universe instruments.');
 if(symbols.length>2500)throw new MarketDataError('SCAN_BUDGET_EXCEEDED','Universe exceeds scan budget');
 const r=initialize(universeId,symbols,o);
 if(shortlist)r.warnings=['Generated demo bars only, not observed prices. Coverage refers to the requested subset, not the whole exchange.'];
 if(membership){const {symbols:_,...metadata}=membership;r.membership=metadata;r.requested=membership.requested;r.warnings=[...membership.warnings,'Public delayed/end-of-day observations, not live streaming'];for(const missing of membership.unmapped){r.unavailable++;r.errors.push({symbolId:0,ticker:missing.ticker,code:'IDENTITY_UNVERIFIED',message:missing.reason});}}
 if(real&&universeId==='NSE'&&!shortlist){
  let context;
  try{context=await loadNseBhavcopyContext(o.asOf);}catch(error){if(error instanceof MarketDataError)throw error;throw new MarketDataError('BHAVCOPY_UNAVAILABLE',error instanceof Error?error.message:'NSE bhavcopy history unavailable.');}
  r.asOf=context.effectiveAsOf;r.dataSource=context.overlayDates.length?'NSE_BHAVCOPY_OVERLAY':'NSE_BHAVCOPY';
  r.warnings.push(...context.warnings,'NSE universe uses the configured 2,051-ticker catalog with official NSE bhavcopy history; symbols without mapped history or current bars are counted unavailable.','NSE bhavcopy history is approximately split/bonus-adjusted from observed price/volume; not exchange-certified and not dividend-adjusted.');
  const wideRequired=Math.max(30,minimumToolHistory(strategy));
  for(const sym of symbols){r.attempted++;try{const series=bhavcopySeriesForSymbol(context,sym);evaluate(sym,series,strategy,r,wideRequired);}catch(e){error(sym,e,r);}}
 }else{
  const providerName=process.env.MARKET_PROVIDER;
  if(real&&(providerName==='angel'||providerName==='fyers')&&symbols.length){try{await prefetchDailyCaches(providerName,symbols);}catch{/* optimization only; individual reads fail closed */}}
  await forEachMarketSymbol(symbols,async sym=>{r.attempted++;try{evaluate(sym,await loadMarketSeries(sym.id,o),strategy,r,requiredBars);}catch(e){error(sym,e,r);}});
 }
 if(r.observationDates&&r.observationDates.earliest!==r.observationDates.latest)r.warnings.push('Latest observed dates vary across symbols: '+r.observationDates.earliest+' through '+r.observationDates.latest);r.scanned=r.attempted;r.status=r.succeeded===0?'unavailable':r.succeeded===r.requested?'complete':'partial';if(!r.succeeded)r.warnings.push('No usable datasets; zero matches does not establish that no symbols meet the rules');r.matches.sort((a,b)=>a.symbolId-b.symbolId);r.matches=r.matches.slice(r.offset,r.offset+r.limit);return r;
}

export interface GeneratedCacheScanScope {
  universe: string;
  /** Internal generated stock tool scope only. Filter before applying offsets. */
  stocksOnly?: true;
  asOf?: string;
  symbolIds?: number[];
  symbolOffset?: number;
  maxSymbols?: number;
  fullCatalog?: boolean;
  overlay?: boolean;
  rows?: number;
}

/** Existing indicators' first usable bar plus the complete requested lookback.
 * Additional curated research indicators share scanner's own warmup validation. */
export function minimumToolHistory(strategy: StrategyAST, backtest = false) {
  const minimum = new Map<string, number>();
  for (const raw of strategy.indicators) {
    const indicator = IndicatorV2Schema.parse(raw);
    const refs = Object.keys(legacyOutputNames(indicator));
    if (indicator.type === 'MACD') {
      const line = Math.max(indicator.params.fastPeriod,indicator.params.slowPeriod);
      for (const ref of refs) minimum.set(ref, /_(?:signal|hist|histogram)$/.test(ref)
        ? line+indicator.params.signalPeriod-1 : line);
    } else if (indicator.type === 'RSI') {
      for (const ref of refs) minimum.set(ref,indicator.params.period+1);
    } else if ('period' in indicator.params && Number.isSafeInteger(indicator.params.period)) {
      for (const ref of refs) minimum.set(ref,indicator.params.period as number);
    }
  }
  const entry = strategy.rules.entry;
  const checkedRules = backtest ? [...entry, ...strategy.rules.exit] : entry;
  const research = minimumResearchEntryBars({...strategy,rules:{...strategy.rules,entry:checkedRules}});
  const risk = backtest ? Math.max(1,...[strategy.risk.stopLoss, strategy.risk.trailingStop].map(stop =>
    stop?.type === 'atr' ? stop.atrPeriod ?? 14 : 1)) : 1;
  return Math.max(backtest ? 1 : 30,risk,research,...checkedRules.map(rule=>Math.max(
    rule.leftValue===undefined ? minimum.get(rule.leftIndicator) ?? 1 : 1,
    rule.rightIndicator ? minimum.get(rule.rightIndicator) ?? 1 : 1,
  )+(rule.lookback?.bars??0)+(rule.operator==='crossesAbove'||rule.operator==='crossesBelow'?1:0)));
}

/** A fixture-only cache scan. No provider fallback, HTTP request or write path. */
export function scanStagedGeneratedDemo(strategy: StrategyAST, snapshot: GeneratedDemoCacheSnapshot, scope: GeneratedCacheScanScope) {
  validateStrategy(strategy);
  const all=universe(scope.universe)
    .filter(symbol=>!scope.stocksOnly||!symbol.ticker.startsWith('^')).sort((a,b)=>a.id-b.id);
  const id=scope.universe.toUpperCase();
  if(scope.fullCatalog&&(id!=='NSE'&&id!=='ALL'||scope.symbolIds!==undefined||(scope.symbolOffset??0)!==0))
    throw new MarketDataError('INVALID_DEMO_SCOPE','A full bundled-catalog report needs NSE or ALL without shortening the selected instrument list.');
  const limit=scope.rows??30, max=scope.maxSymbols??(scope.fullCatalog?2500:200), offset=scope.symbolOffset??0;
  if(!Number.isSafeInteger(max)||max<1||max>(scope.fullCatalog?2500:200)||!Number.isSafeInteger(offset)||offset<0||offset>2500)
    throw new MarketDataError('INVALID_DEMO_SCOPE','Requested scope exceeds the local fixture budget.');
  if(scope.symbolIds&&(!scope.symbolIds.length||scope.symbolIds.length>50||new Set(scope.symbolIds).size!==scope.symbolIds.length||offset>0))
    throw new MarketDataError('INVALID_DEMO_SCOPE','A shortlist must contain 1–50 distinct IDs without an offset.');
  const available=scope.symbolIds?all.filter(symbol=>scope.symbolIds!.includes(symbol.id)):all;
  if(scope.symbolIds&&available.length!==scope.symbolIds.length)
    throw new MarketDataError('INVALID_DEMO_SCOPE','A shortlist includes unknown or out-of-universe names.');
  if(scope.fullCatalog&&available.length>max)
    throw new MarketDataError('INVALID_DEMO_SCOPE','Requested full bundled catalog exceeds this report budget. Use a smaller universe, or increase the local bound within 2500.');
  const selection=available.slice(offset,offset+max);
  if(!selection.length)throw new MarketDataError('INVALID_DEMO_SCOPE','The requested scope contains no bundled names.');
  const asOf=scope.asOf??(scope.overlay?snapshot.overlayThrough:snapshot.baseThrough);
  const r=initialize(scope.universe,selection,{mode:'demo',limit,asOf});
  r.warnings=['Coverage is for the bundled illustration catalog, not official exchange membership.',
    'Cache-only staged generated fixtures; no missing data is fetched or substituted.'];
  if(scope.overlay)r.warnings.push('Any append is a staged generated fixture, not NSE bhavcopy or an adjustment estimate.');
  const warmup=minimumToolHistory(strategy);
  for(const sym of selection){
    r.attempted++;
    try{
      const series=snapshot.read(sym.id,{asOf,overlay:scope.overlay});
      if(!series)throw new MarketDataError('OUT_OF_COVERAGE','No staged generated bars for this instrument and cutoff.');
      if(series.provenance.mode!=='demo'||series.provenance.symbolId!==sym.id||
          !['DETERMINISTIC_DEMO_V1','DETERMINISTIC_DEMO_V1_STAGED_OVERLAY'].includes(series.provenance.source))
        throw new MarketDataError('INVALID_DEMO_SCOPE','Only staged generated data for the requested instrument is accepted.');
      if(series.bars.length<warmup)
        throw new MarketDataError('INSUFFICIENT_HISTORY','Insufficient staged generated bars for the requested indicators and full lookback.');
      evaluate(sym,series,strategy,r,warmup);
    }catch(e){error(sym,e,r);}
  }
  r.scanned=r.attempted;
  r.status=r.succeeded===0?'unavailable':r.succeeded===r.requested?'complete':'partial';
  if(!r.succeeded)r.warnings.push('Zero usable datasets does not establish zero matching instruments.');
  r.matches=r.matches.slice(0,r.limit);
  return { result:r, membership:{bundled:all.length, selected:selection.length, stagedTotal:snapshot.size,
    requestedFullCatalog:scope.fullCatalog===true, ...(scope.overlay?{overlayCutoff:snapshot.overlayThrough}:{})} };
}
