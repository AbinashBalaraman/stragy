import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterSymbolsByUniverse, getSymbolByTicker } from '../../shared/data/symbols';
import { scanGeneratedChartSimilarity } from '../../server/backtest/chartSimilarity';
import { configureMarketProvider, generateDemoBars } from '../../server/data/marketSeries';

const provider=vi.fn();
const tcs=getSymbolByTicker('TCS')!;
const benchmark=filterSymbolsByUniverse('POPULAR_INDICES')[0];
const final='2026-09-30';
const select=(id:number,date:string,count:number)=>generateDemoBars(id).filter(row=>row.date<=date).slice(-count);
const traceOf=(id:number,date=final,count=60)=>{
  const closes=select(id,date,count).map(row=>row.close),min=Math.min(...closes),max=Math.max(...closes);
  return closes.map(value=>(value-min)/(max-min));
};
const core=(trace=traceOf(tcs.id))=>({trace,universe:'NIFTY_50' as const});
beforeEach(()=>{provider.mockClear();configureMarketProvider({name:'MUST_NOT_BE_USED',load:provider});});
afterEach(()=>{configureMarketProvider();expect(provider).not.toHaveBeenCalled();});

describe('generated daily chart similarity',()=>{
  it('finds an exact known generated shape, reports normalized overlay points, and validates the evidence hash',()=>{
    const result=scanGeneratedChartSimilarity(core());
    const first=result.matches[0];
    const bars=select(tcs.id,final,60);
    expect(result).toMatchObject({status:'complete',mode:'demo',source:'DETERMINISTIC_DEMO_V1',window:60,latestThrough:final});
    expect(first).toMatchObject({ticker:'TCS',symbolId:tcs.id,score:100,normalizedFit:1,shapeCorrelation:1,slopeCorrelation:1,
      start:bars[0].date,through:final,bars:60,provenance:{mode:'demo',adjustment:'unadjusted',calendar:'weekday-demo-v1',
        checksum:createHash('sha256').update(JSON.stringify(bars)).digest('hex')}});
    expect(first.trace).toEqual(result.trace);
    expect(first.trace).toHaveLength(48);
    expect(result.matches).toHaveLength(8);
    expect(result.coverage).toMatchObject({requested:filterSymbolsByUniverse('NIFTY_50').filter(s=>!s.ticker.startsWith('^')).length,unavailable:0,skippedBudget:0});
    expect(result.matches.every(m=>!m.ticker.startsWith('^'))).toBe(true);
    expect(result.warnings.join(' ')).toContain('not a probability');
  });
  it('removes scale/offset, but penalizes reversed direction instead of silently taking absolute correlation',()=>{
    const original=traceOf(benchmark.id);
    const exact=scanGeneratedChartSimilarity({trace:original,universe:'POPULAR_INDICES'});
    const scaled=scanGeneratedChartSimilarity({trace:original.map(x=>.2+.7*x),universe:'POPULAR_INDICES'});
    const reflected=scanGeneratedChartSimilarity({trace:original.map(x=>1-x),universe:'POPULAR_INDICES'});
    expect(exact.matches[0]).toMatchObject({symbolId:benchmark.id,score:100});
    expect(scaled.matches[0]).toEqual(exact.matches[0]);
    expect(reflected.matches.find(x=>x.symbolId===benchmark.id)).toMatchObject({shapeCorrelation:-1,slopeCorrelation:-1});
    expect(reflected.matches.find(x=>x.symbolId===benchmark.id)?.score).toBeLessThan(42);
  });
  it.each([20,40,60,120] as const)('requires the full %s-session window and never sees a candle after the historical cutoff',window=>{
    const through='2026-07-17',asOf='2026-07-18';
    const result=scanGeneratedChartSimilarity({...core(traceOf(tcs.id,through,window)),window,asOf,limit:2});
    const bars=select(tcs.id,through,window);
    expect(result.matches[0]).toMatchObject({ticker:'TCS',score:100,start:bars[0].date,through,bars:window});
    expect(result).toMatchObject({window,requestedAsOf:asOf,earliestThrough:through,latestThrough:through});
    expect(result.coverage.stale).toBe(result.coverage.evaluated);
    expect(result.matches).toHaveLength(2);
    expect(result.matches.every(m=>m.through<asOf)).toBe(true);
  });
  it('shows unavailable coverage rather than zero similar stocks if an early or pre-fixture window has insufficient history',()=>{
    for(const asOf of ['2024-01-15','2020-01-01']){
      const result=scanGeneratedChartSimilarity({...core(),asOf,window:120});
      expect(result).toMatchObject({status:'unavailable',requestedAsOf:asOf,matches:[],coverage:{evaluated:0,stale:0}});
      expect(result.coverage.errors.insufficientHistory).toBe(result.coverage.requested);
      expect(result.coverage.unavailable).toBe(result.coverage.attempted);
      expect(result.warnings.join(' ')).toContain('No score was computed');
    }
  });
  it('caps wide-scope runs at 200 attempted symbols, reports what was not evaluated, and ranks reproducibly',()=>{
    const input={...core(),universe:'NSE'};
    const result=scanGeneratedChartSimilarity(input);
    expect(result).toEqual(scanGeneratedChartSimilarity(input));
    expect(result).toMatchObject({status:'partial',coverage:{attempted:200,evaluated:200,unavailable:0,maxEvaluated:200}});
    expect(result.coverage.skippedBudget).toBe(result.coverage.requested-200);
    expect(result.warnings.join(' ')).toContain('not a whole-universe ranking');
    expect(result.matches.map(m=>m.score)).toEqual([...result.matches].sort((a,b)=>b.score-a.score).map(m=>m.score));
    expect(result.matches.every(m=>m.trace.every(v=>Number.isFinite(v)&&v>=0&&v<=1))).toBe(true);
  });
  it('rejects opaque images, file/URL/credential fields, malformed numbers, and unsupported windows/dates',()=>{
    const valid=core();
    const invalid:Array<unknown>=[
      {trace:'opaque-file',universe:'NIFTY_50'}, {...valid,image:'blob'}, {...valid,filename:'/tmp/example'}, {...valid,url:'https://example.invalid'},
      {...valid,apiKey:'not-used'},{...valid,trace:Array(129).fill(.5)}, {...valid,trace:Array(15).fill(.4)},
      {...valid,trace:[...valid.trace.slice(0,20),NaN]}, {...valid,trace:[...valid.trace.slice(0,20),-1]},
      {...valid,universe:'OTHER'}, {...valid,window:100}, {...valid,asOf:'2026-02-31'}, {...valid,limit:9},
    ];
    for(const input of invalid)expect(()=>scanGeneratedChartSimilarity(input)).toThrow(expect.objectContaining({code:'INVALID_CHART_TRACE'}));
  });
  it('rejects constant and nearly flat traces, even when superficially well-formed',()=>{
    for(const points of [Array(16).fill(.1),Array.from({length:128},(_,i)=>.42+i/20_000)])
      expect(()=>scanGeneratedChartSimilarity(core(points))).toThrow(expect.objectContaining({code:'FLAT_CHART_TRACE'}));
  });
});
