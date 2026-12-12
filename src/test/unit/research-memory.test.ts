import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StrategySchema } from '../../shared/strategy/schema';
import { validStrategy } from '../../server/ai/testFixtures';
import { ARCHIVE_KEY, HISTORY_KEY, contextQuestion, describeScreen, explainTrades, readConversation, writeConversation, type ScreenMemory } from '../../client/researchMemory';

const context: ScreenMemory = {
  universe: 'NIFTY_50', mode: 'demo', strategy: StrategySchema.parse(validStrategy()), asOf: '2026-09-30',
  assumptions: [], method: 'rule_parser', focus: {id: 9, ticker: 'RELIANCE'},
};
const line = {id: 'line', sender: 'user' as const, text: 'run it', timestamp: 1};
const data = new Map<string, string>();
beforeEach(() => {
  data.clear();
  vi.stubGlobal('localStorage', {getItem: (key: string) => data.get(key), setItem: (key: string, raw: string) => data.set(key, raw), removeItem: (key: string) => data.delete(key)});
});
afterEach(() => vi.unstubAllGlobals());

it('keeps 40 messages and the last validated screen together, separately from the previous chat', () => {
  const value = {messages: Array(45).fill(line), context};
  expect(writeConversation(HISTORY_KEY, value)).toBe(true);
  expect(readConversation(HISTORY_KEY).messages).toHaveLength(40);
  expect(readConversation(HISTORY_KEY).context).toMatchObject({focus: context.focus, asOf: context.asOf});
  expect(readConversation(ARCHIVE_KEY)).toEqual({messages: [], context: null});
  expect(writeConversation(HISTORY_KEY, {messages: [], context: null})).toBe(true);
  expect(data.has(HISTORY_KEY)).toBe(false);
});
it('loads legacy text without treating past approval messages as a saved action', () => {
  data.set(HISTORY_KEY, JSON.stringify([line]));
  expect(readConversation(HISTORY_KEY)).toEqual({messages: [line], context: null});
});
it.each([{approved:true}, {asOf:'2026-02-29'}, {matches:[]}, {strategy:{}}, {mode:'not-set'}])('drops untrusted or malformed memory %j', bad => {
  data.set(HISTORY_KEY, JSON.stringify({version:3, messages:[line], context:{...context, ...bad}}));
  expect(readConversation(HISTORY_KEY).context).toBeNull();
});
it('returns an explicit failure if storage is denied and does not break chat', () => {
  vi.stubGlobal('localStorage', {setItem: () => {throw new Error('denied');}});
  expect(writeConversation(HISTORY_KEY, {messages: [line], context})).toBe(false);
  expect(readConversation(HISTORY_KEY).context).toBeNull();
});
it('recognizes local questions without interpreting mixed requests as approval', () => {
  expect(contextQuestion('Same for TCS?')).toEqual({kind:'switch', query:'TCS'});
  expect(contextQuestion('what are we testing?')).toEqual({kind:'summary'});
  expect(contextQuestion('Why no trades?')).toEqual({kind:'trades'});
  expect(contextQuestion('same for TCS and run')).toBeUndefined();
  expect(contextQuestion("don't switch to TCS")).toBeUndefined();
  expect(describeScreen(context)).toContain('RELIANCE · Daily screen through 2026-09-30 (generated demo bars)');
  expect(explainTrades(null)).toContain('No completed backtest');
});
