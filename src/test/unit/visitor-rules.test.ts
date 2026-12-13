import { describe, expect, it } from 'vitest';
import { visitorRuleEdit } from '../../client/visitorRules';
import { parseStrategy } from '../../client/workspace';
import { validateStrategy } from '../../shared/strategy/schema';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import type { RuleOperator, StrategyAST } from '../../shared/strategy/types';

const base = parseStrategy(STRATEGY_TEMPLATES[0].strategy);
const fixture = parseStrategy({
  ...base,
  indicators: [
    { id: 'ema20', type: 'EMA', params: { period: 20 } },
    { id: 'rsi1', type: 'RSI', params: { period: 14 } },
    { id: 'rsiLine', type: 'RSI_TRENDLINE', params: { rsiPeriod: 14, minSpan: 30, maxSpan: 180, anchorMin: 60 } },
    { id: 'macd1', type: 'MACD', params: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } },
    { id: 'st1', type: 'SUPERTREND', params: { period: 10, multiplier: 3 } },
  ],
  rules: {
    entry: [{ id: 'baseline', leftIndicator: 'close', operator: 'gt', rightIndicator: 'ema20' }],
    exit: [{ id: 'exitBaseline', leftIndicator: 'rsi1', operator: 'gt', rightValue: 65,
      lookback: { bars: 5, includeCurrent: false, match: 'any' } }],
  },
});

function proposal(text: string, strategy = fixture) {
  const result = visitorRuleEdit(text, strategy);
  if (!result || !('next' in result)) throw new Error(result?.clarify ?? 'No Builder proposal');
  expect(validateStrategy(result.next).success).toBe(true);
  return result;
}

function refusal(text: string, strategy = fixture) {
  const result = visitorRuleEdit(text, strategy);
  expect(result).toEqual({ clarify: expect.any(String) });
  return result && 'clarify' in result ? result.clarify : '';
}

describe('visitor Builder condition proposals', () => {
  it('adds one AND entry with a visible operand ID and returns a fully detached copy', () => {
    const initial = structuredClone(fixture);
    const { next, summary } = proposal('Could you add entry rule: close crosses above ema20?', initial);
    const added = next.rules.entry.at(-1);
    expect(added).toEqual({ leftIndicator: 'close', operator: 'crossesAbove', rightIndicator: 'ema20' });
    expect(next).toEqual({ ...initial, rules: { ...initial.rules, entry: [...initial.rules.entry, added] } });
    expect(initial).toEqual(fixture);
    expect(next.universe).not.toBe(initial.universe);
    expect(next.risk).not.toBe(initial.risk);
    expect(next.indicators[0].params).not.toBe(initial.indicators[0].params);
    expect(summary).toBe('Add entry rule 2: close crosses above ema20 on the current completed bar.');
  });

  it('inserts at an explicitly selected visible number and requires a valid side', () => {
    const { next } = proposal('Insert exit rule #1 when rsi1 crosses below rsiLine_line');
    expect(next.rules.exit).toEqual([
      { leftIndicator: 'rsi1', operator: 'crossesBelow', rightIndicator: 'rsiLine_line' },
      ...fixture.rules.exit,
    ]);
    expect(next.rules.entry).toEqual(fixture.rules.entry);
    expect(refusal('Add rule: close > 10')).toMatch(/complete rule/);
    expect(refusal('Insert exit rule 3: rsi1 < 20')).toMatch(/from 1 to 2/);
  });

  it('replaces a numbered rule with a bounded prior window and preserves its identity', () => {
    const { next, summary } = proposal('Replace exit rule 1 with: rsi1 approximately equals 55 with tolerance 0.5 in any of the preceding 20 completed bars');
    expect(next.rules).toEqual({
      ...fixture.rules,
      exit: [{ id: 'exitBaseline', leftIndicator: 'rsi1', operator: 'approxEq', rightValue: 55, absoluteTolerance: 0.5,
        lookback: { bars: 20, includeCurrent: false, match: 'any' } }],
    });
    expect(summary).toMatch(/absolute tolerance 0.5.*20 completed bars, excluding the current bar/);
  });

  it('replaces one rule using exact equality and does not retain its old lookback', () => {
    const prior = proposal('Replace entry rule 1: close ≈ ema20 ±0.05 lookback 252 bars').next;
    const { next } = proposal('Set entry rule 1 to constant -1.25 exactly equals close on the current completed bar', prior);
    expect(next.rules.entry[0]).toEqual({
      id: 'baseline', leftIndicator: '__constant', leftValue: -1.25, operator: 'eq', rightIndicator: 'close', equality: 'exact',
    });
    expect(validateStrategy(next).canonicalData?.rules.entry.all[0]).toEqual({
      id: 'baseline', left: { kind: 'constant', value: -1.25 }, right: { kind: 'price', field: 'close' }, operator: 'eq',
    });
  });

  it.each<[string, RuleOperator]>([
    ['close Greater than 20', 'gt'], ['close>20', 'gt'], ['close Less than 20', 'lt'],
    ['close<20', 'lt'], ['close Greater or equal 20', 'gte'], ['close ≥ 20', 'gte'],
    ['close>=20', 'gte'], ['close Less than or equal to 20', 'lte'], ['close<=20', 'lte'],
    ['close at most 20', 'lte'], ['close == 20', 'eq'], ['close crosses below ema20', 'crossesBelow'],
  ])('accepts Builder language and comparison symbols: %s', (body, operator) => {
    const { next } = proposal('Add exit rule: ' + body);
    expect(next.rules.exit.at(-1)?.operator).toBe(operator);
  });

  it('removes only the numbered rule, permits zero exit rules, and rejects deleting the last entry', () => {
    expect(proposal('Remove exit rule #1').next.rules).toEqual({ ...fixture.rules, exit: [] });
    const two = proposal('Add entry rule: close > 10').next;
    expect(proposal('Delete entry condition 2', two).next).toEqual(fixture);
    expect(refusal('Remove entry rule 1')).toMatch(/at least one/);
    expect(refusal('Remove exit rule 2')).toMatch(/from 1 to 1/);
  });

  it.each([
    'Add entry rule: close > 10 for the last 20 bars',
    'Add entry rule: close > 10 in all of the preceding 20 completed bars',
    'Add entry rule: close > 10 lookback 0 bars',
    'Add entry rule: close > 10 lookback 253 bars',
    'Add entry rule: close > 10 lookback 1.5 bars',
    'Add entry rule: close > 10 in any of the preceding -2 completed bars',
    'Add entry rule: closeabove 10',
    'Add entry rule: close aboveema20',
    'Add entry rule: rsi1 ≈ 50',
    'Add entry rule: rsi1 ~= 50 with tolerance 0',
    'Add entry rule: rsi1 ~= 50 with tolerance -0.05',
    'Add entry rule: rsi1 equals 50 with tolerance 0.05',
    'Add entry rule: close > 1000000000001',
    'Add entry rule: close > Infinity',
    'Add entry rule: close > 1e99',
    'Add entry rule: close > 1,000',
    'Add entry rule: close > unknown',
    'Add entry rule: close > EMA20',
    'Add entry rule: close > st1_dir',
    'Add entry rule: rsi1 > ema20',
    'Add entry rule: close > 10 and volume > 1000',
    'Add entry rule: close > 10 or close < 20',
    'Add entry rule: close > 10 and run it',
    'Add entry rule: close > 10; save it',
    'Add entry rule:\nclose > 10',
    'Add entry rule: not close > 10',
    'Delete exit rule -1',
    'Remove exit rule 1-2',
    'Remove exit rule 0',
    'Remove exit rules',
    'Remove exit rule 1, not 2',
    "Please don't remove exit rule 1",
    'Do not replace exit rule 1 with: close > 10',
    'Never add entry rule: close > 20',
    'No, remove exit rule 1',
    'Add entry rule: ' + 'x'.repeat(420),
  ])('clarifies without a draft for a malformed, incompatible, negated, or compound request: %s', text => {
    refusal(text);
  });

  it('accepts exact parameter labels and updates only the registered indicator selected', () => {
    const { next, summary } = proposal('Set indicator ema20 period to 30');
    expect(next).toEqual({ ...fixture, indicators: fixture.indicators.map((ind, i) => i === 0 ? { ...ind, params: { period: 30 } } : ind) });
    expect(summary).toMatch(/Rule definitions stay unchanged/);
    expect(proposal('Change the multiplier of indicator st1 to 2.75').next.indicators[4].params.multiplier).toBe(2.75);
    expect(proposal('Set indicator macd1 signalPeriod = 11').next.indicators[3].params.signalPeriod).toBe(11);
    expect(proposal('Change indicator rsiLine rsiPeriod to 30').next.indicators[2].params.rsiPeriod).toBe(30);
  });

  it.each([
    'Set indicator macd1 fastPeriod to 26',
    'Set indicator macd1 slowPeriod to 8',
    'Set indicator rsiLine minSpan to 180',
    'Set indicator rsiLine rsiPeriod to 101',
    'Set indicator ema20 period to 0',
    'Set indicator ema20 period to 10001',
    'Set indicator ema20 period to 1.5',
    'Set indicator rsi1 stdDev to 2',
    'Set indicator EMA20 period to 25',
    'Set indicator period to 20',
    'Set indicator ema20 period to 20',
    'Set indicator ema20 period to 25 and delete exit rule 1',
    "Don't set indicator ema20 period to 25",
  ])('refuses an unknown, unchanged, conflicted, invalid, or compound indicator edit: %s', text => {
    refusal(text);
  });

  it('validates unrelated required strategy fields without canonicalizing untouched valid fields', () => {
    const invalid = { ...fixture, universe: { ...fixture.universe, timeframe: '1H' as const } };
    expect(refusal('Add exit rule: close > 100', invalid)).toMatch(/daily Builder draft invalid/);
    const legacy = { ...fixture, version: 1, execution: { allowLong: true, allowShort: false, orderType: 'MARKET' as const } };
    const { next } = proposal('Add exit rule: close > 100', legacy);
    expect(next.version).toBe(1);
    expect(next.execution).toEqual(legacy.execution);
  });

  it.each([
    'Find stocks with RSI above 55', 'What is exit rule 1?', 'Should I add entry rule: close > 20?',
    'Show the rules', 'Open the Builder', 'Backtest this strategy', 'Set stop loss to 2%',
    'Show market indicators', 'Add RSI(14)', 'Change the Builder to TCS', 'Print the current rule',
  ])('does not intercept other existing chat workflows: %s', text => {
    expect(visitorRuleEdit(text, fixture)).toBeNull();
  });
});
