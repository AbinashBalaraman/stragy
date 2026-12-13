import { describe, expect, it } from 'vitest';
import type { OHLCVBar, StrategyAST } from '../../shared/strategy/types';
import { getIndicatorLabel } from '../../shared/strategy/renderPlainLanguage';
import { validateStrategy } from '../../shared/strategy/schema';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import { calculateAllIndicators, minimumResearchEntryBars } from '../../server/backtest/indicators';
import { pctAboveWindowLow, pctCloseChange, priorBarExtreme, projectFallingRsi, rsiSignalAverage } from '../../server/backtest/researchIndicators';
import { runBacktest } from '../../server/backtest/engine';
import { scanUniverse } from '../../server/backtest/scanner';
import { getMarketSeries } from '../../server/data/marketSeries';

function barsOf(closes: number[]): OHLCVBar[] {
  return closes.map((close,index) => {
    const timestamp = Date.UTC(2026,0,index+1,10);
    return {date:new Date(timestamp).toISOString().slice(0,10),timestamp,open:close,high:close+1,low:close-1,close,volume:1000};
  });
}
const limits = { minSpan:5, maxSpan:10, anchorMin:60 };
const preset = (recent = false) => STRATEGY_TEMPLATES.find(t => t.id === (recent ? 'rsi_trendline_breakout_recent' : 'rsi_trendline_breakout_near_lows'))!.strategy;

describe('causal daily research indicator outputs', () => {
  it('requires complete Wilder RSI and signal warmup, and never fills missing inputs with zero', () => {
    expect(rsiSignalAverage([null,50,60,null,70,80],2)).toEqual([null,null,55,null,null,75]);
    expect(calculateAllIndicators(barsOf([10,11,12,13,14]),[
      {id:'rsi',type:'RSI',params:{period:2}},
      {id:'signal',type:'RSI_SMA',params:{rsiPeriod:2,period:2}},
    ]).signal).toEqual([null,null,null,100,100]);
  });

  it('projects falling resistance strictly from prior anchors and older check points', () => {
    const slope = [72,71,70,69,68,67,66,65,64,63,62,61,60,59];
    const initial = projectFallingRsi(slope, limits);
    expect(initial.slice(0,7)).toEqual(Array(7).fill(null));
    expect(initial[7]).toBe(65);
    const changed = [...slope]; changed[6] = 90; changed[7] = 99;
    expect(projectFallingRsi(changed,limits)[7]).toBe(65);
    expect(projectFallingRsi(changed,limits)[8]).toBeNull();
    expect(projectFallingRsi(slope.slice(0,11),limits)).toEqual(projectFallingRsi([...slope,200,-30],limits).slice(0,11));
    expect(projectFallingRsi(Array(20).fill(70),limits)).toEqual(Array(20).fill(null));
    expect(projectFallingRsi(slope,{...limits,anchorMin:90})).toEqual(Array(slope.length).fill(null));
  });

  it('honors trailing low and percent-change math as well as prior-only high/low extrema', () => {
    const bars = barsOf([4,3,5,7]);
    expect(pctAboveWindowLow(bars,2)).toEqual([null,50,150,75]);
    expect(pctCloseChange(bars,2).slice(0,3)).toEqual([null,null,25]);
    expect(pctCloseChange(bars,2)[3]).toBeCloseTo(133.333333);
    expect(priorBarExtreme(bars,2,'high')).toEqual([null,null,5,6]);
    expect(priorBarExtreme(bars,2,'low')).toEqual([null,null,2,2]);
  });

  it('registers the line alias as an oscillator and validates indicator bounds', () => {
    const s = preset();
    const copy: StrategyAST = structuredClone(s);
    expect(validateStrategy(s).success).toBe(true);
    expect(getIndicatorLabel('fallingRsi_line',s.indicators)).not.toMatch(/MACD/);
    expect(getIndicatorLabel('fallingRsi_line',s.indicators)).toContain('Falling RSI');
    copy.indicators.find(i=>i.type==='RSI_TRENDLINE')!.params.maxSpan=5;
    expect(validateStrategy(copy).success).toBe(false);
    const alias = calculateAllIndicators(barsOf([10,9,11,10]),s.indicators);
    expect(alias.fallingRsi).toEqual(alias.fallingRsi_line);
  });

  it('backs both presets with actual generated daily bars; an undersized history is unavailable, not no matches', () => {
    for (const recent of [false,true]) {
      const s = preset(recent);
      expect(s.rules.entry[1].operator).toBe(recent?'gt':'crossesAbove');
      expect(s.rules.entry[2].lookback!.bars).toBe(recent?5:3);
      expect(minimumResearchEntryBars(s)).toBe(250);
      const input = getMarketSeries(s.universe.symbolId,{mode:'demo'});
      const run = runBacktest(s,input.bars,{robustness:false});
      expect(run.bars.length).toBeGreaterThan(250);
      expect(run.indicatorsData.distanceFromLow[248]).toBeNull();
      expect(run.indicatorsData.distanceFromLow[249]).not.toBeNull();
      expect(input.provenance.mode).toBe('demo');
      expect(runBacktest(s,input.bars.slice(0,100),{robustness:false}).warnings?.some(w => w.includes('warm-up'))).toBe(true);
      const scan = scanUniverse(s,'POPULAR_INDICES',10,{mode:'demo',asOf:'2024-03-01'});
      expect(scan.succeeded).toBe(0);
      expect(scan.unavailable).toBeGreaterThan(0);
      expect(scan.errors.every(err=>err.code==='INSUFFICIENT_HISTORY')).toBe(true);
    }
  });
});
