import { INDICATOR_REGISTRY, legacyOutputNames, RESERVED_SERIES } from '../shared/strategy/registry';
import { validateStrategy } from '../shared/strategy/schema';
import type { RuleLookback, RuleNode, RuleOperator, StrategyAST } from '../shared/strategy/types';

export type VisitorRuleEditResult = { next: StrategyAST; summary: string } | { clarify: string } | null;

const clarify = (message: string): { clarify: string } => ({ clarify: message });
const ruleExample = 'Give one complete rule, for example “Add entry rule: close crosses above ema20” using an operand ID from your Builder.';
const indicatorExample = 'Give one indicator ID, its exact parameter label, and one number, for example “Set indicator ema20 period to 30”.';
const action = '(?:add|insert|replace|change|edit|set|remove|delete)';
const target = '(?:(?:(?:my|the|this|an?)\\s+)?(?:entry|exit)\\s+(?:rule|condition)s?|(?:(?:my|the|this|an?)\\s+)?(?:builder\\s+)?(?:rule|condition)s?)';
const ruleIntent = new RegExp('^' + action + '\\s+' + target + '(?:\\b|$)', 'i');
const indicatorIntent = /^(?:set|change|edit|update)\s+(?:(?:my|the|this)\s+)?(?:indicator\b|[A-Za-z][A-Za-z0-9_]*\s+of\s+(?:the\s+)?indicator\b)/i;
const negation = /^(?:(?:no[, ]+)?(?:do not|don['’]t|never|avoid|not)|no[,\s]+)\s*/i;
const numeric = '[+-]?(?:\\d{1,13}(?:\\.\\d{1,8})?|\\.\\d{1,8})';
const numericOnly = new RegExp('^' + numeric + '$');
const operand = '(?:(?:constant\\s+)?' + numeric + '|[A-Za-z][A-Za-z0-9_]*)';
const comparison = [
  ['crosses above', 'crossesAbove', ['crosses\\s+above']],
  ['crosses below', 'crossesBelow', ['crosses\\s+below']],
  ['at least', 'gte', ['greater\\s+(?:than\\s+)?or\\s+equal(?:s|\\s+to)?', 'at\\s+least', '>=', '≥']],
  ['at most', 'lte', ['less\\s+(?:than\\s+)?or\\s+equal(?:s|\\s+to)?', 'at\\s+most', '<=', '≤']],
  ['approximately equals', 'approxEq', ['approximately\\s+equal(?:s|\\s+to)?', 'roughly\\s+equals', '~=', '≈']],
  ['exactly equals', 'eq', ['exactly\\s+equal(?:s|\\s+to)?', 'equals', '==?']],
  ['greater than', 'gt', ['greater\\s+than', 'above', '>']],
  ['less than', 'lt', ['less\\s+than', 'below', '<']],
] as const satisfies readonly (readonly [string, RuleOperator, readonly string[]])[];
const symbolic = /^[<>=~≥≤≈]/;
const comparisons = comparison.map(([, , patterns]) => '(' + patterns.map(pattern =>
  symbolic.test(pattern) ? '\\s*' + pattern + '\\s*' : '\\s+' + pattern + '\\s+',
).join('|') + ')').join('|');
const ruleBody = new RegExp('^(' + operand + ')(?:' + comparisons + ')(' + operand + ')$', 'i');
const currentWindow = /\s+(?:on|for)\s+(?:the\s+)?current\s+completed\s+bar$/i;
const previousWindow = /\s+(?:(?:in|on)\s+any\s+(?:of\s+)?(?:the\s+)?(?:preceding|previous)\s+(\d{1,4})\s+(?:completed\s+)?bars?|lookback(?:\s+of)?\s+(\d{1,4})\s+bars?)$/i;
const toleranceSuffix = new RegExp('\\s+(?:with\\s+(?:absolute\\s+)?tolerance(?:\\s+of)?\\s+|(?:±|\\+/-)\\s*)(' + numeric + ')$', 'i');

function numberValue(text: string): number | undefined {
  if (!numericOnly.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) && Math.abs(value) <= 1e12 ? value : undefined;
}

function stage(candidate: StrategyAST, summary: string): Exclude<VisitorRuleEditResult, null> {
  // Validate the full strategy including units and indicator cross-constraints.
  // Return a detached copy of the exact edit, not a migration that can rewrite
  // unrelated legacy fields, aliases or the current draft's revision.
  const validation = validateStrategy(candidate);
  return validation.success
    ? { next: structuredClone(candidate), summary }
    : clarify('That edit would make the daily Builder draft invalid. Check the operand units and Builder settings; no draft was prepared.');
}

type Group = keyof StrategyAST['rules'];
type Operand = { label: string; series?: string; constant?: number };

function operandValue(raw: string, allowed: ReadonlySet<string>): Operand | undefined {
  const text = raw.replace(/^constant\s+/i, '');
  const constant = numberValue(text);
  if (constant !== undefined) return { label: String(constant), constant };
  return allowed.has(raw) ? { label: raw, series: raw } : undefined;
}

function parseRule(text: string, strategy: StrategyAST): { rule: RuleNode; label: string } | { clarify: string } {
  let rest = text;
  let lookback: RuleLookback | undefined;
  const previous = previousWindow.exec(rest);
  if (previous) {
    const bars = Number(previous[1] ?? previous[2]);
    if (bars < 1 || bars > 252) return clarify('Use 1 to 252 preceding completed bars. This window excludes the current bar.');
    lookback = { bars, includeCurrent: false, match: 'any' };
    rest = rest.slice(0, previous.index);
  } else rest = rest.replace(currentWindow, '');

  const toleranceClause = toleranceSuffix.exec(rest);
  const tolerance = toleranceClause ? numberValue(toleranceClause[1]) : undefined;
  if (toleranceClause) rest = rest.slice(0, toleranceClause.index);

  const body = ruleBody.exec(rest);
  if (!body) return clarify(ruleExample + ' Use “in any of the preceding 20 completed bars” for a lookback.');
  const comparisonIndex = body.slice(2, 2 + comparison.length).findIndex(part => part !== undefined);
  if (comparisonIndex < 0) return clarify(ruleExample);
  const [comparisonLabel, operator] = comparison[comparisonIndex];

  if (operator === 'approxEq' && (tolerance === undefined || tolerance <= 0))
    return clarify('Approximate equality needs a positive absolute tolerance, for example “approximately equals 55 with tolerance 0.5”.');
  if (operator !== 'approxEq' && toleranceClause)
    return clarify('Use a tolerance only with “approximately equals”, or remove it for an exact comparison.');

  const allowed = new Set<string>(RESERVED_SERIES);
  for (const indicator of strategy.indicators)
    for (const output of Object.keys(legacyOutputNames(indicator))) allowed.add(output);
  const left = operandValue(body[1], allowed), right = operandValue(body[2 + comparison.length], allowed);
  if (!left || !right)
    return clarify('Use exact operand IDs shown in Builder (for example close or ema20) or a plain numeric constant up to 1 trillion in magnitude.');

  const rule: RuleNode = {
    leftIndicator: left.series ?? '__constant',
    ...(left.constant === undefined ? {} : { leftValue: left.constant }),
    operator,
    ...(right.constant === undefined ? { rightIndicator: right.series! } : { rightValue: right.constant }),
    ...(operator === 'eq' ? { equality: 'exact' } : {}),
    ...(operator === 'approxEq' ? { absoluteTolerance: tolerance! } : {}),
    ...(lookback ? { lookback } : {}),
  };
  const label = left.label + ' ' + comparisonLabel + ' ' + right.label
    + (operator === 'approxEq' ? ' (absolute tolerance ' + tolerance + ')' : '')
    + (lookback ? ' in any of the preceding ' + lookback.bars + ' completed ' + (lookback.bars === 1 ? 'bar, excluding the current bar' : 'bars, excluding the current bar') : ' on the current completed bar');
  return { rule, label };
}

function positiveIndex(raw: string): number {
  return /^[1-9]\d{0,2}$/.test(raw) ? Number(raw) : -1;
}

function proposeRule(strategy: StrategyAST, kind: 'add' | 'replace' | 'remove', group: Group, rawIndex?: string, body?: string): VisitorRuleEditResult {
  const existing = strategy.rules[group];
  const index = rawIndex === undefined ? existing.length + 1 : positiveIndex(rawIndex);
  const max = existing.length + (kind === 'add' ? 1 : 0);
  if (index < 1 || index > max)
    return clarify(max ? 'Use a ' + group + ' rule number from 1 to ' + max + ' as shown in Builder.' : 'There are no ' + group + ' rules to ' + kind + '.');
  if (kind === 'remove' && group === 'entry' && existing.length === 1)
    return clarify('A strategy must have at least one entry rule. Replace entry rule 1 instead.');

  const rules = [...existing];
  if (kind === 'remove') {
    rules.splice(index - 1, 1);
    return stage({ ...strategy, rules: { ...strategy.rules, [group]: rules } },
      'Remove ' + group + ' rule ' + index + '. Other conditions stay unchanged.');
  }
  const parsed = parseRule(body ?? '', strategy);
  if ('clarify' in parsed) return parsed;
  if (kind === 'replace') {
    const id = existing[index - 1].id;
    rules[index - 1] = { ...parsed.rule, ...(id ? { id } : {}) };
  } else rules.splice(index - 1, 0, parsed.rule);
  return stage({ ...strategy, rules: { ...strategy.rules, [group]: rules } },
    (kind === 'add' ? 'Add' : 'Replace') + ' ' + group + ' rule ' + index + ': ' + parsed.label + '.');
}

function proposeIndicator(strategy: StrategyAST, id: string, parameter: string, rawValue: string): VisitorRuleEditResult {
  const matches = strategy.indicators.filter(indicator => indicator.id === id);
  if (matches.length !== 1) return clarify('Use one exact indicator ID as shown in Builder. No unique match was found.');
  const current = matches[0];
  const registered = INDICATOR_REGISTRY[current.type];
  if (!registered || !Object.hasOwn(registered.defaults, parameter))
    return clarify('Choose a parameter listed on indicator ' + id + ' in Builder.');
  const value = numberValue(rawValue);
  if (value === undefined) return clarify(indicatorExample);
  if (value === current.params[parameter]) return clarify('Indicator ' + id + ' already uses that ' + parameter + '.');
  const params = { ...current.params, [parameter]: value };
  if (!registered.params.safeParse(params).success)
    return clarify('That number is outside the permitted settings for ' + id + ' ' + parameter + ' or conflicts with its other parameters.');
  const indicators = strategy.indicators.map(item => item === current ? { ...item, params } : item);
  return stage({ ...strategy, indicators }, 'Set indicator ' + id + ' ' + parameter + ' to ' + value + '. Rule definitions stay unchanged.');
}

/**
 * Translate one precise Builder command into a detached, validated proposal.
 * This never applies, saves, navigates, requests data, or runs a backtest.
 * The caller owns explicit review and stale-revision checks before applying.
 */
export function visitorRuleEdit(text: string, strategy: StrategyAST): VisitorRuleEditResult {
  const line = text.trim().replace(/^(?:(?:please|(?:can|could|would)\s+you)\s+)+/i, '');
  const positive = line.replace(negation, '');
  const hasRule = ruleIntent.test(positive), hasIndicator = indicatorIntent.test(positive);
  if (!hasRule && !hasIndicator) return null;
  if (line !== positive) return clarify('No change was prepared. Ask for one Builder edit only when you want it.');
  if (line.length > 400 || /[;\r\n]/.test(line)) return clarify('Give one Builder edit at a time. No draft was prepared.');
  const command = line.replace(/[.!?]$/, '').trim();

  if (hasIndicator) {
    const idFirst = /^(?:set|change|edit|update)\s+(?:(?:my|the|this)\s+)?indicator\s+([A-Za-z][A-Za-z0-9_]*)\s+([A-Za-z][A-Za-z0-9_]*)\s*(?:\s+to\s+|=\s*)(.+)$/i.exec(command);
    const paramFirst = /^(?:set|change|edit|update)\s+(?:the\s+)?([A-Za-z][A-Za-z0-9_]*)\s+of\s+(?:the\s+)?indicator\s+([A-Za-z][A-Za-z0-9_]*)\s+to\s+(.+)$/i.exec(command);
    if (idFirst) return proposeIndicator(strategy, idFirst[1], idFirst[2], idFirst[3]);
    if (paramFirst) return proposeIndicator(strategy, paramFirst[2], paramFirst[1], paramFirst[3]);
    return clarify(indicatorExample);
  }

  const add = /^(?:add|insert)\s+(?:(?:an?|the|my|this)\s+)?(entry|exit)\s+(?:rule|condition)(?:\s+#?(\d+))?(?:\s*(?::|=)\s*|\s+(?:when|where|if)\s+)(.+)$/i.exec(command);
  if (add) return proposeRule(strategy, 'add', add[1].toLowerCase() as Group, add[2], add[3]);
  const replace = /^(?:replace|change|edit|set)\s+(?:(?:the|my|this)\s+)?(entry|exit)\s+(?:rule|condition)\s+#?(\d+)(?:(?:\s+(?:with|to)\s*[:=]?\s+)|(?:\s*[:=]\s*))(.+)$/i.exec(command);
  if (replace) return proposeRule(strategy, 'replace', replace[1].toLowerCase() as Group, replace[2], replace[3]);
  const remove = /^(?:remove|delete)\s+(?:(?:the|my|this)\s+)?(entry|exit)\s+(?:rule|condition)\s+#?(\d+)$/i.exec(command);
  if (remove) return proposeRule(strategy, 'remove', remove[1].toLowerCase() as Group, remove[2]);
  return clarify(ruleExample + ' For replacement or removal, give its entry/exit side and visible rule number.');
}
