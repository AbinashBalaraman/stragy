// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { deriveMessages } from '../../frontend/opencode/sessionStore';
import type { Message } from '../../frontend/opencode/client';

const assistant = (id: string, created: number, text: string, tools: unknown[] = []): Message => ({
  id, type: 'assistant', text, time: { created }, content: tools as never,
});
const user = (id: string, created: number, text: string): Message => ({ id, type: 'user', text, time: { created } });

describe('deriveMessages — one turn is one answer', () => {
  it('merges the assistant messages a tool loop emits into a single turn', () => {
    const list = deriveMessages([
      user('u1', 1000, 'Find oversold NSE stocks'),
      assistant('a1', 2000, 'I will build the screen.', [
        { id: 't1', type: 'tool', name: 'get_data_cache', state: { status: 'completed', output: { symbols: 381 } } },
      ]),
      assistant('a2', 3000, 'Cache has 381 symbols.', [
        { id: 't2', type: 'tool', name: 'run_scan', state: { status: 'completed', output: { matched: 0 } } },
      ]),
      assistant('a3', 4000, 'No matches in the evaluated subset.'),
    ]);

    expect(list).toHaveLength(2);
    expect(list[0].role).toBe('user');
    expect(list[1].role).toBe('assistant');
    expect(list[1].text).toBe('I will build the screen.\n\nCache has 381 symbols.\n\nNo matches in the evaluated subset.');
    expect(list[1].tools.map((tool) => tool.name)).toEqual(['get_data_cache', 'run_scan']);
    // The clock is when the turn finished, not when it started.
    expect(list[1].time).toBe(4000);
  });

  it('never renders an object-valued tool error as [object Object]', () => {
    const list = deriveMessages([
      assistant('a1', 1000, '', [
        { id: 't1', type: 'tool', name: 'scan_market', state: { status: 'failed', error: { code: 'QUEUE_FULL', message: 'Research queue is full' } } },
      ]),
    ]);
    const tools = list[0].tools;
    expect(tools[0].error).toContain('QUEUE_FULL');
    expect(tools[0].error).not.toContain('[object Object]');
  });

  it('keeps separate turns apart when a user message sits between them', () => {
    const list = deriveMessages([
      user('u1', 1000, 'first'),
      assistant('a1', 2000, 'one'),
      user('u2', 3000, 'second'),
      assistant('a2', 4000, 'two'),
    ]);
    expect(list.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });
});
