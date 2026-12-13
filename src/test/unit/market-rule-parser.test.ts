import { describe, expect, it } from 'vitest';
import { evaluateCondition } from '../../server/backtest/rules';
import { parseExactRule } from '../../server/ai/marketRuleParser';
import { getSymbolByTicker } from '../../shared/data/symbols';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import type { RuleNode } from '../../shared/strategy/types';

const selected = getSymbolByTicker('TCS')!;
const parse = (text: string) => parseExactRule(text, selected.id);
const strategy = (text: string) => parse(text)!.candidates[0].strategy;

describe('explicit local market predicates', () => {
  it.each([
    ['EMA(20) crosses above SMA(50)', 'crossesAbove', 'tool_ema_20', 'tool_sma_50'],
    ['20-day EMA is below 50-day EMA', 'lt', 'tool_ema_20', 'tool_ema_50'],
    ['SMA 15<EMA 40', 'lt', 'tool_sma_15', 'tool_ema_40'],
    ['close crosses below 200-day SMA', 'crossesBelow', 'close', 'tool_sma_200'],
    ['Daily closing price at least EMA(200)', 'gte', 'close', 'tool_ema_200'],
    ['20-bar EMA <= close', 'lte', 'tool_ema_20', 'close'],
    ['volume breakout above 20-day average volume', 'gt', 'volume', 'tool_volume_sma_20'],
    ['daily volume crosses above volume SMA(20)', 'crossesAbove', 'volume', 'tool_volume_sma_20'],
    ['volume is above its 30–day average', 'gt', 'volume', 'tool_volume_sma_30'],
  ])('builds a daily representation for %s', (query, operator, leftIndicator, rightIndicator) => {
    const result = parse(query);
    expect(result).toMatchObject({method:'local_rule'});
    const { universe, rules } = result!.candidates[0].strategy;
    expect(universe).toMatchObject({ ticker:'TCS',symbolId:selected.id,instrumentId:'legacy:' + selected.id,timeframe:'1D' });
    expect(rules).toEqual({entry:[expect.objectContaining({operator,leftIndicator,rightIndicator})],exit:[]});
  });

  it.each(['volume above 1000000 shares','volume > 1,000,000','shares traded over 10,00,000'])('normalizes a whole-share threshold %s', query => {
    expect(strategy(query).rules.entry[0]).toMatchObject({leftIndicator:'volume',operator:'gt',rightValue:1_000_000});
    expect(strategy(query).indicators).toEqual([]);
  });

  it('retains the native crossover semantics, including equality on the preceding session', () => {
    const rule: RuleNode = strategy('EMA(20) crosses above SMA(50)').rules.entry[0];
    const series = { tool_ema_20:[null,11,12,13], tool_sma_50:[10,11,11,11] };
    expect([0,1,2,3].map(i=>evaluateCondition(rule,i,series))).toEqual([false,false,true,false]);
  });
  it('describes the current-bar-inclusive volume window, not a preceding-only average', () => {
    expect(strategy('Volume above VOLUME_SMA(20)').name).toContain('including that bar');
    expect(strategy('Volume above VOLUME_SMA(20)').indicators).toMatchObject([{type:'VOLUME_SMA',params:{period:20}}]);
  });

  it.each(['reliance_supertrend_ema_volume','Template RSI_TRENDLINE_BREAKOUT_RECENT','use template golden_cross_sma'])('rebinds exact preset %s without mutating it', input => {
    const id = input.split(' ').at(-1)!.toLowerCase();
    const original = STRATEGY_TEMPLATES.find(t=>t.id===id)!.strategy;
    const snapshot = JSON.stringify(original);
    const built = strategy(input);
    expect(built.universe.symbolId).toBe(selected.id);
    expect(built.rules.entry.map(({ id })=>id)).toEqual(original.rules.entry.map(({ id })=>id));
    expect(JSON.stringify(original)).toBe(snapshot);
    expect(built.rules).not.toBe(original.rules);
  });

  it.each([
    ['Volume over 1.5x 20-day average','RULE_UNSUPPORTED'],
    ['Volume below its preceding 20-day average','RULE_UNSUPPORTED'],
    ['EMA(20) crosses above EMA(50) and volume above average','RULE_UNSUPPORTED'],
    ['EMA(20) crosses above or below EMA(50)','RULE_UNSUPPORTED'],
    ['Not SMA(20) above SMA(40)','RULE_UNSUPPORTED'],
    ['Do not use template golden_cross_sma','RULE_UNSUPPORTED'],
    ['SMA 20 crosses above SMA 20','RULE_CONFLICT'],
    ['Volume below volume','RULE_CONFLICT'],
    ['EMA(1) above SMA(2)','RULE_OUT_OF_RANGE'],
    ['Close above 253-day EMA','RULE_OUT_OF_RANGE'],
    ['Volume above 1000000000001 shares','RULE_OUT_OF_RANGE'],
    ['Volume > 1,23 shares','RULE_UNSUPPORTED'],
    ['Price above volume','RULE_UNSUPPORTED'],
    ['SMA(20) above 100','RULE_UNSUPPORTED'],
    ['Weekly close above EMA(20)','RULE_UNSUPPORTED'],
    ['template typo_golden_cross','UNKNOWN_TEMPLATE'],
    ['golden_cross_sma_extra','UNKNOWN_TEMPLATE'],
    ['volume breakout','RULE_UNSUPPORTED'],
  ])('rejects unsupported or ambiguous rule %s without weakening it', (input, code) => {
    expect(()=>parse(input)).toThrow(expect.objectContaining({name:'MarketDataError',code}));
  });
  it('leaves existing RSI and unrelated conversation to their own handlers', () => {
    expect(parse('RSI(14) above 60')).toBeNull();
    expect(parse('What does relative strength mean?')).toBeNull();
    expect(parse('')).toBeNull();
  });
  it('requires exact catalog identity before returning a candidate', () => {
    expect(()=>parseExactRule('SMA(50) above SMA(200)', 0)).toThrow(expect.objectContaining({code:'UNKNOWN_SYMBOL'}));
  });
});
