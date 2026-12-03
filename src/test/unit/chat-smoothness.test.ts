import { describe, expect, it } from 'vitest';
import { provisionalTitle } from '../../frontend/sessionTitle';
import { friendlyError } from '../../frontend/errors';
import { followUpsFor } from '../../frontend/components/AnswerCard';
import { mergeLiveText, turnFailureFrom, turnInterrupted } from '../../frontend/opencode/sessionStore';
import type { Message } from '../../frontend/opencode/client';
import type { ViewMessage } from '../../frontend/opencode/sessionStore';

const message = (tools: ViewMessage['tools']): ViewMessage => ({
  id: 'm1', role: 'assistant', text: 'An answer.', imageUris: [], tools, time: Date.now(),
});

describe('provisionalTitle', () => {
  it('turns the first sentence into a short masthead title', () => {
    expect(provisionalTitle('What is RSI in two sentences?')).toBe('What is RSI in two sentences?');
  });
  it('drops a slash command and clips very long prompts', () => {
    const title = provisionalTitle('/scan RSI below 30 across the Nifty 50 universe and list every match with its close price today');
    expect(title.startsWith('RSI below 30')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(64);
    expect(title.endsWith('…')).toBe(true);
  });
  it('is empty for an empty prompt', () => {
    expect(provisionalTitle('   ')).toBe('');
  });
});

describe('friendlyError', () => {
  it('names the recovery instead of leaking a JSON payload', () => {
    expect(friendlyError(new Error('OpenCode 429: {"error":{"message":"quota"}}'))).toMatch(/rate-limited/i);
    expect(friendlyError(new Error('OpenCode 401: Unauthorized'))).toMatch(/session expired/i);
    expect(friendlyError(new Error('Failed to fetch'))).toMatch(/cannot reach/i);
  });
  it('keeps a short server message when it is already readable', () => {
    expect(friendlyError(new Error('OpenCode 400: model is not available'))).toMatch(/model is not available/);
  });
});

describe('live text never doubles the answer', () => {
  it('folds overlapping SSE text into the transcript row', () => {
    const row = 'RSI is a momentum oscillator that measures';
    expect(mergeLiveText(row, 'RSI is a momentum oscillator that measures the speed of change.')).toBe('RSI is a momentum oscillator that measures the speed of change.');
    expect(mergeLiveText('Hello', 'Hello')).toBe('Hello');
    expect(mergeLiveText('First paragraph.', 'First paragraph.\n\nSecond paragraph.')).toBe('First paragraph.\n\nSecond paragraph.');
  });
});

describe('turn failures and stops are honest', () => {
  const at = 1_700_000_000_000;
  it('clears an older provider failure once content-part answer text lands', () => {
    const messages: Message[] = [
      { id: 'u', type: 'user', time: { created: at } },
      { id: 'f', type: 'idle', outcome: 'failed', error: { message: 'Model unavailable' }, time: { created: at + 10 } },
      { id: 'a', type: 'assistant', content: [{ type: 'text', text: 'A real answer.' }], time: { created: at + 20 } },
    ];
    expect(turnFailureFrom(messages)).toBeNull();
  });
  it('does not resurrect a failure from before the latest question', () => {
    const messages: Message[] = [
      { id: 'u', type: 'user', time: { created: at } },
      { id: 'f', type: 'idle', outcome: 'failed', error: { message: 'Model unavailable' }, time: { created: at + 10 } },
      { id: 'u2', type: 'user', time: { created: at + 20 } },
    ];
    expect(turnFailureFrom(messages)).toBeNull();
  });
  it('keeps a failure when no answer followed it', () => {
    const messages: Message[] = [
      { id: 'u', type: 'user', time: { created: at } },
      { id: 'f', type: 'idle', outcome: 'failed', error: { message: 'Model unavailable' }, time: { created: at + 10 } },
    ];
    expect(turnFailureFrom(messages)?.message).toBe('Model unavailable');
  });
  it('flags an interrupted turn only while it is the latest turn', () => {
    const interrupted: Message[] = [
      { id: 'u', type: 'user', time: { created: at } },
      { id: 'i', type: 'idle', outcome: 'interrupted', time: { created: at + 10 } },
    ];
    expect(turnInterrupted(interrupted)).toBe(true);
    expect(turnInterrupted([...interrupted, { id: 'u2', type: 'user', time: { created: at + 20 } }])).toBe(false);
    expect(turnInterrupted([
      ...interrupted,
      { id: 'a', type: 'assistant', content: [{ type: 'text', text: 'A short but real answer.' }], time: { created: at + 30 } },
    ])).toBe(false);
  });
});

describe('follow-ups do not invent sources', () => {
  it('offers source/next-step chips only after a tool-backed turn', () => {
    const toolTurn = followUpsFor(message([{ id: 't1', name: 'get_quote', status: 'success' }]), 'en');
    expect(toolTurn).toEqual(['Show the data sources', 'What should I check next?']);
  });
  it('offers explain/next-step chips for a plain answer', () => {
    const plain = followUpsFor(message([]), 'en');
    expect(plain).toEqual(['Explain that more simply', 'What should I check next?']);
    expect(plain.join(' ')).not.toMatch(/data sources/i);
  });
});
