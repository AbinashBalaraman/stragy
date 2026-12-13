import {describe,it,expect} from 'vitest';
import {scanGeneratedChartSimilarity} from '../../server/backtest/chartSimilarity';
import {journalItem} from '../../client/researchJournal';
import {completeDemoCloses,lastCompletedDemoDay} from '../../shared/chartIntervals';
import {minmax} from '../../shared/chartScore';
import {generateDemoBars} from '../../server/data/marketSeries';
import {getSymbolByTicker} from '../../shared/data/symbols';

const id=getSymbolByTicker('TCS')!.id;
const trace=minmax(generateDemoBars(id).slice(-40).map(b=>b.close))!;
const base={trace,interval:'1D',window:40,universe:'NIFTY_50',asOf:'2026-09-30'};
const condition={indicator:'RSI',period:14,direction:'above',threshold:0};
const input={...base,condition,minScore:0};

describe('confirmed rule AND minimum shape, local generated data only',()=>{
  it('requires an explicit pair and rejects inferred, hidden, or arbitrary arguments',()=>{
    for(const raw of [{...base,condition},{...base,minScore:70},{...input,minScore:'70'},{...input,minScore:-1},
      {...input,minScore:70.1},{...input,minScore:101},{...input,condition:{...condition,value:42}},
      {...input,condition:{...condition,threshold:undefined}},{...input,condition:{...condition,indicator:'EMA'}},
      {...input,condition:{...condition,text:'command'}},{...input,image:'opaque'},{...input,interval:'15m'}])
      expect(()=>scanGeneratedChartSimilarity(raw)).toThrow();
  });
  it('can reject a 100-point shape for failing the rule or reject poor shapes despite a passing rule',()=>{
    const result=scanGeneratedChartSimilarity({...input,minScore:100});
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({ticker:'TCS',score:100,ruleEvidence:{historyBars:generateDemoBars(id).length}});
    expect(result.coverage.qualified).toBe(1);
    expect(result.coverage.belowScore).toBeGreaterThan(0);
    const none=scanGeneratedChartSimilarity({...input,condition:{...condition,threshold:100}});
    expect(none.coverage.conditionMiss).toBe(none.coverage.evaluated);
    expect(none.status).toBe('complete');
    expect(none.matches).toHaveLength(0);
    const entry=journalItem('chart',none);
    expect(entry?.lines).toEqual(['RSI(14) above 100 · shape ≥ 0/100 · 0 qualified']);
    expect(JSON.stringify(entry)).not.toMatch(/trace|ruleEvidence|checksum|imageData/);
  });
  it('checks the entire basket before ranking and accounts for groups that miss the shape or study',()=>{
    const result=scanGeneratedChartSimilarity({...input,condition:{...condition,threshold:50},minScore:50});
    const c=result.coverage;
    expect(c.conditionMiss).toBeGreaterThan(0);expect(c.belowScore).toBeGreaterThan(0);
    expect(c.qualified!+c.conditionMiss!+c.belowScore!).toBe(c.evaluated);
    expect(result.matches.length).toBe(Math.min(c.qualified!,8));
    for(const m of result.matches){
      expect(m.score).toBeGreaterThanOrEqual(50);
      expect(m.ruleEvidence!.value).toBeGreaterThan(50);
      expect(m.ruleEvidence!.checksum).toMatch(/^[a-f0-9]{64}$/);
    }
  });
  it('never shortens an indicator history or silently evaluates a stale day',()=>{
    const tooLong=scanGeneratedChartSimilarity({...input,window:20,interval:'1M',condition:{...condition,period:100}});
    const stale=scanGeneratedChartSimilarity({...input,asOf:'2026-10-01'});
    for(const r of [tooLong,stale]){
      expect(r.status).toBe('unavailable');
      expect(r.coverage.evaluated).toBe(0);
      expect(r.coverage.conditionMiss).toBe(0);
      expect(journalItem('chart',r)).toBeUndefined();
    }
  });
  it('does not skip invalid dates or gaps before the daily shape window',()=>{
    const bars=generateDemoBars(id);
    for(const broken of [bars.filter((_,i)=>i!==3),[{...bars[0],date:'2024-01-06'},...bars.slice(1)],
      [bars[0],bars[0],...bars.slice(1)],[{...bars[0],date:'2024-02-30'},...bars.slice(1)]]){
      expect(()=>completeDemoCloses(broken,'1D')).toThrow();
    }
  });
  it('uses actual completed calendar boundaries and does not mark expected period ends as stale',()=>{
    expect(lastCompletedDemoDay('2026-09-27','1D')).toBe('2026-09-25');
    expect(lastCompletedDemoDay('2026-08-05','1W')).toBe('2026-07-31');
    expect(lastCompletedDemoDay('2026-08-05','1M')).toBe('2026-07-31');
    expect(lastCompletedDemoDay('2026-02-27','1M')).toBe('2026-02-27');
    const r=scanGeneratedChartSimilarity({...input,interval:'1W',asOf:'2026-08-05'});
    expect(r.latestThrough).toBe('2026-07-31');
    expect(r.coverage.stale).toBe(0);
    expect(r.matches[0].ruleEvidence!.historyBars).toBeGreaterThan(r.window);
  });
});
