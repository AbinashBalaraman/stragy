import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMarketToolCall } from '../../shared/contracts/market-tools';
import { filterSymbolsByUniverse, getSymbolByTicker } from '../../shared/data/symbols';
import { executeJobTool, describeJobTool, type JobToolCall } from '../../server/ai/marketJobTools';
import { runBacktest } from '../../server/backtest/engine';
import { scanUniverseAsync } from '../../server/backtest/scanner';
import { configureMarketProvider } from '../../server/data/marketSeries';
import { JobManager } from '../../server/jobs/manager';
import { executeScanPayload } from '../../server/jobs/scanExecutor';
import { defaultGeneratedCacheFixture, type StageGeneratedDemoCacheOptions } from '../../server/backtest/demoCacheSnapshot';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';

function parsed(name: JobToolCall['name'], args: unknown): JobToolCall {
  const value = parseMarketToolCall(name, args);
  if (!value.success || (value.data.name !== 'market_scan' && value.data.name !== 'market_backtest')) throw new Error('Test arguments invalid.');
  return value.data;
}
const backtestArgs = { template:'reliance_supertrend_ema_volume', ticker:'TCS', start:'2026-06-01',end:'2026-07-15',
  initialCapital:150_000, simulations:15, robustness:true, includeEquityCurve:true, includeLedger:true };
const backtest = () => parsed('market_backtest', backtestArgs);
// Offsets and shortlists address stocks, not the basket's benchmark.
const sample = filterSymbolsByUniverse('NIFTY_50').filter(s=>!s.ticker.startsWith('^')).slice(5, 8).map(s => s.id);
const scan = () => parsed('market_scan', {query:'RSI(14) above 0', universe:'NIFTY_50', date:'2026-07-15', symbolIds:sample, limit:2});

let jobs: JobManager;
const outbound = vi.fn();
beforeEach(() => {
  outbound.mockClear();
  configureMarketProvider({name:'SHOULD_NOT_BE_USED', load:outbound});
  jobs = new JobManager({maxQueue:2, maxMs:12_000, maxRetained:10,
    // Ordinary unit/test CI does not require a prebuilt worker. The same tests
    // can also cross the compiled worker boundary with the explicit env flag.
    ...(process.env.STRAGY_TEST_NATIVE_JOB_WORKER === '1' ? {} : {
      executor: async payload => {
        if (payload.kind === 'scan') return executeScanPayload(payload);
        if (payload.kind === 'market') throw new Error('Unexpected job.');
        return {...runBacktest(payload.strategy, payload.bars, payload.options), provenance:payload.provenance};
      },
    }),
  });
});
afterEach(async () => {
  await jobs.shutdown();
  configureMarketProvider();
  expect(outbound).not.toHaveBeenCalled();
});

describe('local generated-data market jobs',()=>{
  it('never treats the benchmark as a matched stock or a claim of official membership',async()=>{
    const r=await executeJobTool(parsed('market_scan',{query:'RSI(14) above 0',universe:'NIFTY_50',date:'2026-07-15',limit:100}),
      {demoEnabled:true,jobs,idempotencyKey:'entire-basket'});
    expect(r).toMatchObject({status:'ok',data:{kind:'scan',universe:'NIFTY_50',requested:84,evaluated:84,matched:84,
      totalDemoUniverse:84,membership:{verified:false,kind:'stocks',nominalCount:50}}});
    if(r.status!=='ok'||r.data.kind!=='scan')throw Error('Missing stock result');
    expect(r.data.rows[0].ticker).toBe('RELIANCE');
    expect(r.data.rows.some(x=>x.ticker.startsWith('^'))).toBe(false);
    expect(describeJobTool(r)).toContain('84 evaluated stocks');
    expect(describeJobTool(r)).toContain('Simulated basket of 84 stocks, not the 50 index constituents');
    expect(r.evidence?.warnings).toContain(r.data.membership.notice);
    expect(r.data.rows.every(x=>x.through===r.evidence?.asOf && x.source===r.evidence?.source)).toBe(true);
  });
  it('rejects an explicit index-as-stock shortlist, but accepts dedicated index requests',async()=>{
    const enqueue=vi.spyOn(jobs,'enqueue');
    const bench=getSymbolByTicker('^NSEI')!.id;
    const input={query:'RSI(14) above 0',date:'2026-07-15',symbolIds:[bench]};
    for(const universe of ['NIFTY_50','ALL']) {
      expect(await executeJobTool(parsed('market_scan',{...input,universe}),
        {demoEnabled:true,jobs,idempotencyKey:'bad-index-'+universe})).toMatchObject({status:'error',code:'INVALID_SCAN_SCOPE'});
    }
    expect(enqueue).not.toHaveBeenCalled();
    const indices=await executeJobTool(parsed('market_scan',{...input,universe:'POPULAR_INDICES'}),
      {demoEnabled:true,jobs,idempotencyKey:'indices-only'});
    expect(indices).toMatchObject({status:'ok',data:{requested:1,evaluated:1,matched:1,totalDemoUniverse:8,
      membership:{kind:'indices',verified:false},rows:[{ticker:'^NSEI'}]}});
    expect(describeJobTool(indices)).toContain('not observed index prices');
    expect(describeJobTool(indices)).not.toContain('evaluated stocks');
  });
  it('uses the allowlisted bounded shortlist, reports total matches separately from visible rows, and preserves cutoff evidence',async()=>{
    const r=await executeJobTool(scan(),{demoEnabled:true,jobs,idempotencyKey:'scan'});
    expect(r).toMatchObject({tool:'market_scan',status:'ok',evidence:{mode:'demo',source:'DETERMINISTIC_DEMO_V1',asOf:'2026-07-15'},
      data:{kind:'scan',requested:3,evaluated:3,matched:3}});
    if(r.status!=='ok'||r.data.kind!=='scan') throw new Error('Expected scanned summary.');
    expect(r.data.rows).toHaveLength(2);
    expect(r.data.rows.every(row=>sample.includes(row.symbolId)&&row.through==='2026-07-15')).toBe(true);
    expect(describeJobTool(r)).toContain('a subset of the');
    expect(describeJobTool(r)).toContain('not observed market prices');
  });
  it('retains the exact executable scan AST and safely rebinds the second visible match for an explicitly requested run',async()=>{
    const enqueue=vi.spyOn(jobs,'enqueue');
    const r=await executeJobTool(scan(),{demoEnabled:true,jobs,idempotencyKey:'handoff-scan'});
    if(r.status!=='ok'||r.data.kind!=='scan') throw new Error('Expected scanned summary.');
    const [input] = enqueue.mock.calls[0];
    if(input.kind!=='scan') throw new Error('Expected scan payload.');
    expect(r.data.strategy).toEqual(input.strategy);
    expect(r.data.strategy).not.toBe(input.strategy);
    expect(r.data.rows).toHaveLength(2);
    const row = r.data.rows[1];
    expect(row).toMatchObject({source:'DETERMINISTIC_DEMO_V1',through:'2026-07-15',
      matchedRules:[{ruleNumber:1,actualRight:0,matchedDate:'2026-07-15'}]});
    expect(r.data.nearMisses).toEqual([]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const next=await executeJobTool(parsed('market_backtest',{strategy:r.data.strategy,symbolId:row.symbolId,end:row.through,robustness:false}),
      {demoEnabled:true,jobs,idempotencyKey:'explicit-second-match'});
    const [payload] = enqueue.mock.calls[1];
    if(payload.kind!=='backtest') throw new Error('Expected backtest payload.');
    expect(payload.strategy).toMatchObject({rules:input.strategy.rules,indicators:input.strategy.indicators,
      risk:input.strategy.risk,costs:input.strategy.costs,universe:{ticker:row.ticker,symbolId:row.symbolId}});
    expect(next).toMatchObject({status:'ok',data:{kind:'backtest',ticker:row.ticker,through:row.through}});
  });

  it('returns bounded, non-matching diagnostics with the actual source/date and failed rule only',async()=>{
    const b=STRATEGY_TEMPLATES[0].strategy;
    const strategy={...b,description:'Local strategy text remains in the handoff AST.',
      indicators:[],rules:{entry:[
        {leftIndicator:'close',operator:'gt',rightValue:0},
        {leftIndicator:'volume',operator:'lt',rightValue:0},
      ],exit:[]}};
    const r=await executeJobTool(parsed('market_scan',{strategy,universe:'NIFTY_50',maxSymbols:24,date:'2026-07-15'}),
      {demoEnabled:true,jobs,idempotencyKey:'near-misses'});
    if(r.status!=='ok'||r.data.kind!=='scan') throw new Error('Expected scanned summary.');
    expect(r.data.matched).toBe(0);
    expect(r.data.rows).toEqual([]);
    expect(r.data.nearMissSamples).toBeGreaterThan(0);
    expect(r.data.nearMissSamples).toBeLessThanOrEqual(16);
    expect(r.data.nearMisses).toHaveLength(5);
    expect(r.data.nearMisses.every(row=>row.passedRules===1&&row.entryRules===2&&row.failedRule.ruleNumber===2
      && row.failedRule.actualRight===0 && row.through==='2026-07-15' && row.source==='DETERMINISTIC_DEMO_V1')).toBe(true);
    expect(r.data.failures).toEqual([]);
    expect(describeJobTool(r)).toContain('near misses (not matches)');
    expect(describeJobTool(r)).not.toContain(strategy.description);
  });

  it('refuses a worker row whose ticker or provenance identity does not match the displayed instrument',async()=>{
    const real=await executeScanPayload({kind:'scan',strategy:{...STRATEGY_TEMPLATES[0].strategy,indicators:[],
      rules:{entry:[{leftIndicator:'close',operator:'gt',rightValue:0}],exit:[]}},
      mode:'demo',universe:'NIFTY_50',limit:2,asOf:'2026-07-15',demoSymbolIds:sample});
    expect(real.matches).toHaveLength(2);
    const wrong={...real,matches:real.matches.map((m,i)=>i?m:{...m,ticker:'UNKNOWN_WORKER_DATA'})};
    const fake={enqueue:()=>({id:'test-only',status:'queued' as const}),get:()=>({id:'test-only',status:'succeeded' as const,result:wrong})};
    await expect(executeJobTool(scan(),{demoEnabled:true,jobs:fake,idempotencyKey:'worker-identity-spoof'}))
      .resolves.toMatchObject({status:'error',code:'INVALID_DEMO_EVIDENCE'});
  });

  it('evaluates the paginated instrument slice rather than treating symbolOffset as a match offset',async()=>{
    const call=parsed('market_scan',{query:'RSI(14) above 0',universe:'NIFTY_50',symbolOffset:5,maxSymbols:3,limit:3});
    const r=await executeJobTool(call,{demoEnabled:true,jobs,idempotencyKey:'scan-slice'});
    if(r.status!=='ok'||r.data.kind!=='scan') throw new Error('Expected scanned summary.');
    expect(r.data.symbolOffset).toBe(5);
    expect(r.data.rows.map(x=>x.symbolId)).toEqual([...sample].sort((a,b)=>a-b));
  });
  it('honors the requested simulation instrument, window, capital, warmup, robustness, and optional detail outputs',async()=>{
    const r=await executeJobTool(backtest(),{demoEnabled:true,jobs,idempotencyKey:'backtest'});
    expect(r).toMatchObject({tool:'market_backtest',status:'ok',evidence:{mode:'demo',source:'DETERMINISTIC_DEMO_V1',asOf:'2026-07-15'},
      data:{kind:'backtest',ticker:'TCS',start:'2026-06-01',through:'2026-07-15',metrics:{initialCapital:150000}}});
    if(r.status!=='ok'||r.data.kind!=='backtest') throw new Error('Expected backtest summary.');
    expect(r.data.warmupBars).toBeGreaterThan(0);
    expect(r.data.equityCurve).toHaveLength(r.data.bars);
    expect(r.data.ledger).toBeDefined();
    expect(r.data.robustness.monteCarlo.simulationsCount).toBe(r.data.robustness.monteCarlo.status==='available'?15:0);
    expect(describeJobTool(r)).toContain('No orders were placed.');
    const lean=await executeJobTool(parsed('market_backtest',{...backtestArgs,includeEquityCurve:false,includeLedger:false}),{demoEnabled:true,jobs,idempotencyKey:'lean'});
    expect(lean.status).toBe('ok');
    if(lean.status!=='ok') throw new Error('Expected lean result.');
    expect(lean.data).not.toHaveProperty('equityCurve');
    expect(lean.data).not.toHaveProperty('ledger');
  });
  it('deduplicates a repeated logical action and rejects reuse of the same request ID with different inputs',async()=>{
    const context={demoEnabled:true,jobs,idempotencyKey:'once'};
    const [a,b]=await Promise.all([executeJobTool(backtest(),context),executeJobTool(backtest(),context)]);
    if(a.status!=='ok'||b.status!=='ok'||a.data.kind!=='backtest'||b.data.kind!=='backtest') throw new Error('Expected re-used completed backtest.');
    expect(a.data.jobId).toBe(b.data.jobId);
    expect(a.data.backtestId).toBe(b.data.backtestId);
    expect(await executeJobTool(scan(),context)).toMatchObject({status:'error',code:'IDEMPOTENCY_CONFLICT'});
  });
  it('keeps unfinished receipts distinct from validated results',async()=>{
    const receipt=await executeJobTool(backtest(),{demoEnabled:true,jobs,idempotencyKey:'pending',waitMs:0});
    expect(receipt).toMatchObject({status:'ok',data:{kind:'job_receipt'}});
    expect(describeJobTool(receipt)).toContain('No result yet');
  });
  it('rejects missing trusted enablement, unsupported cache overlays, fuzzy rules, conflicting symbols, and missing IDs before queueing',async()=>{
    const enqueue=vi.spyOn(jobs,'enqueue'), flags={demoEnabled:true,jobs,idempotencyKey:'checks'};
    expect(await executeJobTool(backtest(),{...flags,demoEnabled:false})).toMatchObject({status:'unavailable',code:'PRIVATE_DEMO_REQUIRED'});
    expect(await executeJobTool(backtest(),{...flags,idempotencyKey:undefined})).toMatchObject({status:'error',code:'REQUEST_ID_REQUIRED'});
    expect(await executeJobTool(parsed('market_scan',{query:'RSI above 60',universe:'NSE',cacheOnly:true,fullCatalog:true,bhavcopyOverlay:true}),flags)).toMatchObject({status:'unavailable',code:'OBSERVED_SCAN_UNAVAILABLE'});
    expect(await executeJobTool(parsed('market_scan',{query:'RSI above 60 and unusual volume'}),flags)).toMatchObject({status:'error',code:'UNSUPPORTED_QUERY'});
    expect(parseMarketToolCall('market_backtest',{...backtestArgs,symbolId:getSymbolByTicker('RELIANCE')!.id})).toMatchObject({success:false,error:{code:'INVALID_TOOL_ARGUMENTS'}});
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('rejects a supplied demo shortlist in observed worker mode before provider loading',async()=>{
    const template=(await import('../../shared/strategy/templates')).STRATEGY_TEMPLATES[0].strategy;
    await expect(scanUniverseAsync(template,'NIFTY_50',{mode:'real',demoSymbolIds:sample})).rejects.toMatchObject({code:'INVALID_DEMO_SCOPE'});
  });
});

describe('cached generated scan modes through market_scan',()=>{
  const catalog=filterSymbolsByUniverse('NSE');
  const cachedIds=catalog.slice(0,4).map(s=>s.id);
  const fixtures: StageGeneratedDemoCacheOptions = {baseThrough:'2026-07-14',symbolIds:cachedIds,
    overlay:{generatedSession:'2026-07-15',symbolIds:cachedIds.slice(0,1)}};
  const query={query:'RSI(14) above 0',universe:'NSE',cacheOnly:true};

  it('applies stock-only scope in the cache worker before accounting for missing names',async()=>{
    const fixture={baseThrough:'2026-07-14',symbolIds:[getSymbolByTicker('^NSEI')!.id,...cachedIds]};
    const r=await executeJobTool(parsed('market_scan',{...query,universe:'ALL',fullCatalog:true,maxSymbols:2500,limit:4}),
      {demoEnabled:true,demoCache:fixture,jobs,idempotencyKey:'cache-all-stocks'});
    expect(r).toMatchObject({status:'ok',data:{kind:'scan',membership:{kind:'stocks',verified:false},requested:2081,totalDemoUniverse:2081,
      evaluated:4,matched:4,unavailable:2077,cache:{fullBundledCatalog:true,stagedSymbols:4}}});
    if(r.status!=='ok'||r.data.kind!=='scan')throw Error('Missing cache result');
    expect(r.data.rows.map(x=>x.symbolId)).toEqual(cachedIds);
    const window=await executeJobTool(parsed('market_scan',{...query,universe:'NIFTY_50',symbolOffset:1,maxSymbols:2}),
      {demoEnabled:true,demoCache:fixture,jobs,idempotencyKey:'cache-stock-offset'});
    if(window.status!=='ok'||window.data.kind!=='scan')throw Error('Missing cache page');
    expect(window.data.rows.map(x=>x.symbolId)).toEqual(cachedIds.slice(1,3));
    const indices=await executeJobTool(parsed('market_scan',{...query,universe:'POPULAR_INDICES'}),
      {demoEnabled:true,demoCache:fixture,jobs,idempotencyKey:'cache-index-only'});
    expect(indices).toMatchObject({status:'ok',data:{requested:8,evaluated:1,matched:1,cache:{stagedSymbols:1},rows:[{ticker:'^NSEI'}]}});
  });
  it('returns complete bundled membership accounting without claiming all names were evaluated',async()=>{
    const result=await executeJobTool(parsed('market_scan',{...query,fullCatalog:true,maxSymbols:2500,limit:2}),
      {demoEnabled:true,demoCache:fixtures,jobs,idempotencyKey:'cache-catalog'});
    expect(result).toMatchObject({status:'ok',data:{kind:'scan',cache:{coverage:'generated-only',stagedSymbols:4,fullBundledCatalog:true,generatedOverlay:false},
      requested:catalog.length,evaluated:4,matched:4,unavailable:catalog.length-4},evidence:{mode:'demo',asOf:'2026-07-14',source:'DETERMINISTIC_DEMO_V1'}});
    expect(describeJobTool(result)).toContain('Full bundled-catalog check');
    expect(describeJobTool(result)).not.toContain('live');
  });
  it('only analyzes staged near misses and reports uncovered rows without invented dates',async()=>{
    const base=STRATEGY_TEMPLATES[0].strategy;
    const strategy={...base,indicators:[],rules:{entry:[
      {leftIndicator:'close',operator:'gt',rightValue:0},
      {leftIndicator:'close',operator:'lt',rightValue:0},
    ],exit:[]}};
    const r=await executeJobTool(parsed('market_scan',{strategy,universe:'NSE',cacheOnly:true,bhavcopyOverlay:true,
      symbolIds:cachedIds.slice(0,2)}),{demoEnabled:true,demoCache:fixtures,jobs,idempotencyKey:'fixture-near-only'});
    if(r.status!=='ok'||r.data.kind!=='scan') throw new Error('Expected scanned summary.');
    expect(r.data.rows).toEqual([]);
    expect(r.data.nearMissSamples).toBe(1);
    expect(r.data.nearMisses).toMatchObject([{symbolId:cachedIds[0],source:'DETERMINISTIC_DEMO_V1_STAGED_OVERLAY',through:'2026-07-15',failedRule:{ruleNumber:2}}]);
    expect(r.data.failures).toMatchObject([{symbolId:cachedIds[1],code:'OUT_OF_COVERAGE'}]);
    expect(r.data.failures[0]).not.toHaveProperty('through');
    expect(r.data.failures[0]).not.toHaveProperty('message');
  });
  it('marks uncovered overlay entries unavailable, with a separate generated append source',async()=>{
    const result=await executeJobTool(parsed('market_scan',{...query,symbolIds:cachedIds.slice(0,2),bhavcopyOverlay:true}),
      {demoEnabled:true,demoCache:fixtures,jobs,idempotencyKey:'cache-overlay'});
    expect(result).toMatchObject({status:'ok',data:{kind:'scan',cache:{generatedOverlay:true,fullBundledCatalog:false},requested:2,evaluated:1,matched:1,unavailable:1,
      rows:[{symbolId:cachedIds[0],through:'2026-07-15'}]},evidence:{mode:'demo',asOf:'2026-07-15',source:'DETERMINISTIC_DEMO_V1_STAGED_OVERLAY'}});
    expect(describeJobTool(result)).toContain('not NSE bhavcopy');
    const prior=await executeJobTool(parsed('market_scan',{...query,symbolIds:cachedIds.slice(0,2),bhavcopyOverlay:true,date:'2026-07-14'}),
      {demoEnabled:true,demoCache:fixtures,jobs,idempotencyKey:'cache-overlay-prior'});
    expect(prior).toMatchObject({status:'ok',data:{cache:{generatedOverlay:false},requested:2,evaluated:2,unavailable:0},evidence:{asOf:'2026-07-14',source:'DETERMINISTIC_DEMO_V1'}});
  });
  it('returns explicit unavailable for a completely missing staged subset, not a successful zero-match claim',async()=>{
    const result=await executeJobTool(parsed('market_scan',{...query,symbolIds:[catalog[15].id]}),
      {demoEnabled:true,demoCache:fixtures,jobs,idempotencyKey:'cache-no-coverage'});
    expect(result).toMatchObject({status:'unavailable',code:'NO_DEMO_COVERAGE'});
    expect(describeJobTool(result)).toContain('zero-match conclusion would be misleading');
  });
  it('does not queue provider refresh, observed-mode, or unstaged overlay jobs',async()=>{
    const enqueue=vi.spyOn(jobs,'enqueue');
    const opts={demoEnabled:true,demoCache:fixtures,jobs,idempotencyKey:'cache-deny'};
    expect(await executeJobTool(parsed('market_scan',{query:'RSI above 0',universe:'NSE',symbolIds:cachedIds,refreshSymbols:true}),opts))
      .toMatchObject({status:'unavailable',code:'PROVIDER_REFRESH_UNAVAILABLE'});
    expect(await executeJobTool(parsed('market_scan',{...query,bhavcopyOverlay:true}),{...opts,demoEnabled:false}))
      .toMatchObject({status:'unavailable',code:'PRIVATE_DEMO_REQUIRED'});
    const withoutOverlay={...fixtures,overlay:undefined};
    expect(await executeJobTool(parsed('market_scan',{...query,bhavcopyOverlay:true}),{...opts,demoCache:withoutOverlay}))
      .toMatchObject({status:'unavailable',code:'OBSERVED_SCAN_UNAVAILABLE'});
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('discloses a prior generated session rather than fabricating the requested date',async()=>{
    const fridayThrough={baseThrough:'2026-07-20',symbolIds:cachedIds};
    const result=await executeJobTool(parsed('market_scan',{...query,symbolIds:cachedIds.slice(0,1),date:'2026-07-18'}),
      {demoEnabled:true,demoCache:fridayThrough,jobs,idempotencyKey:'cache-prior-session'});
    expect(result).toMatchObject({status:'ok',data:{requestedCutoff:'2026-07-18',earlierThanCutoff:1,evaluated:1},
      evidence:{asOf:'2026-07-17',source:'DETERMINISTIC_DEMO_V1'}});
    expect(describeJobTool(result)).toContain('earlier session than the requested cutoff');
  });
  it('does not decide a match when the RSI and full lookback cannot be warmed up within the snapshot',async()=>{
    const result=await executeJobTool(parsed('market_scan',{...query,query:'RSI(60) above 0',symbolIds:cachedIds.slice(0,1),date:'2024-02-15'}),
      {demoEnabled:true,demoCache:fixtures,jobs,idempotencyKey:'cache-warmup'});
    expect(result).toMatchObject({status:'unavailable',code:'INSUFFICIENT_HISTORY'});
    expect(describeJobTool(result)).toContain('No scores: 0 of 1');
    expect(describeJobTool(result)).toContain('full lookback');
  });
  it('does not substitute partial scores when the worker exhausts its budget',async()=>{
    const timedOut={enqueue:()=>({id:'fixture',status:'queued'}),get:()=>({id:'fixture',status:'failed',error:{code:'JOB_TIMEOUT'}})};
    const result=await executeJobTool(parsed('market_scan',{...query}),{demoEnabled:true,demoCache:fixtures,jobs:timedOut,idempotencyKey:'cache-timeout'});
    expect(result).toMatchObject({status:'unavailable',code:'JOB_BUDGET_EXHAUSTED'});
    expect(describeJobTool(result)).toContain('No result or partial scores are available');
  });
  it('runs the application-owned reference fixture, without allowing tool arguments to populate it',async()=>{
    const recipe=defaultGeneratedCacheFixture();
    const fallback=await executeJobTool(parsed('market_scan',{...query,fullCatalog:true,bhavcopyOverlay:true,limit:3}),
      {demoEnabled:true,demoCache:recipe,jobs,idempotencyKey:'reference-cache'});
    expect(fallback).toMatchObject({status:'ok',data:{cache:{generatedOverlay:true,fullBundledCatalog:true},requested:catalog.length},
      evidence:{asOf:'2026-09-30',source:'DETERMINISTIC_DEMO_V1_STAGED_OVERLAY'}});
    expect(parseMarketToolCall('market_scan',{...query,fullCatalog:true,bhavcopyOverlay:true,fixture:recipe}))
      .toMatchObject({success:false,error:{code:'INVALID_TOOL_ARGUMENTS'}});
  });
});

describe('job guardrails and rule parser integration',()=>{
  it('refuses an explicit start that would discard required warm-up before the first decision', async()=>{
    const enqueue=vi.spyOn(jobs,'enqueue');
    const result=await executeJobTool(parsed('market_backtest',{...backtestArgs,start:'2024-01-02'}),{demoEnabled:true,jobs,idempotencyKey:'warmup'});
    expect(result).toMatchObject({status:'error',code:'INSUFFICIENT_HISTORY'});
    expect(enqueue).not.toHaveBeenCalled();
  });
  it.each(['EMA(20) crosses above SMA(50)','volume above its 20-day average','rsi_trendline_breakout_recent'])('allows the exact parsed rule in a bounded scan: %s', async query=>{
    const result=await executeJobTool(parsed('market_scan',{query,universe:'NIFTY_50',symbolIds:sample}),{demoEnabled:true,jobs,idempotencyKey:'parsed'});
    expect(result).toMatchObject({status:'ok',data:{evaluated:sample.length,deadline:{reached:false}}});
  });
});
