import { INDICATOR_REGISTRY, legacyOutputNames, RESERVED_SERIES, type RegisteredIndicatorType } from '../shared/strategy/registry';
import { validateStrategy } from '../shared/strategy/schema';
import type { IndicatorConfig, RiskControls, StrategyAST } from '../shared/strategy/types';

export type VisitorControlEdit = { next: StrategyAST; summary: string } | { clarify: string } | null;
const clarify = (message: string) => ({ clarify: message });
const invalidDraft = 'That would not produce a valid daily strategy. Check the Builder inputs first.';
const oneEdit = 'Ask for one Builder edit at a time. No draft was prepared.';
const number = '[+-]?\\d{1,7}(?:\\.\\d{1,4})?';
const numeric = new RegExp('^' + number + '$');
const indicatorID = '[A-Za-z][A-Za-z0-9_]{0,63}';
const controlled = 'stop[- ]loss(?: ATR period)?|take[- ]profit|trailing stop(?: ATR period| activation(?: excursion)?)?|trailing activation(?: excursion)?|(?:(?:max(?:imum)? )?drawdown)(?: cutoff)?|(?:fixed )?(?:quantity|qty)|position siz(?:e|ing)|(?:position )?allocation(?: percent(?:age)?)?|(?:stop[- ]risk|risk) (?:per trade|percent(?:age)?)';
const setControl = new RegExp('^(?:set|change|update|adjust) (?:(?:the|my|this) )?(' + controlled + ')(?: to(?: (.*))?)?$', 'i');
const setHead = new RegExp('^(?:set|change|update|adjust) (?:(?:the|my|this) )?(?:' + controlled + ')\\b', 'i');
const riskToggle = 'take[- ]profit|trailing stop(?: activation)?|trailing activation|(?:max(?:imum)? )?drawdown(?: cutoff)?';
const offControl = new RegExp('^(?:disable|remove|turn off|clear) (?:(?:the|my) )?(' + riskToggle + ')$', 'i');
const offHead = new RegExp('^(?:disable|remove|turn off|clear) (?:(?:the|my) )?(?:' + riskToggle + ')\\b', 'i');
const onControl = /^(?:enable|turn on) (?:(?:the|my) )?(take[- ]profit|trailing stop)(?: (?:at|to) (.*))?$/i;
const onHead = /^(?:enable|turn on) (?:(?:the|my) )?(?:take[- ]profit|trailing stop)\b/i;

const types = Object.keys(INDICATOR_REGISTRY).filter(key => key !== 'RSI');
const typePattern = types.sort((a, b) => b.length - a.length).map(key => key.replaceAll('_', '(?:_| )')).join('|');
const addHead = new RegExp('^(?:add|insert) (?:(?:an?|one) )?(?:default |indicator )?(?:' + typePattern + ')\\b', 'i');
const periodHead = new RegExp('^(?:add|insert) (?:(?:an?|one) )?[+-]?\\d+(?:\\.\\d+)?[- ](?:period|day|session) (?:' + typePattern + ')\\b', 'i');
const addIndicator = new RegExp('^(?:add|insert) (?:(?:an?|one) )?(?:(default) )?(?:indicator )?(' + typePattern
  + ')(?: indicator)?(?: *(?:\\(([^()]*)\\)|with (?:a )?period(?: of)? (' + number + ')|(with (?:the )?defaults?)))?(?: (?:as|with id) (' + indicatorID + '))?$', 'i');
const addByPeriod = new RegExp('^(?:add|insert) (?:(?:an?|one) )?(' + number + ')[- ](?:period|day|session) ('
  + typePattern + ')(?: indicator)?(?: (?:as|with id) (' + indicatorID + '))?$', 'i');
const removeHead = /^(?:remove|delete) (?:(?:the|my) )?indicator\b/i;
const removeIndicator = new RegExp('^(?:remove|delete) (?:(?:the|my) )?indicator (?:(?:with )?id )?(' + indicatorID + ')$', 'i');
const compound = /[;\r\n]|\b(?:and|then|also|or|unless|except|before|if|after)\b/i;
const isControl = (text: string) => [setHead, offHead, onHead, addHead, periodHead, removeHead].some(re => re.test(text));

function stage(base: StrategyAST, patch: Partial<StrategyAST>, summary: string): VisitorControlEdit {
  const checked = validateStrategy({ ...base, ...patch });
  return checked.success && checked.data ? { next: checked.data, summary } : clarify(invalidDraft);
}
const stageRisk = (base: StrategyAST, patch: Partial<RiskControls>, summary: string) =>
  stage(base, { risk: { ...base.risk, ...patch } }, summary);

function disable(base: StrategyAST, field: string): VisitorControlEdit {
  if (field.startsWith('take')) {
    if (!base.risk.takeProfit) return clarify('Take profit is already disabled.');
    return stageRisk(base, { takeProfit: null }, 'Disable take profit.');
  }
  if (field.includes('drawdown')) {
    if (base.risk.maxDrawdownCutoff == null) return clarify('The drawdown cutoff is already disabled.');
    return stageRisk(base, { maxDrawdownCutoff: null }, 'Disable the drawdown cutoff.');
  }
  if (!base.risk.trailingStop) return clarify('The trailing stop is already disabled.');
  if (field.includes('activation')) {
    if (!base.risk.trailingStop.activation) return clarify('The trailing stop already has no activation threshold.');
    return stageRisk(base, { trailingStop: { ...base.risk.trailingStop, activation: 0 } }, 'Remove the trailing activation threshold. The trailing stop stays enabled.');
  }
  return stageRisk(base, { trailingStop: null }, 'Disable the trailing stop and its activation threshold.');
}

function riskSetting(base: StrategyAST, field: string, amount: string, enabling: boolean): VisitorControlEdit {
  const isStop = field.startsWith('stop loss');
  const isTarget = field === 'take profit';
  const isTrail = field.startsWith('trailing');
  const existing = isStop ? base.risk.stopLoss : base.risk.trailingStop;
  if (/^(?:off|disabled)$/i.test(amount) && (isTarget || isTrail || field.includes('drawdown')) && !field.endsWith('atr period')) {
    return disable(base, field);
  }

  const percent = new RegExp('^(' + number + ') *(?:%|percent)$', 'i').exec(amount);
  const pct = percent ? Number(percent[1]) : NaN;
  if (field.includes('drawdown')) {
    if (!(pct > 0 && pct <= 100)) return clarify('Give a drawdown cutoff from above 0% to 100%, or say “Disable drawdown cutoff”.');
    return stageRisk(base, { maxDrawdownCutoff: pct }, 'Set the peak-to-trough drawdown cutoff to ' + pct + '%.');
  }
  if (isTrail && field.includes('activation')) {
    if (!base.risk.trailingStop) return clarify('Set a trailing-stop distance first. No trailing stop was enabled.');
    if (!(pct >= 0)) return clarify('Give a non-negative activation percentage, for example “Set trailing activation to 3%”.');
    return stageRisk(base, { trailingStop: { ...base.risk.trailingStop, activation: pct } },
      pct === 0 ? 'Remove the trailing activation threshold. The trailing stop stays enabled.'
        : 'Set the trailing stop to activate after a ' + pct + '% favorable move.');
  }
  if ((isStop || isTrail) && field.endsWith('atr period')) {
    if (existing?.type !== 'atr') return clarify('That stop does not use ATR. Specify an ATR distance and period, for example “Set stop loss to 2×ATR(14)”.');
    const period = /^\d{1,5}$/.test(amount) ? Number(amount) : NaN;
    if (!(period >= 1 && period <= 10000)) return clarify('Give a whole ATR period from 1 to 10,000 daily bars.');
    return stageRisk(base, isStop ? { stopLoss: { ...base.risk.stopLoss, atrPeriod: period } }
      : { trailingStop: { ...base.risk.trailingStop!, atrPeriod: period } }, 'Set the ' + (isStop ? 'stop-loss' : 'trailing-stop') + ' ATR period to ' + period + ' daily bars.');
  }
  if (isStop || isTarget || isTrail) {
    const points = new RegExp('^(' + number + ') (?:price )?points?$', 'i').exec(amount);
    const atr = new RegExp('^(' + number + ') *(?:x|×|times) *ATR\\( *(\\d{1,5}) *\\)$', 'i').exec(amount);
    const multiple = new RegExp('^(' + number + ') *(?:R|(?:x|×|times) *(?:the )?initial stop[- ]distance)$', 'i').exec(amount);
    const distance = points ? { type: 'points' as const, value: Number(points[1]) }
      : atr && !isTarget ? { type: 'atr' as const, value: Number(atr[1]), atrPeriod: Number(atr[2]) }
      : multiple && isTarget ? { type: 'rr' as const, value: Number(multiple[1]) }
      : enabling && percent && pct <= 100 ? { type: 'percent' as const, value: pct } : undefined;
    if (!distance || !(distance.value > 0) || distance.type === 'atr' && !(distance.atrPeriod >= 1 && distance.atrPeriod <= 10000)) {
      return clarify(isTarget ? 'Give a target in price points or initial stop multiples, for example “Set take profit to 2R”.'
        : 'Give a distance in price points or an ATR multiple with its period, for example “Set stop loss to 2×ATR(14)”.');
    }
    const name = isStop ? 'stop loss' : isTarget ? 'take profit' : 'trailing stop';
    const phrase = distance.type === 'points' ? distance.value + ' price points'
      : distance.type === 'atr' ? distance.value + '×ATR(' + distance.atrPeriod + ')'
      : distance.type === 'rr' ? distance.value + '× the initial stop distance' : distance.value + '%';
    const summary = 'Set the ' + name + ' to ' + phrase + '.';
    if (isTarget && distance.type !== 'atr') return stageRisk(base, { takeProfit: distance }, summary);
    if (isStop && distance.type !== 'rr') return stageRisk(base, { stopLoss: distance }, summary);
    if (isTrail && distance.type !== 'rr') {
      const activation = base.risk.trailingStop?.activation;
      return stageRisk(base, { trailingStop: { ...distance, ...(activation === undefined ? {} : { activation }) } },
        summary + (activation === undefined ? '' : ' Its activation threshold stays unchanged.'));
    }
    return clarify(invalidDraft);
  }

  const quantity = /^(\d{1,15})(?: (?:whole |fixed )?(?:shares?|units?))?$/i.exec(amount);
  const isQuantityField = /(?:quantity|qty)$/.test(field);
  const size = /^position siz(?:e|ing)$/.test(field);
  if (isQuantityField || size && quantity && amount.includes(' ')) {
    const value = quantity ? Number(quantity[1]) : NaN;
    if (!Number.isSafeInteger(value) || value <= 0) return clarify('Give a positive whole share quantity, for example “Set fixed quantity to 10 shares”.');
    const step = base.universe.metadata?.quantityStep ?? 1;
    const steps = value / step;
    if (!Number.isSafeInteger(Math.round(steps)) || Math.abs(steps - Math.round(steps)) > 1e-9) {
      return clarify('This draft’s quantity step is ' + step + '. Give a whole share quantity that matches it.');
    }
    return stageRisk(base, { positionSizing: { type: 'fixedQty', quantity: value } }, 'Set fixed position size to ' + value + ' whole ' + (value === 1 ? 'unit.' : 'units.'));
  }
  const allocation = new RegExp('^(' + number + ') *(?:%|percent)(?: (?:of (?:available )?cash|allocation))?$', 'i').exec(amount);
  const isAllocationField = field.includes('allocation');
  if (isAllocationField || size && allocation && /(?:cash|allocation)$/i.test(amount)) {
    const value = allocation ? Number(allocation[1]) : NaN;
    if (!(value > 0 && value <= 100)) return clarify('Give one allocation above 0% and at most 100% of available cash.');
    return stageRisk(base, { positionSizing: { type: 'fixedFraction', fraction: value / 100 } }, 'Allocate ' + value + '% of available cash per position.');
  }
  if (field.includes('risk')) {
    if (!(pct > 0 && pct <= 100)) return clarify('Give one stop-risk amount above 0% and at most 100%, for example “Set risk per trade to 1%”.');
    return stageRisk(base, { positionSizing: { type: 'fixedRisk', riskPerTrade: pct / 100 } }, 'Set cash risk per trade to ' + pct + '% at the initial stop, including modeled fees.');
  }
  return clarify('Specify one sizing method: whole shares, a percentage of available cash, or a stop-risk percentage.');
}

function indicatorParams(defaults: Readonly<Record<string, number>>, raw: string | undefined, useDefaults: boolean) {
  if (useDefaults) return raw === undefined ? { ...defaults } : null;
  if (!raw?.trim()) return null;
  const args = raw.split(',').map(arg => arg.trim());
  const keys = Object.keys(defaults);
  if (args.length !== keys.length) return null;
  const values: Record<string, number> = {};
  if (args.every(arg => numeric.test(arg))) return Object.fromEntries(args.map((arg, i) => [keys[i], Number(arg)]));
  for (const arg of args) {
    const m = new RegExp('^([A-Za-z][A-Za-z0-9]*) *= *(' + number + ')$').exec(arg);
    const key = keys.find(input => input.toLowerCase() === m?.[1]?.toLowerCase());
    if (!m || !key || Object.hasOwn(values, key)) return null;
    values[key] = Number(m[2]);
  }
  return values;
}

function add(base: StrategyAST, rawType: string, paramsInput: string | undefined, defaultsRequested: boolean, customId?: string): VisitorControlEdit {
  const type = rawType.toUpperCase().replaceAll(' ', '_') as RegisteredIndicatorType;
  const { defaults, params: schema } = INDICATOR_REGISTRY[type];
  const input = indicatorParams(defaults, paramsInput, defaultsRequested);
  const checked = schema.safeParse(input);
  const keys = Object.keys(defaults);
  if (!checked.success) return clarify('Give valid ' + type + ' parameters (' + keys.join(', ') + '), or say “Add default ' + type + '”.');
  const params: Record<string, number> = checked.data;
  if (base.indicators.length >= 100) return clarify('The Builder already has the 100-indicator limit.');
  if (base.indicators.some(item => item.type === type && keys.every(key => item.params[key] === params[key]))) {
    return clarify('An equivalent ' + type + ' indicator is already in this draft.');
  }
  const used = new Set<string>([...RESERVED_SERIES, ...base.indicators.flatMap(item => [item.id, ...Object.keys(legacyOutputNames(item))])]);
  const root = type.toLowerCase() + (keys.length === 1 ? params[keys[0]] : '');
  const available = (id: string) => Object.keys(legacyOutputNames({ type, id })).every(name => !used.has(name));
  let id = customId ?? root;
  if (customId && (Object.hasOwn(Object.prototype, customId) || customId === 'prototype' || !available(customId))) {
    return clarify('That ID is reserved or one of its outputs is already used in the Builder. Choose a different ID.');
  }
  for (let n = 2; !available(id); n++) id = root + '_' + n;
  return stage(base, { indicators: [...base.indicators, { id, type, params } satisfies IndicatorConfig] },
    'Add ' + type + '(' + keys.map(key => params[key]).join(', ') + ') as ' + id + '. Entry and exit rules stay unchanged.');
}

function remove(base: StrategyAST, id: string): VisitorControlEdit {
  const indicator = base.indicators.find(item => item.id === id);
  if (!indicator) return clarify('No indicator has that exact, case-sensitive ID. Check Builder → Indicators.');
  const outputs = new Set(Object.keys(legacyOutputNames(indicator)));
  for (const group of ['entry', 'exit'] as const) {
    if (base.rules[group].some(rule => (rule.leftValue === undefined && outputs.has(rule.leftIndicator))
        || (rule.rightIndicator !== undefined && outputs.has(rule.rightIndicator)))) {
      return clarify('The ' + group + ' rules reference an output of ' + id + '. Update or remove the reference before deleting this indicator.');
    }
  }
  return stage(base, { indicators: base.indicators.filter(item => item.id !== id) }, 'Remove the unused indicator ' + id + '. Entry and exit rules stay unchanged.');
}

/** Pure exact-intent Builder edit proposal. The caller controls review, application and revision guards. */
export function visitorControlEdit(text: string, strategy: StrategyAST): VisitorControlEdit {
  const cleaned = text.trim().replace(/^(?:(?:please|(?:can|could|would) you) )+/i, '');
  const negative = /^(?:do not|don['’]t|not|never|cancel|stop) +([\s\S]+)$/i.exec(cleaned);
  if (negative && isControl(negative[1])) return clarify('No Builder change was prepared.');
  if (!isControl(cleaned)) return null;
  if (compound.test(cleaned)) return clarify(oneEdit);
  if (cleaned.length > 400 || /[\p{Cc}\p{Cf}]/u.test(cleaned)) return clarify('Give one short Builder command without hidden characters.');
  const line = cleaned.replace(/[.!?]$/, '').trim();
  const setting = setControl.exec(line), turnOff = offControl.exec(line), turnOn = onControl.exec(line);
  const field = (setting?.[1] ?? turnOff?.[1] ?? turnOn?.[1])?.toLowerCase().replaceAll('-', ' ');
  const target = setting?.[2] ?? turnOn?.[2] ?? '';
  // Existing simple exact percentage edits remain on the original path.
  if (setting && /^(?:stop loss|take profit|trailing stop)$/.test(field ?? '') && /^\d{1,3}(?:\.\d{1,4})?%$/.test(target)) return null;
  const validated = validateStrategy(strategy);
  if (!validated.success || !validated.data) return clarify(invalidDraft);
  const base = validated.data;
  if (turnOff && field) return disable(base, field);
  if ((setting || turnOn) && field) return riskSetting(base, field, target, !!turnOn);
  const drop = removeIndicator.exec(line);
  if (drop) return remove(base, drop[1]);
  const config = addIndicator.exec(line);
  if (config) return add(base, config[2], config[3] ?? config[4], !!config[1] || !!config[5], config[6]);
  const explicitPeriod = addByPeriod.exec(line);
  if (explicitPeriod) return add(base, explicitPeriod[2], explicitPeriod[1], false, explicitPeriod[3]);
  return clarify('Give one exact Builder field or indicator ID and its explicit value or unit. No draft was prepared.');
}
