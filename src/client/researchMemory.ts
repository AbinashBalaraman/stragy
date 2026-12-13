import { entryCoverage } from './entryCoverage';
import { z } from 'zod';
import { StrategySchema } from '../shared/strategy/schema';
import { renderRuleInPlainLanguage } from '../shared/strategy/renderPlainLanguage';
import type { BacktestResponse, StrategyAST } from '../shared/strategy/types';

export const HISTORY_KEY = 'stragy_copilot_review_history_v2';
export const ARCHIVE_KEY = 'stragy_copilot_previous_conversation_v1';
const LIMIT = 512 * 1024;

const messages = z.array(z.object({
  id: z.string().max(128), sender: z.enum(['user', 'assistant']), text: z.string().max(6000),
  timestamp: z.number().finite(), methodLabel: z.string().max(300).optional(),
  warnings: z.array(z.string().max(2000)).max(20).optional(),
}).strict()).max(40);

// Allow only the ingredients for a new review. Never persist job state, permission
// to run, provider responses, bars, matches, quotes or executable callbacks.
const context = z.object({
  universe: z.literal('NIFTY_50'),
  strategy: StrategySchema,
  mode: z.enum(['demo', 'real']),
  asOf: z.iso.date(),
  focus: z.object({ id: z.number().int().positive(), ticker: z.string().min(1).max(64) }).strict().optional(),
  assumptions: z.array(z.string().max(1000)).max(20),
  method: z.enum(['rule_parser', 'external_ai', 'local_heuristic']),
}).strict();
export const StoredConversationSchema = z.object({ version: z.literal(3), messages, context: context.nullable() }).strict();

export type ChatMessage = z.infer<typeof messages>[number];
export type ScreenMemory = z.infer<typeof context>;
export type Conversation = Pick<z.infer<typeof StoredConversationSchema>, 'messages' | 'context'>;

export function readConversation(key: string): Conversation {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > LIMIT) return { messages: [], context: null };
    const data = JSON.parse(raw);
    // Previous releases saved only message arrays. Text is never parsed as consent.
    if (Array.isArray(data)) return { messages: messages.parse(data), context: null };
    const parsed = StoredConversationSchema.parse(data);
    return { messages: parsed.messages, context: parsed.messages.length ? parsed.context : null };
  } catch { return { messages: [], context: null }; }
}

export function writeConversation(key: string, value: Conversation): boolean {
  try {
    if (!value.messages.length) { localStorage.removeItem(key); return true; }
    const next = StoredConversationSchema.parse({ version: 3, messages: value.messages.slice(-40), context: value.context });
    const raw = JSON.stringify(next);
    if (raw.length > LIMIT) return false;
    localStorage.setItem(key, raw);
    return true;
  } catch { return false; }
}

export function describeScreen(memory: ScreenMemory): string {
  const name = memory.focus ? memory.focus.ticker : 'No stock selected';
  const rules = memory.strategy.rules.entry.map(rule => renderRuleInPlainLanguage(rule, memory.strategy.indicators));
  return name + ' · Daily screen through ' + memory.asOf + (memory.mode === 'demo' ? ' (generated demo bars).' : ' (historical cutoff).')
    + '\nAll entry conditions must hold: ' + rules.join(' AND ') + '.'
    + '\nA new review uses the current workspace exits, risk and costs. No fresh prices were requested.';
}

export function describeStrategy(strategy: StrategyAST, source: string, ticker?: string, asOf?: string): string {
  const format = (rule: {type: string; value: number} | null) => {
    if (!rule) return 'off';
    if (rule.type === 'percent') return rule.value + '%';
    if (rule.type === 'rr') return rule.value + ' × risk';
    if (rule.type === 'atr') return rule.value + ' × ATR';
    return rule.value + ' points';
  };
  const {stopLoss, takeProfit, trailingStop} = strategy.risk;
  const rules = strategy.rules.entry.map(rule => renderRuleInPlainLanguage(rule, strategy.indicators));
  return source + ' · ' + (ticker ?? 'Unverified instrument #' + strategy.universe.symbolId)
    + ' · ' + (asOf ? 'cutoff ' + asOf : 'no fixed cutoff') + '.'
    + '\nEntry: ' + (rules.join(' AND ') || 'no conditions') + '.'
    + '\nStop ' + format(stopLoss) + ' · target ' + format(takeProfit) + ' · trailing stop ' + format(trailingStop) + '.'
    + '\nThis summary did not apply changes, request prices or start a run.';
}

export function explainTrades(result: BacktestResponse | null): string {
  if (!result) return 'No completed backtest is open in this chat. A screen only checks the latest eligible bar. Prepare a review for a stock before testing trades.';
  const count = result.trades.length;
  const prefix = result.symbol.ticker + ' · ' + result.bars.length + ' daily bars · ' + count + ' closed ' + (count === 1 ? 'trade.' : 'trades.');
  if (count) return prefix + ' Open View details → Trade Log to inspect entry and exit dates.';
  if (result.ledger?.length) return prefix + ' There are fills in the ledger, but no closed round trip. Check open quantity in View details.';
  const statement=prefix+' An entry needs every entry condition to pass when evaluated, including any lookback, and an eligible next open.';
  if (!result.indicatorsData || !result.strategy?.rules?.entry.length) return statement+' This result lacks the series needed for a rule check.';
  const {all,rows,decisions}=entryCoverage(result);
  if (!all.complete) return statement+' None of the '+decisions+' possible decision dates had a full set of inputs. Check indicator warm-up and the selected dates.';
  let answer=statement+' All rules matched on '+all.matched+' of '+all.complete+' fully observed decision dates.';
  if (all.complete<decisions) answer+=' Excluded '+(decisions-all.complete)+' dates with incomplete inputs.';
  const never=rows.find(row=>row.complete>0&&row.matched===0);
  if (never) answer+=' This condition never matched on its '+never.complete+' observed dates: '+never.label+'.';
  else if (!all.matched) answer+=' Conditions matched separately, not together on those fully observed dates.';
  else answer+=' A matching signal does not guarantee a fill. Review sizing, cash and execution constraints.';
  return answer+' See Entry rule check in Analytics. No new run was started.';
}

export type ContextQuestion = { kind: 'summary' } | { kind: 'trades' } | { kind: 'switch'; query: string };
export function contextQuestion(text: string): ContextQuestion | undefined {
  const input = text.trim().replace(/[?!.]+$/, '').trim();
  if (/^(?:what (?:are we|am i) (?:testing|researching|screening)|what (?:do you remember|was the (?:screen|cutoff))|(?:summari[sz]e|explain|show)(?: me)? (?:the |my |this )?(?:screen|rules|context)|recap)$/i.test(input)) return { kind: 'summary' };
  if (/^why (?:no trades|(?:were there|are there) no trades|did(?:n't| not) (?:it|we) trade)$/i.test(input)) return { kind: 'trades' };
  const match = /^(?:same (?:for|on)|what about|how about|try(?: it)?(?: on)?|instead (?:use|try)|switch to)\s+([A-Za-z0-9][A-Za-z0-9&.\-]{0,35})$/i.exec(input);
  if (match) return { kind: 'switch', query: match[1] };
}
