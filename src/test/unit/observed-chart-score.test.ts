import {createHash} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {inspectObservedCharts,compareObservedCharts} from '../../client/observedChartScore';
import {scanGeneratedChartSimilarity} from '../../server/backtest/chartSimilarity';
import {simulate} from '../../server/backtest/engine';
import {generateDemoBars} from '../../server/data/marketSeries';
import {getSymbolByTicker} from '../../shared/data/symbols';
import {minmax,resample} from '../../shared/chartScore';
import {strategy} from '../fixtures/research';

// Synthetic, observed-shaped fixture. Never contacts a provider.
function fixture(ticker='TCS',length=60,extra=0) {
  const symbolId=getSymbolByTicker(ticker)!.id;
  const original=generateDemoBars(symbolId).slice(-length-extra);
  const seed=strategy();
  seed.universe.symbolId=symbolId;
  const run=simulate(seed,original,{startIndex:extra});
  const asOf=run.bars.at(-1)!.date;
  const meta={mode:'real',source:'YAHOO_PUBLIC_CHART',symbolId,asOf,adjustment:'fixture-only',
    checksum:createHash('sha256').update(JSON.stringify(original)).digest('hex'),
    calendarVersion:'provider-observed-sessions',actualRange:{start:original[0].date,end:asOf},
    evaluationRange:{start:run.bars[0].date,end:asOf},warmupBars:extra};
  return {...structuredClone(run),provenance:meta,manifest:{schemaVersion:2,data:structuredClone(meta)}};
}
const rising=Array.from({length:48},(_,i)=>i/47);
describe('loaded run comparisons only',()=>{
  it('uses identical math to the demo scorer and excludes warmup',()=>{
    const run=fixture('TCS',60,15);
    const trace=minmax(resample(run.bars.map(b=>b.close)))!;
    const result=compareObservedCharts(inspectObservedCharts([run]),trace,60);
    const demo=scanGeneratedChartSimilarity({trace,universe:'NIFTY_50',window:60});
    expect(result.rows?.[0]).toMatchObject({ticker:'TCS',score:100,source:'YAHOO_PUBLIC_CHART',start:run.bars[0].date,through:run.bars.at(-1)!.date});
    expect(result.rows?.[0].trace).toEqual(demo.matches[0].trace);
    expect(result.rows?.[0].score).toEqual(demo.matches[0].score);
  });
  it('preserves the loaded order and never calls fetch or shortens a run',()=>{
    const fetch=vi.fn(); vi.stubGlobal('fetch',fetch);
    try {
      const runs=inspectObservedCharts([fixture('RELIANCE'),fixture()]);
      expect(compareObservedCharts(runs,rising,40).rows?.map(x=>x.ticker)).toEqual(['RELIANCE','TCS']);
      expect(compareObservedCharts(runs,rising,120).rows).toBeUndefined();
      expect(compareObservedCharts(runs,rising.map(()=>.5),20).rows).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
    } finally {vi.unstubAllGlobals();}
  });
  it('blocks empty, duplicate and oversized selections',()=>{
    const a=fixture();for(const list of [[],[a,a],[a,a,a]])expect(inspectObservedCharts(list).ok).toBe(false);
  });
  it.each(['wrongSource','demo','missingManifest','checksum','symbol','date','invalidBar','unsorted','future','wrongRange'])('holds all rows for %s',reason=>{
    const a=fixture();
    switch(reason){
      case 'wrongSource':a.provenance.source=a.manifest.data.source='UNVERIFIED';break;
      case 'demo':a.provenance.mode=a.manifest.data.mode='demo';break;
      case 'missingManifest':Reflect.deleteProperty(a,'manifest');break;
      case 'checksum':a.manifest.data.checksum='7'.repeat(64);break;
      case 'symbol':a.symbol.ticker='RELIANCE';break;
      case 'date':a.bars[1].date='2026-02-31';break;
      case 'invalidBar':a.bars[0].close=0;break;
      case 'unsorted':a.bars.reverse();break;
      case 'future':a.bars[0].timestamp+=86400000;break;
      case 'wrongRange':a.provenance.evaluationRange.start=a.manifest.data.evaluationRange.start='2020-02-01';break;
    }
    expect(inspectObservedCharts([fixture('RELIANCE'),a]).ok).toBe(false);
  });
});
