import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseScanResult } from '../../shared/contracts/scanner-results';
import { filterSymbolsByUniverse } from '../../shared/data/symbols';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import { repairStrategyAST } from '../../shared/strategy/schema';
import { stageGeneratedDemoCache } from '../../server/backtest/demoCacheSnapshot';
import { scanStagedGeneratedDemo } from '../../server/backtest/scanner';
import { configureMarketProvider } from '../../server/data/marketSeries';

const provider = vi.fn();
const all=filterSymbolsByUniverse('NSE').map(s=>s.id), ids=all.slice(0,4);
const day='2026-07-14', next='2026-07-15';
const rule=repairStrategyAST({...STRATEGY_TEMPLATES[0].strategy,indicators:[],rules:{entry:[{leftIndicator:'close',operator:'gt',rightValue:0}],exit:[]}});
beforeEach(()=>{provider.mockClear();configureMarketProvider({name:'MUST_NOT_BE_USED',load:provider});});
afterEach(()=>{configureMarketProvider();expect(provider).not.toHaveBeenCalled();});

describe('staged generated cache scan',()=>{
  it('reports full bundled NSE catalog scope and partial coverage without fetching missing rows',()=>{
    const cache=stageGeneratedDemoCache({baseThrough:day,symbolIds:ids});
    const {result,membership}=scanStagedGeneratedDemo(rule,cache,{universe:'NSE',fullCatalog:true,rows:2});
    expect(parseScanResult(result)).toMatchObject({mode:'demo',status:'partial',requested:all.length,attempted:all.length,succeeded:ids.length,matched:ids.length,unavailable:all.length-ids.length});
    expect(membership).toMatchObject({bundled:all.length,selected:all.length,stagedTotal:ids.length,requestedFullCatalog:true});
    expect(result.matches).toHaveLength(2);
    expect(result.warnings.join(' ')).toMatch(/not official exchange membership.*no missing data is fetched/i);
  });
  it('uses a valid one-bar append, does not substitute old data for a missing overlay, and still supports historical base-only reads',()=>{
    const cache=stageGeneratedDemoCache({baseThrough:day,symbolIds:ids,overlay:{generatedSession:next,symbolIds:ids.slice(0,1)}});
    const applied=scanStagedGeneratedDemo(rule,cache,{universe:'NSE',symbolIds:ids.slice(0,2),asOf:next,overlay:true});
    expect(parseScanResult(applied.result)).toMatchObject({status:'partial',requested:2,matched:1,unavailable:1});
    expect(applied.result.matches[0]).toMatchObject({symbolId:ids[0],lastDate:next,provenance:{source:'DETERMINISTIC_DEMO_V1_STAGED_OVERLAY',adjustment:'unadjusted'}});
    expect(applied.result.errors[0]).toMatchObject({symbolId:ids[1],code:'OUT_OF_COVERAGE'});
    const baseline=scanStagedGeneratedDemo(rule,cache,{universe:'NSE',symbolIds:ids.slice(0,2),asOf:day,overlay:true});
    expect(parseScanResult(baseline.result)).toMatchObject({status:'complete',requested:2,matched:2,unavailable:0});
    expect(baseline.result.matches.every(row=>row.lastDate===day&&row.provenance.source==='DETERMINISTIC_DEMO_V1')).toBe(true);
  });
  it('rejects gapped or outside-scope overlays, fails on an oversized full-catalog request and preserves immutable evidence',()=>{
    expect(()=>stageGeneratedDemoCache({baseThrough:day,symbolIds:ids,overlay:{generatedSession:'2026-07-16',symbolIds:ids}})).toThrow(/one exact consecutive/);
    expect(()=>stageGeneratedDemoCache({baseThrough:day,symbolIds:ids,overlay:{generatedSession:next,symbolIds:[all[5]]}})).toThrow(/existing, distinct subset/);
    const cache=stageGeneratedDemoCache({baseThrough:day,symbolIds:ids});
    expect(Object.isFrozen(cache.read(ids[0],{})!.bars[0])).toBe(true);
    expect(()=>scanStagedGeneratedDemo(rule,cache,{universe:'NSE',fullCatalog:true,maxSymbols:1})).toThrow(/full bundled catalog exceeds/);
    const empty=scanStagedGeneratedDemo(rule,cache,{universe:'NSE',symbolIds:[all[5]],asOf:day});
    expect(parseScanResult(empty.result)).toMatchObject({status:'unavailable',succeeded:0});
    expect(empty.result.warnings.join(' ')).toContain('does not establish zero matching instruments');
  });
});
