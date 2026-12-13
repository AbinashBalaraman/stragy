import { legacyOutputNames, RESERVED_SERIES } from '../shared/strategy/registry';
import { renderRuleInPlainLanguage } from '../shared/strategy/renderPlainLanguage';
import { validateStrategy } from '../shared/strategy/schema';
import type { IndicatorConfig, RuleNode, StrategyAST, SymbolMeta } from '../shared/strategy/types';
import type { VisitorEditResult } from './visitorEdits';
import { visitorRuleEdit } from './visitorRules';

type Side = 'entry' | 'exit';
const hint = 'Try “Build a daily strategy on TCS with entry RSI(14) below 30, exit RSI(14) above 65, stop loss 2%”.';
const clarify = (message: string) => ({ clarify: message });
const create = /^(?:build|create|make|draft|design|write) (?:me )?(?:(?:a|an|my|the|new) )*(?:(?:daily|1d) )?(?:(?:rsi|sma|ema) )?(?:backtest |trading )?strategy\b/i;
const replace = /^(?:modify|change|adjust|update|set|replace|edit) (?:my |the |this )?(?:(?:draft|backtest|strategy) )?(entry|exit)(?: rule| condition| threshold)? (?:to|with|when) (.+)$/i;
const sideLabel = /^(entry|enter|buy|exit|sell)(?: rule| condition)?(?: *: *| (?:when |if |at )?)(.+)$/i;
const unsupported = /\b(?:not|never|don['’]t|avoid|except|unless|before|after|later|cancel|ignore|without|then|instead|short|place|order|apply|save|run|delete|publish)\b/i;
const timing = /\b(?:intraday|weekly|monthly|hourly|minute|minutes|\d+ *(?:m|h|w|mins?|hours?|weeks?))\b/i;
const decimal = /^\d{1,10}(?:\.\d{1,6})?$/;

function display(r: RuleNode, s: StrategyAST) {
  return renderRuleInPlainLanguage(r, s.indicators);
}

// A period written in the request is a definition, not an arbitrary Builder
// ID. Never attach it to a different indicator just because the ID looks right.
function resolveExpression(body: string, s: StrategyAST): string {
  return body.replace(/\b(close|open|high|low|volume)\b/gi, value => value.toLowerCase())
    .replace(/\b(?:is )?(above|below|greater than|less than|at least|at most)\b/gi, (_, op: string) => op)
    .replace(/\b(RSI|EMA|SMA|ATR|HIGHEST|LOWEST|VOLUME_SMA) *(?:\( *(\d{1,3}) *\)|(\d{1,3})\b)/gi,
      (_, raw: string, p: string, q: string) => {
        const type = raw.toUpperCase() as IndicatorConfig['type'];
        const period = Number(p ?? q);
        if (period < 1 || period > 252) return '?';
        const same = s.indicators.find(i => i.type === type && i.params.period === period);
        if (same) return same.id;
        const used = new Set<string>(RESERVED_SERIES);
        for (const i of s.indicators) for (const id of Object.keys(legacyOutputNames(i))) used.add(id);
        const root = type.toLowerCase() + period;
        let id = root;
        for (let i = 2; used.has(id); i++) id = root + '_' + i;
        s.indicators.push({ id, type, params: { period } });
        return id;
      });
}

// Delegate comparison, lookback, operand unit checks, and rule ID handling to
// the Builder's own grammar. Work only on a detached draft until ALL parts pass.
function writeRule(s: StrategyAST, side: Side, body: string, editing: boolean): Exclude<VisitorEditResult, null> {
  if (editing && s.rules[side].length !== 1)
    return clarify('Choose the numbered ' + side + ' rule in this draft; I will not replace a whole group.');
  let expr = resolveExpression(body, s);
  const prior = s.rules[side][0];
  if (editing && decimal.test(expr)) {
    if (!prior || prior.rightValue === undefined || prior.leftValue !== undefined || prior.lookback || prior.absoluteTolerance !== undefined)
      return clarify('Please give the complete ' + side + ' rule, not just a number.');
    const op = { gt: '>', lt: '<', gte: '>=', lte: '<=', eq: '==', approxEq: '~=', crossesAbove: 'crosses above', crossesBelow: 'crosses below' };
    expr = prior.leftIndicator + ' ' + op[prior.operator] + ' ' + expr;
  }
  const command = (editing ? 'Replace ' + side + ' rule 1: ' : 'Add ' + side + ' rule: ') + expr;
  const parsed = visitorRuleEdit(command, s);
  if (!parsed || 'clarify' in parsed)
    return clarify('I could not verify the ' + side + ' condition. Specify compatible fields and explicit periods, e.g. “close crosses above EMA(20)” or “RSI(14) below 30”.');
  const rule = parsed.next.rules[side].at(-1)!;
  if (rule.leftValue !== undefined || rule.leftIndicator === rule.rightIndicator)
    return clarify('Compare a price or indicator on the left with a different field or threshold.');
  if (s.indicators.some(i => i.id === rule.leftIndicator && i.type === 'RSI') && rule.rightValue !== undefined &&
      (rule.rightValue < 0 || rule.rightValue > 100))
    return clarify('Use an RSI threshold between 0 and 100.');
  return { next: parsed.next, summary: 'Set ' + side + ' to ' + display(rule, parsed.next) + '. Other rules and risk settings stay unchanged.' };
}

function percent(raw: string) {
  const m = /^(\d{1,3}(?:\.\d{1,4})?) *(?:%|percent)$/i.exec(raw);
  return m && +m[1] > 0 && +m[1] <= 100 ? +m[1] : undefined;
}

/**
 * Compile an explicit strategy request into a proposal only. No I/O, model
 * output, execution, approval, browser storage, or mutation of the source.
 */
export function strategyWorkflow(text: string, base: StrategyAST, symbols: readonly SymbolMeta[], extending = false): VisitorEditResult {
  const line = text.trim().replace(/\s+/g, ' ').replace(/[.!?]$/, '').replace(/^(?:(?:please|(?:can|could|would) you) )+/i, '');
  const positive = line.replace(/^(?:do not|don['’]t|never|avoid|cancel) /i, '');
  const first = create.exec(positive);
  const change = replace.exec(positive);
  const stop = extending && /^(?:modify|change|set|adjust|update|move) (?:the |my )?stop(?:[- ]loss)? (?:to|at) (.+)$/i.exec(positive);
  if (!first && !change && !stop) {
    if (/^(?:build|create|make|draft|design|write) .{0,75}\bstrategy\b/i.test(positive) && timing.test(line))
      return clarify('Only daily backtests are available here. I did not substitute a different timeframe.');
    if (/^(?:change|modify|edit|adjust|update) (?:my |the |this )?(?:strategy |backtest )?rules?\b/i.test(positive))
      return clarify('Which rule? For example, “Change the exit to RSI(14) above 70” or “Replace entry rule 1 with close above ema20”.');
    return null;
  }
  if (line !== positive || line.length > 1000 || unsupported.test(line))
    return clarify('No draft change made. Give only the intended research rules and review them before running anything.');
  if (timing.test(line)) return clarify('Only daily backtests are available here. I did not substitute a different timeframe.');
  if (change) return writeRule(structuredClone(base), change[1].toLowerCase() as Side, change[2], true);
  if (stop) {
    const value = percent(stop[1]);
    if (!value) return /\b(?:points?|atr)\b/i.test(stop[1]) ? null : clarify('Give a single stop as a positive percentage up to 100%.');
    const next = structuredClone(base);
    next.risk.stopLoss = {type:'percent', value};
    return validateStrategy(next).success ? {next, summary:'Set stop loss to ' + value + '%. Other rules and risk settings stay unchanged.'}
      : clarify('Check the current Builder settings before changing the stop.');
  }
  if (!first) return null;
  if (extending) return clarify('A draft is pending. Apply or dismiss it before starting a new strategy.');
  const request = /^(?:on|for) ((?:(?:NSE|BSE):)?[A-Za-z0-9][A-Za-z0-9&._-]{0,36})(?: (?:on )?(?:daily|1D)(?: candles| bars| timeframe)?)?(?: *[:,;] *| (?:with |where )?)(.+)$/i.exec(line.slice(first[0].length).trim());
  if (!request) return clarify('Which ticker and exact entry, exit and stop should I use? ' + hint);
  const [ticker, exchange] = request[1].toUpperCase().split(':').reverse();
  const matches = symbols.filter(x => x.ticker.toUpperCase() === ticker && (!exchange || exchange === x.exchange));
  if (matches.length !== 1 || symbols.filter(s => s.id === matches[0].id).length !== 1)
    return clarify('Choose one exact ticker from the loaded catalog, such as NSE:TCS. No symbol was guessed.');
  const symbol = matches[0];
  const sameInstrument = base.universe.symbolId === symbol.id;
  if (sameInstrument && ((base.universe.ticker && base.universe.ticker.toUpperCase() !== ticker) ||
      (base.universe.metadata && base.universe.metadata.exchange !== symbol.exchange)))
    return clarify('The loaded catalog and current instrument disagree. Refresh the Builder instrument before continuing.');
  const parts = request[2].split(/ *[,;] *(?:and )?| (?:and |with )/i);
  const rules: Record<Side, string[]> = {entry:[], exit:[]};
  let stopLoss: number | undefined, target: number | undefined, side: Side | undefined;
  for (const part of parts) {
    const labelled = sideLabel.exec(part);
    const risk = /^(?:a )?(stop[- ]?loss|stop|take[- ]profit|target)(?: *: *| (?:at |of |to )?)(.+)$/i.exec(part);
    const reversed = /^(?:a )?(\d+(?:\.\d+)? *%) (stop[- ]?loss|stop|take[- ]profit|target)$/i.exec(part);
    if (labelled) {
      side = /^(entry|enter|buy)$/i.test(labelled[1]) ? 'entry' : 'exit';
      rules[side].push(labelled[2]);
    } else if (risk || reversed) {
      const amount = percent(risk?.[2] ?? reversed![1]);
      const isStop = /^stop/i.test(risk?.[1] ?? reversed![2]);
      if (amount === undefined || (isStop ? stopLoss : target) !== undefined)
        return clarify('Give each stop and target only once, as a positive percentage up to 100%.');
      if (isStop) stopLoss = amount;
      else target = amount;
      side = undefined;
    } else if (side && part) rules[side].push(part);
    else return clarify('I could not verify all of those instructions. ' + hint);
  }
  if (!rules.entry.length || !rules.exit.length || !stopLoss)
    return clarify('Please include an explicit entry, exit and percentage stop loss in the same request. ' + hint);
  if (rules.entry.length + rules.exit.length > 8) return clarify('Use at most eight conditions in one request.');
  let next: StrategyAST = {
    name: ticker + ' daily strategy', version: 2,
    universe:{symbolId:symbol.id, instrumentId:'legacy:' + symbol.id, ticker, timeframe:'1D',
      ...(sameInstrument && base.universe.metadata ? {metadata:structuredClone(base.universe.metadata)} : {})},
    indicators:[], rules:{entry:[],exit:[]},
    risk:{...structuredClone(base.risk), stopLoss:{type:'percent', value:stopLoss}, takeProfit:target ? {type:'percent',value:target} : null, trailingStop:null},
    execution:structuredClone(base.execution), costs:structuredClone(base.costs),
  };
  for (const group of ['entry','exit'] as const) for (const body of rules[group]) {
    const result = writeRule(next, group, body, false);
    if ('clarify' in result) return result;
    next = result.next;
  }
  const family = /\b(rsi|ema|sma) (?:trading |backtest )?strategy/i.exec(first[0]);
  if (family && !next.indicators.some(i => i.type === family[1].toUpperCase()))
    return clarify('Include the named indicator and its period in an entry or exit rule.');
  const describe = (group:Side) => next.rules[group].map(r=>display(r,next)).join(' AND ');
  return {next, summary: symbol.exchange + ':' + ticker + ' · daily, long only. Entry: ' + describe('entry') +
    '. Exit: ' + describe('exit') + '. Stop: ' + stopLoss + '%. ' + (target ? 'Target: ' + target + '%.' : 'No profit target.') +
    ' No trailing stop. Uses Builder sizing, drawdown limit, costs and execution. Nothing ran.'};
}
