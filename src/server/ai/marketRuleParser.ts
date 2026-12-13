import { ALL_SYMBOLS } from '../../shared/data/symbols';
import { validateStrategy } from '../../shared/strategy/schema';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import type { IndicatorConfig, RuleOperator, StrategyAST } from '../../shared/strategy/types';
import { MarketDataError } from '../data/marketSeries';

export type ExactMarketRule = {
  method: 'local_rule';
  pattern: string;
  candidates: { name: string; strategy: StrategyAST }[];
};

type Comparator = Extract<RuleOperator, 'gt' | 'gte' | 'lt' | 'lte' | 'crossesAbove' | 'crossesBelow'>;
type Rolling = { type: 'EMA' | 'SMA' | 'VOLUME_SMA'; period: number };
type Operand = Rolling | 'close' | 'volume' | number;
const RULE_LIMIT = 4000;
const MAX_PERIOD = 252;
const MAX_VOLUME = 1_000_000_000_000;
const spoken = /^(.*?)\s+((?:is\s+)?(?:cross(?:es)?\s+(?:above|below)|at least|at most|above|over|below|under))\s+(.+)$/i;
const symbolic = /^([^<>=]+?)\s*(>=|<=|>|<)\s*([^<>=]+)$/;
const templateForm = /^(?:(?:use\s+)?template\s+)?([a-z][a-z0-9_-]{0,119})$/i;
const looksLikeRule = /\b(?:ema|sma|close|closing price|moving average|volume|shares traded|golden cross|death cross|template)\b/i;
const nonSingleRule = /\b(?:not|no|never|without|except|exclude|avoid|unless|if|and|or|then|also|either|both|while|after|before|between|when|previous|preceding|prior|weekly|hourly|intraday|every|held|hold)\b|[,;]\s*[a-z]/i;
const unsupported = () => new MarketDataError(
  'RULE_UNSUPPORTED',
  'Use one exact daily price/EMA/SMA or volume comparison, or an exact built-in template ID. Pass a validated strategy for compound rules or unsupported expressions.',
);

function comparator(text: string): Comparator | null {
  switch (text.toLowerCase().replace(/^is\s+/, '').replace(/\s+/g, ' ')) {
    case 'above': case 'over': case '>': return 'gt';
    case 'below': case 'under': case '<': return 'lt';
    case 'at least': case '>=': return 'gte';
    case 'at most': case '<=': return 'lte';
    case 'cross above': case 'crosses above': return 'crossesAbove';
    case 'cross below': case 'crosses below': return 'crossesBelow';
    default: return null;
  }
}
const symbolDescription: Record<Comparator, string> = {
  gt: 'above', gte: 'at least', lt: 'below', lte: 'at most', crossesAbove: 'crosses above', crossesBelow: 'crosses below',
};

function moving(value: string): Rolling | null {
  const math = /^(ema|sma)\s*(?:\(\s*(\d{1,5})\s*\)|\s(\d{1,5}))$/i.exec(value);
  const daily = /^(\d{1,5})(?:[- ](?:day|bar)|\s+(?:day|bar))\s+(ema|sma)$/i.exec(value);
  if (math) return { type: math[1].toUpperCase() as 'EMA' | 'SMA', period: Number(math[2] ?? math[3]) };
  if (daily) return { type: daily[2].toUpperCase() as 'EMA' | 'SMA', period: Number(daily[1]) };
  return null;
}

function volumeAverage(value: string): Rolling | null {
  const math = /^(?:volume(?:[_ ]sma|\s+average))\s*\(\s*(\d{1,5})\s*\)$/i.exec(value);
  const daily = /^(?:(?:its|the)\s+)?(\d{1,5})(?:[- ](?:day|bar)|\s+(?:day|bar))\s+(?:average(?:\s+volume)?|(?:volume\s+(?:average|sma))|(?:simple\s+average\s+volume))$/i.exec(value);
  if (!math && !daily) return null;
  return { type: 'VOLUME_SMA', period: Number((math ?? daily)![1]) };
}

function operand(text: string, side: 'left' | 'right'): Operand | null {
  const value = text.trim();
  if (/^(?:the\s+)?(?:daily\s+)?(?:close|close price|closing price|price)$/i.test(value)) return 'close';
  if (/^(?:daily\s+)?(?:volume(?:\s+breakout)?|shares traded)$/i.test(value)) return 'volume';
  const ma = moving(value);
  if (ma) return ma;
  if (side !== 'right') return null;
  const vol = volumeAverage(value);
  if (vol) return vol;
  // Exactly one whole-share threshold; comma grouping must be standard or Indian.
  const whole = /^((?:\d{1,14}|[1-9]\d{0,2}(?:,\d{3}){1,4}|[1-9]\d?(?:,\d{2}){1,5},\d{3}))(?:\s+shares)?$/i.exec(value);
  return whole ? Number(whole[1].replace(/,/g, '')) : null;
}

function scale(x: Operand): 'price' | 'volume' {
  return x === 'volume' || typeof x === 'number' || (typeof x === 'object' && x.type === 'VOLUME_SMA') ? 'volume' : 'price';
}
function label(x: Operand): string {
  if (typeof x === 'number') return String(x) + ' shares';
  if (x === 'close') return 'Daily close';
  if (x === 'volume') return 'Daily volume';
  return x.type === 'VOLUME_SMA'
    ? x.period + '-bar volume average (including that bar)'
    : x.type + '(' + x.period + ')';
}
function ref(x: Exclude<Operand, number>): string {
  return typeof x === 'string' ? x : 'tool_' + x.type.toLowerCase() + '_' + x.period;
}

function requireSymbol(symbolId: number) {
  const symbol = Number.isSafeInteger(symbolId) ? ALL_SYMBOLS.find(s => s.id === symbolId) : undefined;
  if (!symbol) throw new MarketDataError('UNKNOWN_SYMBOL', 'No bundled instrument has that symbol ID.');
  return { symbolId, instrumentId: 'legacy:' + symbolId, ticker: symbol.ticker, timeframe: '1D' as const };
}

function validated(raw: StrategyAST, pattern: string): ExactMarketRule {
  const checked = validateStrategy(raw);
  if (!checked.success || !checked.data) throw unsupported();
  return { method: 'local_rule', pattern, candidates: [{name: checked.data.name, strategy: checked.data}] };
}

/** No model, requests, scans or jobs. This compiles one explicit predicate or an exact preset ID. */
export function parseExactRule(text: string, symbolId: number): ExactMarketRule | null {
  if (typeof text !== 'string' || text.length > RULE_LIMIT) throw unsupported();
  const raw = text.trim().replace(/[.?!]+$/, '').replace(/[\u2010-\u2015]/g, '-').replace(/\s+/g, ' ');
  if (!raw) return null;
  const requestedTemplate = templateForm.exec(raw);
  if (requestedTemplate) {
    const found = STRATEGY_TEMPLATES.find(item => item.id.toLowerCase() === requestedTemplate[1].toLowerCase());
    if (found) return validated({ ...found.strategy, universe: requireSymbol(symbolId) }, 'Built-in template: ' + found.id);
    if (/^template\b|^use template\b|_/i.test(raw)) throw new MarketDataError('UNKNOWN_TEMPLATE', 'That template ID is not available. List the built-in strategies and use an exact ID.');
  }
  if (!looksLikeRule.test(raw)) return null;
  if (nonSingleRule.test(raw)) throw unsupported();
  const match = spoken.exec(raw) ?? symbolic.exec(raw);
  if (!match) throw unsupported();
  const left = operand(match[1], 'left'), right = operand(match[3], 'right'), op = comparator(match[2]);
  if (left === null || right === null || !op || typeof left === 'number' || scale(left) !== scale(right)) throw unsupported();
  if ((left === 'volume' && right === 'volume')
    || (typeof right !== 'number' && ref(left) === ref(right))) {
    throw new MarketDataError('RULE_CONFLICT', 'The two sides compare the same series. Choose a different completed-window measurement.');
  }
  if (typeof right === 'number' && (right < 1 || right > MAX_VOLUME)) {
    throw new MarketDataError('RULE_OUT_OF_RANGE', 'Use a whole-share volume threshold between 1 and 1 trillion.');
  }
  const indicators: IndicatorConfig[] = [];
  for (const value of [left, right]) {
    if (typeof value !== 'object') continue;
    if (!Number.isInteger(value.period) || value.period < 2 || value.period > MAX_PERIOD) {
      throw new MarketDataError('RULE_OUT_OF_RANGE', 'Moving-average periods must be from 2 to 252 completed daily bars.');
    }
    indicators.push({id: ref(value), type: value.type, params: { period: value.period } });
  }
  const volume = scale(left) === 'volume';
  const pattern = volume ? 'Daily volume comparison'
    : (op === 'crossesAbove' || op === 'crossesBelow') ? 'Daily moving-average crossover' : 'Daily moving-average trend';
  const preset = STRATEGY_TEMPLATES.find(item => item.id === 'reliance_supertrend_ema_volume');
  if (!preset) throw unsupported();
  return validated({
    ...preset.strategy,
    name: label(left) + ' ' + symbolDescription[op] + ' ' + label(right),
    description: 'One daily research entry, evaluated on completed bars. No exit predicate was supplied. Risk, sizing, execution and cost settings are template assumptions, not a user instruction.',
    universe: requireSymbol(symbolId),
    indicators,
    rules: { entry: [{
      id: 'tool_entry', leftIndicator: ref(left), operator: op,
      ...(typeof right === 'number' ? { rightValue: right } : { rightIndicator: ref(right) }),
    }], exit: [] },
  }, pattern);
}
