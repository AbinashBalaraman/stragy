import { legacyOutputNames, RESERVED_SERIES } from '../shared/strategy/registry';
import { validateStrategy } from '../shared/strategy/schema';
import type { StrategyAST, SymbolMeta } from '../shared/strategy/types';

export type VisitorEditResult = { next: StrategyAST; summary: string } | { clarify: string } | null;
const oneEdit = { clarify: 'Ask for one Builder edit at a time. No draft was prepared.' };
const invalidWorkspace = { clarify: 'That change does not produce a valid daily strategy. Check the Builder settings first.' };
const unquotedCompound = /[;\r\n]|(?:\band\b|\bthen\b|\balso\b|\bor\b|,)\s+(?:(?:please|also|then)\s+)*(?:add|apply|backtest|change|delete|disable|enable|export|import|load|open|remove|rename|restore|run|save|select|set|switch|test|use|update)\b/i;
const trimPunctuation = (value: string) => value.trim().replace(/[.!?]$/, '').trim();
const clarify = (message: string) => ({ clarify: message });

function stage(next: StrategyAST, summary: string): VisitorEditResult {
  // Validation is also a detached canonical copy. The caller is responsible
  // for an independent, revision-bound review before applying this draft.
  const parsed = validateStrategy(next);
  return parsed.success && parsed.data ? { next: parsed.data, summary } : invalidWorkspace;
}

function unquote(raw: string, preserveTrailingPunctuation = false): { value: string; quoted: boolean } | null {
  const input = raw.trim();
  if (input.startsWith('"') || input.startsWith('“')) {
    const ending = input.startsWith('“') ? '”' : '"';
    const match = input.indexOf(ending, 1);
    if (match <= 0 || !/^[.!?]?$/.test(input.slice(match + 1).trim())) return null;
    return { value: input.slice(1, match).trim(), quoted: true };
  }
  if (input.startsWith("'")) {
    const match = input.indexOf("'", 1);
    if (match <= 0 || !/^[.!?]?$/.test(input.slice(match + 1).trim())) return null;
    return { value: input.slice(1, match).trim(), quoted: true };
  }
  return { value: preserveTrailingPunctuation ? input : trimPunctuation(input), quoted: false };
}

function instrumentFromTarget(text: string, symbols: readonly SymbolMeta[]): SymbolMeta[] {
  const target = text.toUpperCase();
  const explicitId = /^(?:(?:SYMBOL|INSTRUMENT)\s+ID\s*#?|#)\s*(\d{1,16})$/.exec(target);
  if (explicitId) {
    const id = Number(explicitId[1]);
    return Number.isSafeInteger(id) ? symbols.filter(item => item.id === id) : [];
  }
  const qualified = /^(NSE|BSE)\s*:\s*([A-Z0-9^&._-]+)$/.exec(target);
  if (qualified) return symbols.filter(item => item.exchange === qualified[1] && item.ticker.toUpperCase() === qualified[2]);
  return symbols.filter(item => item.ticker.toUpperCase() === target || item.name.trim().toUpperCase() === target);
}

/** Anchored, singular local Builder commands. No request, browser navigation,
 * state write, provider, order, backtest, or apply logic. Unrelated text is
 * returned to the normal research parser unmodified. */
export function visitorEdit(text: string, strategy: StrategyAST, symbols: readonly SymbolMeta[], extending = false): VisitorEditResult {
  const input = text.trim().replace(/^(?:(?:please|(?:can|could|would)\s+you)\s+)+/i, '').trim();
  if (!input || input.length > 400 || /[\r\n]/.test(input)) return null;

  const name = /^(?:rename\s+(?:(?:my|the|this)\s+)?(?:(?:current|builder)\s+)?(?:strategy|draft)|(?:set|change)\s+(?:(?:my|the|this)\s+)?(?:(?:current|builder)\s+)?(?:strategy|draft)\s+name)\s+to(?:\s+(.+))?$/i.exec(input);
  if (name) {
    const label = unquote(name[1] ?? '');
    if (!label || !label.value || label.value.length > 200 || /[\p{Cc}\p{Cf}]/u.test(label.value))
      return clarify('Give one draft name between 1 and 200 characters. Quote names with punctuation if needed.');
    if (!label.quoted && unquotedCompound.test(label.value)) return oneEdit;
    if (label.value === strategy.name) return clarify('The Builder draft already has that name.');
    return stage({ ...strategy, name: label.value }, 'Rename the Builder draft to “' + label.value + '”.');
  }

  const line = trimPunctuation(input);
  // The normal first risk proposal remains on the app's existing consent path.
  // Subsequent exact edits must not send a pending local draft to any model.
  const risk = extending && /^(?:set|change) (?:my |the )?(stop[- ]loss|take profit|trailing stop) to (\d{1,3}(?:\.\d{1,4})?)%$/i.exec(line);
  if (risk) {
    const key = /^stop/i.test(risk[1]) ? 'stopLoss' : /^take/i.test(risk[1]) ? 'takeProfit' : 'trailingStop';
    const value = Number(risk[2]);
    if (!(value > 0 && value <= 100)) return clarify('Use one valid positive percentage.');
    if (key === 'trailingStop' && strategy.risk.trailingStop?.activation !== undefined) {
      return clarify('Review this trailing stop and its activation settings together in Builder.');
    }
    return stage({...strategy,risk:{...strategy.risk,[key]:{type:'percent',value}}},'Set '+risk[1].toLowerCase()+' to '+value+'%.');
  }
  const slippage = /^(?:set|change)\s+(?:the\s+)?slippage\s+to(?:\s+(.+))?$/i.exec(line);
  if (slippage) {
    const amount = slippage[1] ?? '';
    if (unquotedCompound.test(amount)) return oneEdit;
    const value = /^([+-]?\d{1,4}(?:\.\d{1,4})?)\s*(?:bps?|basis\s+points?)(?:\s+per\s+fill)?$/i.exec(amount);
    const bps = value ? Number(value[1]) : NaN;
    if (!Number.isFinite(bps) || bps < 0 || bps > 100) return clarify('Give slippage from 0 to 100 basis points per fill, for example “Set slippage to 4 bps”.');
    if (bps === strategy.costs.slippageBps) return clarify('The Builder draft already uses that slippage per fill.');
    return stage({ ...strategy, costs: { ...strategy.costs, slippageBps: bps } }, 'Set slippage to ' + bps + ' basis points per fill.');
  }

  const brokerage = /^(?:set|change)\s+(?:the\s+)?(?:flat\s+)?(?:brokerage(?:\s+fee)?)(?:\s+per\s+fill)?\s+to(?:\s+(.+))?$/i.exec(line);
  if (brokerage) {
    const target = brokerage[1] ?? '';
    if (unquotedCompound.test(target)) return oneEdit;
    const value = /^(?:(₹|INR)\s*)?([+-]?\d{1,8}(?:\.\d{1,2})?)(?:\s*(₹|INR|rupees?))?(?:\s+per\s+fill)?$/i.exec(target);
    const amount = value ? Number(value[2]) : NaN;
    if (!value || (!value[1] && !value[3] && !/\bper fill\b/i.test(line)) ||
      (value[1] && value[3]) || !Number.isFinite(amount) || amount < 0 || amount > 1_000_000)
      return clarify('Give flat brokerage in INR per fill, for example “Set brokerage to ₹10 per fill”.');
    if (amount === strategy.costs.brokerageFlat) return clarify('The Builder draft already uses that flat brokerage.');
    return stage({ ...strategy, costs: { ...strategy.costs, brokerageFlat: amount } }, 'Set flat brokerage to ₹' + amount + ' per fill.');
  }

  const tax = /^(enable|disable|include|exclude)\s+(?:the\s+)?(?:illustrative(?:,\s*unverified)?\s+)?Indian\s+(?:cash[- ]fees?(?:\s+rates)?|fees?|tax(?:es|\s+fees?)?)$/i.exec(line);
  if (tax) {
    const enabled = /^(?:enable|include)$/i.test(tax[1]);
    if (enabled === strategy.costs.applyIndianTaxes) return clarify('The Builder draft already has that illustrative fee setting.');
    return stage({ ...strategy, costs: { ...strategy.costs, applyIndianTaxes: enabled } },
      (enabled ? 'Include' : 'Exclude') + ' illustrative, unverified Indian cash-fee rates.');
  }
  if (/^(?:set|change)\s+(?:the\s+)?(?:fees?|charges|costs)\s+(?:to\b|=)/i.test(line))
    return clarify('Which cost do you mean: slippage in basis points, flat brokerage in INR per fill, or the illustrative Indian fees toggle?');

  const rsi = /^(?:add|insert)\s+(?:(?:a|an|one)\s+)?(?:rsi(?:\s+indicator)?(?:(?:\s*\(\s*([+-]?\d{1,5})\s*\))|(?:\s+(?:with\s+)?(?:a\s+)?(?:period(?:\s+of)?\s+)?([+-]?\d{1,5})))|([+-]?\d{1,5})[-\s](?:period|day|session)\s+rsi(?:\s+indicator)?)(?:\s+(?:to|in)\s+(?:the\s+)?(?:builder|draft))?$/i.exec(line);
  if (rsi) {
    const period = Number(rsi[1] ?? rsi[2] ?? rsi[3]);
    if (!Number.isInteger(period) || period < 1 || period > 252) return clarify('Give one whole RSI period from 1 to 252 daily bars, for example “Add RSI(14)”.');
    if (!Array.isArray(strategy.indicators)) return invalidWorkspace;
    if (strategy.indicators.some(item => item.type === 'RSI' && item.params.period === period))
      return clarify('The Builder draft already has RSI(' + period + ').');
    const used = new Set<string>(RESERVED_SERIES);
    for (const indicator of strategy.indicators)
      for (const output of Object.keys(legacyOutputNames(indicator))) used.add(output);
    const root = 'rsi' + period;
    let id = root;
    for (let i = 2; used.has(id); i++) id = root + '_' + i;
    return stage({ ...strategy, indicators: [...strategy.indicators, { id, type: 'RSI', params: { period } }] },
      'Add RSI(' + period + ') as ' + id + '. Entry and exit rules stay unchanged.');
  }
  if (/^(?:add|insert)\s+(?:(?:a|an|one)\s+)?(?:rsi\b|[+-]?\d+\s*[- ](?:period|day|session)\s+rsi\b)/i.test(line))
    return unquotedCompound.test(line) ? oneEdit : clarify('Give one explicit RSI period only, for example “Add RSI(14)”. This does not change entry or exit rules.');

  const pick = /^(?:(?:set|change|switch)\s+(?:(?:my|the|this)\s+)?(?:(?:current|builder)\s+)?(?:(?:strategy|draft)\s+)?(?:symbol|instrument|stock)\s+to|switch\s+(?:the\s+)?(?:builder|draft)\s+to)(?:\s+(.+))?$/i.exec(input);
  const use = /^(?:use|select)\s+(.+)\s+(?:in|for)\s+(?:the\s+)?(?:strategy\s+)?builder[.!?]?$/i.exec(input);
  if (pick || use) {
    if (use && /\b(?:stop[- ]loss|take[- ]profit|trailing\s+stop|timeframe|intraday|delivery)\b/i.test(use[1])) return null;
    const label = unquote((pick ?? use)![1] ?? '', true);
    const target = label?.value;
    if (!target || target.length > 140 || unquotedCompound.test(target)) return clarify('Give one exact ticker, company name, or symbol ID for the Builder.');
    // A period may belong to the company's exact catalog name rather than the
    // sentence. Try the untouched target before considering terminal prose.
    const exact = instrumentFromTarget(target, symbols);
    const matches = exact.length || label.quoted ? exact : instrumentFromTarget(trimPunctuation(target), symbols);
    if (matches.length > 1) return clarify('More than one instrument matches. Use an exchange-qualified ticker such as NSE:TCS or specify an exact symbol ID.');
    if (!matches.length) return clarify('No exact instrument matches in the loaded catalog. Use an exact ticker, company name, or symbol ID.');
    const symbol = matches[0];
    if (!Number.isSafeInteger(symbol.id) || symbol.id < 1 || !symbol.ticker) return invalidWorkspace;
    if (symbol.id === strategy.universe.symbolId) return clarify('The Builder draft already uses ' + symbol.ticker + '.');
    return stage({ ...strategy, universe: { symbolId: symbol.id, instrumentId: 'legacy:' + symbol.id, ticker: symbol.ticker,
      timeframe: strategy.universe.timeframe } }, 'Set the Builder instrument to ' + symbol.ticker + ' (' + symbol.exchange + ').');
  }
  return null;
}
