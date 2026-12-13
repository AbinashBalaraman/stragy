import { describe, expect, it, vi } from 'vitest';
import { proposeChartRule, type ChartRuleChoice } from '../../client/visitorChartRule';
import { validateStrategy } from '../../shared/strategy/schema';
import type { StrategyAST } from '../../shared/strategy/types';
import { getSymbolByTicker } from '../../shared/data/symbols';
import { evaluateRuleSet, runBacktest } from '../../server/backtest/engine';
import { calculateAllIndicators, minimumResearchEntryBars } from '../../server/backtest/indicators';
import { configureMarketProvider, getMarketSeries } from '../../server/data/marketSeries';
import { JobManager } from '../../server/jobs/manager';
import { executeScanPayload } from '../../server/jobs/scanExecutor';
import { bars, strategy } from '../fixtures/research';

function shape(a: number, b: number, c: number) {
  return Array.from({ length: 48 }, (_, i) =>
    i <= 22 ? a + (b - a) * i / 22 : b + (c - b) * (i - 22) / 25);
}
function series(a: number, b: number, c: number) {
  return bars(Array.from({ length: 20 }, (_, i) => {
    const close = i <= 9 ? a + (b - a) * i / 9 : b + (c - b) * (i - 9) / 10;
    return [close, close + 1, close - 1, close];
  }));
}
function builder() {
  const s = strategy();
  s.rules.entry = [{ id: 'keep_entry', leftIndicator: 'close', operator: 'gt', rightValue: 0 }];
  s.rules.exit = [{ id: 'keep_exit', leftIndicator: 'close', operator: 'lt', rightValue: 0 }];
  s.indicators = [{ id: 'existing', type: 'EMA', params: { period: 6 } }];
  s.costs.slippageBps = 6;
  s.costs.brokerageFlat = 2;
  return s;
}
function proposal(s: StrategyAST, trace: number[], choice: ChartRuleChoice, sessions = 20) {
  const result = proposeChartRule(s, trace, sessions, choice);
  if ('clarify' in result) throw new Error(result.clarify);
  return result;
}

describe('chart-to-rule: staged daily-close proxies', () => {
  const examples = [
    ['rising', [0, 0.4, 1], [100, 105, 107], [100, 120, 108]],
    ['falling', [1, 0.6, 0], [107, 106, 102], [105, 100, 110]],
    ['recovery', [1, 0, 0.55], [110, 90, 100], [88, 90, 100]],
    ['pullback', [0, 1, 0.4], [105, 122, 110], [125, 122, 110]],
  ] as const;

  it.each(examples)('%s requires the two indicated halves without a third inferred condition', (choice, [a,b,c], [x,y,z], [p,q,r]) => {
    const base = builder();
    const { candidate, summary } = proposal(base, shape(a,b,c), choice);
    expect(validateStrategy(candidate).success).toBe(true);
    expect(candidate.rules.entry).toHaveLength(3);
    expect(candidate.rules.entry[0]).toStrictEqual(base.rules.entry[0]);
    expect(candidate.rules.exit).toStrictEqual(base.rules.exit);
    expect(candidate.indicators[0]).toStrictEqual(base.indicators[0]);
    expect(candidate.risk).toStrictEqual(base.risk);
    expect(candidate.execution).toStrictEqual(base.execution);
    expect(candidate.costs).toStrictEqual(base.costs);
    expect(candidate.universe).toStrictEqual(base.universe);
    expect(candidate.risk).not.toBe(base.risk);
    expect(candidate.rules.exit).not.toBe(base.rules.exit);
    expect(base.indicators).toHaveLength(1);
    expect(base.rules.entry).toHaveLength(1);
    expect(summary).toContain('20-session daily-close proxy');
    expect(summary).toContain('10 sessions ago');
    expect(summary).toContain('19 sessions ago');
    expect(summary).toContain('Nothing has been run.');
    expect(minimumResearchEntryBars(candidate)).toBe(20);
    const confirm = (s: ReturnType<typeof series>) => {
      const values = calculateAllIndicators(s, candidate.indicators);
      expect(evaluateRuleSet(candidate.rules.entry, 18, values)).toBe(false);
      return evaluateRuleSet(candidate.rules.entry, 19, values);
    };
    expect(confirm(series(x,y,z))).toBe(true);
    expect(confirm(series(p,q,r))).toBe(false);
    expect(confirm(series(y,y,z))).toBe(false);
    expect(confirm(series(x,y,y))).toBe(false);
  });

  it.each([40, 60, 120])('honors the selected %i daily sessions without guessing duration', n => {
    const { candidate, summary } = proposal(builder(), shape(0,0.5,1), 'rising', n);
    expect(candidate.indicators.slice(1).map(i => i.params.period)).toEqual([n-1,n/2]);
    expect(minimumResearchEntryBars(candidate)).toBe(n);
    expect(summary).toContain(n + '-session daily-close proxy');
  });

  it('rejects unsupported, ambiguous, sparse and mismatched input instead of making a rule', () => {
    const base = builder(), valid = shape(0,0.5,1);
    for (const rejected of [[], [0,1], new Array<number>(48), valid.map((v,i)=>i===12 ? NaN : v), valid.map((v,i)=>i===12 ? 2 : v), shape(0.45,0.47,0.5)]) {
      expect(proposeChartRule(base,rejected,20,'rising')).toHaveProperty('clarify');
    }
    expect(proposeChartRule(base,valid,17,'rising')).toHaveProperty('clarify');
    expect(proposeChartRule(base,valid,20,'falling')).toHaveProperty('clarify');
    expect(proposeChartRule({ ...base, universe: { ...base.universe, timeframe: '1H' } },valid,20,'rising')).toHaveProperty('clarify');
    expect(proposeChartRule(base,valid,20,'invalid' as ChartRuleChoice)).toHaveProperty('clarify');
  });

  it('reuses a matching native series, avoids namesake collisions, and does not duplicate or contradict staged rules', () => {
    const base = builder();
    base.indicators.push({ id: 'chart_change_19', type: 'EMA', params:{ period: 19 } },
      { id:'existingChange', type: 'PCT_CHANGE', params: { period: 10 } });
    const { candidate } = proposal(base, shape(0,0.5,1), 'rising');
    expect(candidate.indicators.slice(1).map(i => i.id)).toEqual(['chart_change_19','existingChange','chart_change_19_2']);
    expect(candidate.rules.entry.slice(1)).toEqual([
      { leftIndicator: 'chart_change_19_2', operator: 'gt', rightIndicator: 'existingChange' },
      { leftIndicator: 'existingChange', operator: 'gt', rightValue: 0 },
    ]);
    expect(proposeChartRule(candidate,shape(0,0.5,1),20,'rising')).toMatchObject({clarify:expect.stringContaining('already')});
    expect(proposeChartRule(candidate,shape(1,0.5,0),20,'falling')).toMatchObject({clarify:expect.stringContaining('contradict')});
  });
});

describe('chart proxy in the existing generated scanner and backtest worker', () => {
  it('scans audited sessions and only fills a subsequent bar after a qualifying completed proxy', async () => {
    const s = builder(), tcs = getSymbolByTicker('TCS')!;
    s.universe.symbolId = tcs.id;
    const { candidate } = proposal(s, shape(0,0.46,1), 'rising');
    const ids = ['TCS','INFY','RELIANCE'].map(t => getSymbolByTicker(t)!.id);
    const date = '2026-07-14';
    const observed = new Map(ids.map(id => [id, getMarketSeries(id, { mode: 'demo', asOf: date })]));
    const direct = (input: ArrayLike<{close:number}>, i: number) =>
      i >= 19 && input[i-19].close < input[i-10].close && input[i-10].close < input[i].close;
    const expected = ids.filter(id => {
      const input = observed.get(id)!.bars;
      return direct(input,input.length-1);
    }).sort((a,b) => a-b);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(ids.length);
    const outbound = vi.fn(() => { throw new Error('Unexpected outbound call'); });
    configureMarketProvider({ name: 'BLOCK_OUTBOUND', load: outbound });
    const jobs = new JobManager({ maxMs: 12_000,
      ...(process.env.STRAGY_TEST_NATIVE_JOB_WORKER === '1' ? {} : { executor: async payload => {
        if (payload.kind === 'scan') return executeScanPayload(payload);
        if (payload.kind === 'market') throw new Error('Unexpected job kind.');
        return { ...runBacktest(payload.strategy,payload.bars,payload.options), provenance:payload.provenance };
      }}),
    });
    const wait = async (id: string) => {
      for (let attempts=0;attempts<120;attempts++) {
        const item = jobs.get(id);
        if (item?.status === 'succeeded') return item.result!;
        if (item && ['failed','cancelled'].includes(item.status)) throw new Error(item.error?.message);
        await new Promise(resolve => setTimeout(resolve,50));
      }
      throw new Error('Generated worker timed out.');
    };
    try {
      const scan = await wait(jobs.enqueue({ kind:'scan', strategy:candidate, universe:'NIFTY_50', asOf:date, mode:'demo',
        demoCache: { fixture:{baseThrough:date,symbolIds:ids}, scope:{universe:'NIFTY_50',asOf:date,symbolIds:ids,rows:3} },
      }).id);
      if (!('matches' in scan)) throw new Error('Unexpected scanner result.');
      expect(scan.succeeded).toBe(3);
      expect(scan.matches.map(row => row.symbolId)).toEqual(expected);
      for (const row of scan.matches) {
        expect(row).toMatchObject({lastDate:date,provenance:{mode:'demo',source:'DETERMINISTIC_DEMO_V1'}});
        expect(row.matchedRules.slice(1).every(rule => rule.actualLeft > rule.actualRight)).toBe(true);
      }

      const { bars:input, provenance } = observed.get(tcs.id)!;
      const start = input.findIndex(bar => bar.date === '2026-04-01');
      const result = await wait(jobs.enqueue({ strategy:candidate, bars:input, provenance,
        options:{robustness:false,startIndex:start,initialCapital:100_000,liquidateAtEnd:true} }).id);
      if (!('trades' in result)) throw new Error('Unexpected backtest result.');
      expect(result.provenance).toMatchObject({mode:'demo',source:'DETERMINISTIC_DEMO_V1',asOf:date});
      expect(result.strategy.rules.exit).toEqual(s.rules.exit);
      expect(result.strategy.costs).toEqual(s.costs);
      expect(result.trades.length).toBeGreaterThan(0);
      for (const trade of result.trades) {
        const index = input.findIndex(bar => bar.date === trade.entryDate);
        expect(index).toBeGreaterThan(start);
        expect(direct(input,index-1)).toBe(true);
        expect(trade.entryPrice).toBeCloseTo(input[index].open * (1 + s.costs.slippageBps / 10000), 8);
        expect(trade.quantity).toBe(10);
      }
      expect(outbound).not.toHaveBeenCalled();
    } finally {
      await jobs.shutdown();
      configureMarketProvider();
    }
  }, 15_000);
});
