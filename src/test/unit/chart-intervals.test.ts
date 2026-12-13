import {createHash} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {completeDemoCloses} from '../../shared/chartIntervals';
import {getSymbolByTicker} from '../../shared/data/symbols';
import {generateDemoBars} from '../../server/data/marketSeries';
import {scanGeneratedChartSimilarity} from '../../server/backtest/chartSimilarity';

const tcs=getSymbolByTicker('TCS')!;
const rows=generateDemoBars(tcs.id);
const core={universe:'NIFTY_IT',window:20,trace:Array.from({length:20},(_,i)=>i/19)};
const sample=(start:string,end:string)=>rows.filter(row=>row.date>=start&&row.date<=end);

describe('generated chart intervals',()=>{
  it('drops partial first and last weeks, and fails closed on missing weekdays',()=>{
    const july=sample('2026-07-01','2026-07-23');
    expect(completeDemoCloses(july,'1W').map(x=>x.date)).toEqual(['2026-07-10','2026-07-17']);
    for(const interval of ['1W','1M'] as const){
      expect(()=>completeDemoCloses(july.filter(x=>x.date!=='2026-07-09'),interval)).toThrow(/weekday/);
      expect(()=>completeDemoCloses([...july,july.at(-1)!],interval)).toThrow(/weekday/);
    }
  });
  it('uses last weekdays for complete months even across weekends, leap years and year boundaries',()=>{
    const endDates=(start:string,end:string)=>completeDemoCloses(sample(start,end),'1M').map(x=>x.date);
    expect(endDates('2024-01-05','2024-04-18')).toEqual(['2024-02-29','2024-03-29']);
    expect(endDates('2025-11-01','2026-02-24')).toEqual(['2025-11-28','2025-12-31','2026-01-30']);
  });
  it.each([
    ['1W','2026-07-15','2026-07-10'],
    ['1W','2026-07-17','2026-07-17'],
    ['1M','2026-07-15','2026-06-30'],
    ['1M','2026-05-31','2026-05-29'],
  ] as const)('matches a known %s trace through cutoff %s, not a partial period', (interval,asOf,end)=>{
    const selected=rows.filter((bar,i)=>bar.date<=end&&(interval==='1W'?new Date(bar.timestamp).getUTCDay()===5:
      rows[i+1]?.date.slice(0,7)!==bar.date.slice(0,7))).slice(-20);
    const prices=selected.map(x=>x.close),low=Math.min(...prices),high=Math.max(...prices);
    const result=scanGeneratedChartSimilarity({...core,trace:prices.map(x=>(x-low)/(high-low)),interval,asOf});
    expect(result).toMatchObject({interval,window:20,status:'complete',requestedAsOf:asOf,latestThrough:end});
    expect(result.matches[0]).toMatchObject({ticker:'TCS',through:end,score:100,bars:20,start:selected[0].date,
      provenance:{checksum:createHash('sha256').update(JSON.stringify(selected)).digest('hex')}});
    expect(result.matches.every(x=>x.through===end)).toBe(true);
  });
  it('never silently substitutes daily bars for unknown intervals or too-short calendars',()=>{
    for(const interval of ['5m','1H','1Y','1m',''])
      expect(()=>scanGeneratedChartSimilarity({...core,interval})).toThrow(/chart interval/);
    expect(()=>scanGeneratedChartSimilarity({...core,interval:'1M',window:40})).toThrow(/chart interval/);
    expect(scanGeneratedChartSimilarity({...core,interval:'1M',asOf:'2025-08-05'})).toMatchObject({status:'unavailable',matches:[],coverage:{evaluated:0}});
    expect(scanGeneratedChartSimilarity(core)).toMatchObject({interval:'1D',window:20});
  });
});
