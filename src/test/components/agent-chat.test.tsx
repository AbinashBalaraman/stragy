// @vitest-environment jsdom
import React from 'react';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentChatDock } from '../../components/chat/AgentChatDock';
import { validStrategy } from '../../server/ai/testFixtures';
import { validateStrategy } from '../../shared/strategy/schema';
import type { StrategyAST } from '../../shared/strategy/types';
vi.mock('../../client/chartImage', () => ({ decodeChartImage: vi.fn(async () => ({ width: 320, height: 200, close: vi.fn() })) }));

let dom: JSDOM;
const reliant = { id: 7, ticker: 'RELIANCE', name: 'Reliance Industries', exchange: 'NSE' as const, sector: 'Energy', currentPrice: 1, changePercent: 0 };
const edited = () => {
  const next = validStrategy();
  next.risk = { ...next.risk, stopLoss: { type: 'percent', value: 3 } };
  return validateStrategy(next).data!;
};

beforeEach(() => {
  dom = new JSDOM('', { url: 'https://research.test' });
  vi.stubGlobal('localStorage', dom.window.localStorage);
});
afterEach(() => {
  cleanup();
  dom.window.close();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AgentChatDock', () => {
  it('sends the workspace snapshot, executes a queued tool action and keeps the same thread on the next turn', async () => {
    const calls: { url: string; init?: RequestInit; body?: any }[] = [];
    let threadCreated = false;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, init, body });
      if (url === '/api/ai/status') return Response.json({ privateChatAvailable: true });
      if (url === '/api/v2/ai/settings') return Response.json({ freePins: [{ id: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B', vision: true }], model: 'google/gemma-4-31b-it:free' });
      if (url.startsWith('/api/v2/agent/threads?clientId=')) return Response.json({ threads: threadCreated ? [{ id: 'thread-0001', title: 'Change stop loss to 3%', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messageCount: 2 }] : [] });
      if (url === '/api/v2/agent/chat') {
        threadCreated = true;
        const turn = calls.filter(call => call.url === '/api/v2/agent/chat').length;
        const assistant = {
          id: 'assistant-' + turn, role: 'assistant', text: 'I set the stop loss to 3% on the Builder draft. Nothing was run.',
          createdAt: new Date().toISOString(), methodLabel: 'AI agent via OpenRouter / google/gemma-4-31b-it:free · tools: edit_strategy',
          toolTrace: [{ name: 'edit_strategy', status: 'ok', summary: 'Set stop loss to 3%' }],
          actions: [{ type: 'apply_strategy', strategy: edited(), summary: 'Set stop loss to 3%' }],
        };
        return Response.json({
          threadId: 'thread-0001',
          userMessage: { id: 'user-' + turn, role: 'user', text: body.message, createdAt: new Date().toISOString() },
          assistantMessage: assistant,
          thread: { id: 'thread-0001', title: 'Change stop loss to 3%', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messageCount: 2 },
          provider: { name: 'openrouter', model: 'google/gemma-4-31b-it:free', aiGenerated: true },
          warnings: [],
        });
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    const apply = vi.fn((_input: StrategyAST) => true);
    render(<AgentChatDock strategy={validStrategy()} symbols={[reliant]} dataMode="real" onApplyStrategy={apply} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Research request'), { target: { value: 'Change stop loss to 3%' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(apply.mock.calls[0][0].risk.stopLoss).toEqual({ type: 'percent', value: 3 });
    const chatCall = calls.find(call => call.url === '/api/v2/agent/chat')!;
    expect(chatCall.body.state.strategy.name).toBe(validStrategy().name);
    expect(chatCall.body.state.symbols[0]).toMatchObject({ id: 7, ticker: 'RELIANCE' });
    expect(await screen.findByText(/Applied to Builder draft: Set stop loss to 3%/)).toBeTruthy();
    expect(screen.getByText(/Tools used \(1\)/)).toBeTruthy();
    expect((screen.getByLabelText('Conversation threads') as HTMLSelectElement).value).toBe('thread-0001');

    fireEvent.change(screen.getByLabelText('Research request'), { target: { value: 'Now run it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(calls.filter(call => call.url === '/api/v2/agent/chat')).toHaveLength(2));
    expect(calls.filter(call => call.url === '/api/v2/agent/chat')[1].body.threadId).toBe('thread-0001');
  });

  it('shows a vision-model requirement before sending an attached chart to a text-only model', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/ai/status') return Response.json({ privateChatAvailable: true });
      if (url === '/api/v2/ai/settings') return Response.json({ freePins: [{ id: 'liquid/lfm-3-1.7b:free', label: 'LFM 3 1.7B', vision: false }], model: 'liquid/lfm-3-1.7b:free' });
      if (url.startsWith('/api/v2/agent/threads?clientId=')) return Response.json({ threads: [] });
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '', fillRect() {}, drawImage() {},
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,' + 'A'.repeat(64));
    render(<AgentChatDock strategy={validStrategy()} symbols={[reliant]} dataMode="real" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/v2/ai/settings', expect.anything()));
    const file = new File([new Uint8Array(16)], 'chart.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Attach chart image'), { target: { files: [file] } });
    expect(await screen.findByText(/cannot read images/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send request' })).toHaveProperty('disabled', true);
    expect(screen.getByAltText('Attached chart preview')).toBeTruthy();
  });
});
