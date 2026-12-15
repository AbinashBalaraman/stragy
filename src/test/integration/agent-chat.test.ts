import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/app';
import { parseConfig } from '../../server/config';
import { MemoryThreadStore } from '../../server/ai/agentThreads';
import { runAgentTurn } from '../../server/ai/agent';
import { OPENROUTER_CATALOG, OPENROUTER_FREE_MODEL } from '../../server/ai/openRouterFree';
import { strategy } from '../fixtures/research';

const clientId = 'test-client-0001';
const key = 'fixture-agent-key';
const catalog = {
  data: [{
    id: OPENROUTER_FREE_MODEL, expiration_date: null,
    pricing: { prompt: '0', completion: '0' }, endpoints: ['/api/v1/chat/completions'],
    supported_parameters: ['tools', 'tool_choice', 'temperature', 'response_format', 'max_tokens'],
  }],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function state(overrides: Record<string, unknown> = {}) {
  return {
    view: 'chat', dataMode: 'real', strategy: strategy(), ticker: 'RELIANCE',
    recentRuns: [], library: [], symbols: [{ id: 7, ticker: 'RELIANCE', name: 'Reliance Industries', exchange: 'NSE' }],
    ...overrides,
  };
}

function toolResponse(name: string, args: unknown) {
  return Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
}
function textResponse(text: string) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }] });
}

async function appWith(responses: (() => Response)[], threads = new MemoryThreadStore(), extra: Record<string, unknown> = {}, configOverrides: Record<string, unknown> = {}) {
  vi.stubEnv('OPENROUTER_API_KEY', key);
  vi.stubEnv('AI_MODEL', OPENROUTER_FREE_MODEL);
  const requests: { url: string; body?: any }[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === OPENROUTER_CATALOG) return Response.json(catalog);
    requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const next = responses.shift();
    if (!next) throw new Error('No mocked completion left');
    return next();
  });
  vi.stubGlobal('fetch', fetch);
  const app = await createApp({
    config: parseConfig({
      NODE_ENV: 'test', DATA_MODE: 'real', MARKET_PROVIDER: 'yahoo', EXPOSURE_MODE: 'public-research',
      AI_PROVIDER: 'openrouter', AI_COST_POLICY: 'free-only', ...configOverrides,
    }),
    agentThreads: threads, ...extra,
  });
  return { app, requests, fetch, threads };
}

describe('persistent research agent', () => {
  it('uses tools to edit a strategy, persists the thread and keeps the full conversation for the next turn', async () => {
    const { app, requests } = await appWith([
      () => toolResponse('edit_strategy', { summary: 'Set stop loss to 3%', instruction: 'set stop loss to 3%' }),
      () => textResponse('I set the stop loss to 3% on the Builder draft. Nothing was run.'),
      () => textResponse('The draft stop loss is 3%, as we just changed.'),
    ]);
    const first = await request(app).post('/api/v2/agent/chat').send({ clientId, message: 'Change stop loss to 3%', state: state() });
    expect(first.status).toBe(200);
    expect(first.body.assistantMessage.actions).toHaveLength(1);
    expect(first.body.assistantMessage.actions[0]).toMatchObject({ type: 'apply_strategy', summary: 'Set stop loss to 3%' });
    expect(first.body.assistantMessage.actions[0].strategy.risk.stopLoss).toEqual({ type: 'percent', value: 3 });
    expect(first.body.assistantMessage.toolTrace).toEqual([expect.objectContaining({ name: 'edit_strategy', status: 'ok' })]);
    expect(first.body.thread.messageCount).toBe(2);
    expect(requests).toHaveLength(2);
    expect(requests[0].body.tools.map((tool: any) => tool.function.name)).toContain('edit_strategy');
    expect(requests[1].body.messages.some((m: any) => m.role === 'tool' && m.name === 'edit_strategy')).toBe(true);

    const threadId = first.body.threadId;
    const second = await request(app).post('/api/v2/agent/chat').send({ clientId, threadId, message: 'What is the stop loss now?', state: state() });
    expect(second.status).toBe(200);
    expect(second.body.threadId).toBe(threadId);
    expect(second.body.assistantMessage.text).toContain('3%');
    const body = requests[2].body;
    expect(body.messages.some((m: any) => m.role === 'user' && String(m.content).includes('Change stop loss to 3%'))).toBe(true);
    expect(body.messages.some((m: any) => m.role === 'tool' && m.name === 'edit_strategy')).toBe(true);

    const listed = await request(app).get('/api/v2/agent/threads').query({ clientId });
    expect(listed.status).toBe(200);
    expect(listed.body.threads).toHaveLength(1);
    const loaded = await request(app).get('/api/v2/agent/threads/' + threadId).query({ clientId });
    expect(loaded.status).toBe(200);
    expect(loaded.body.thread.messages).toHaveLength(4);
    expect(loaded.body.thread.messages[1].actions[0].type).toBe('apply_strategy');
  });

  it('keeps threads across a new app instance using the same durable store and isolates other browser clients', async () => {
    const threads = new MemoryThreadStore();
    const { app } = await appWith([() => textResponse('First reply.')], threads);
    const created = await request(app).post('/api/v2/agent/chat').send({ clientId, message: 'Hello agent', state: state() });
    expect(created.status).toBe(200);
    const threadId = created.body.threadId;

    const { app: restarted } = await appWith([() => textResponse('Second reply.')], threads);
    const continued = await request(restarted).post('/api/v2/agent/chat').send({ clientId, threadId, message: 'Continue please', state: state() });
    expect(continued.status).toBe(200);
    expect(continued.body.threadId).toBe(threadId);
    const otherClient = await request(restarted).get('/api/v2/agent/threads/' + threadId).query({ clientId: 'other-client-0002' });
    expect(otherClient.status).toBe(404);
    const list = await request(restarted).get('/api/v2/agent/threads').query({ clientId: 'other-client-0002' });
    expect(list.body.threads).toEqual([]);
  });


  it('can edit the strategy from a completed run and queue an immutable rerun through tools', async () => {
    const previous = strategy();
    previous.universe = { symbolId: 1, timeframe: '1D', ticker: 'RELIANCE' };
    const edited = { ...previous, risk: { ...previous.risk, stopLoss: { type: 'percent' as const, value: 4 } } };
    const { app, requests } = await appWith([
      () => toolResponse('get_run', { runId: 'run-previous' }),
      () => toolResponse('edit_strategy', { summary: 'Set stop loss to 4% on the tested strategy', replacement: edited }),
      () => textResponse('I loaded the completed run strategy, set stop loss to 4% as a new draft, and have not run it yet.'),
    ]);
    const response = await request(app).post('/api/v2/agent/chat').send({
      clientId, message: 'Edit the strategy from the last run to 4% stop loss',
      state: state({
        strategy: { ...previous, risk: { ...previous.risk, stopLoss: { type: 'percent', value: 9 } } },
        lastResult: { runId: 'run-previous', ticker: 'RELIANCE', asOf: '2026-09-30', strategy: previous, metrics: { totalReturnPercent: 1.2 } },
      }),
    });
    expect(response.status).toBe(200);
    expect(response.body.assistantMessage.toolTrace.map((row: any) => row.name)).toEqual(['get_run', 'edit_strategy']);
    expect(response.body.assistantMessage.actions).toHaveLength(1);
    expect(response.body.assistantMessage.actions[0].strategy.risk.stopLoss).toEqual({ type: 'percent', value: 4 });
    expect(requests[0].body.messages[0].content).toContain('run-previous');
    const toolMessage = requests[1].body.messages.find((m: any) => m.role === 'tool' && m.name === 'get_run');
    expect(toolMessage.content).toContain('"stopLoss":{"type":"percent","value":20}');
    expect(response.body.assistantMessage.text).toContain('have not run');
  });

  it('runs a demo backtest through the run_backtest tool and queues a show_run action with exact metrics', async () => {
    const { app } = await appWith([
      () => toolResponse('run_backtest', {}),
      () => textResponse('The backtest completed.'),
    ], new MemoryThreadStore(), {}, { DATA_MODE: 'demo', MARKET_PROVIDER: 'none', EXPOSURE_MODE: 'private' });
    const response = await request(app).post('/api/v2/agent/chat').send({ clientId, message: 'Backtest my strategy', state: state({ dataMode: 'demo' }) });
    expect(response.status).toBe(200);
    const action = response.body.assistantMessage.actions.find((row: any) => row.type === 'show_run');
    expect(action).toMatchObject({ type: 'show_run' });
    expect(action.runId).toBeTruthy();
    expect(response.body.assistantMessage.toolTrace[0].name).toBe('run_backtest');
    const stored = await request(app).get('/api/v2/backtests/' + action.runId);
    expect(stored.status).toBe(200);
    expect(stored.body.result.backtestId).toBe(action.runId);
  });



  it('returns the loaded template strategy and reports completed tool steps honestly if the final model call is rate-limited', async () => {
    const { app, requests } = await appWith([
      () => toolResponse('load_template', { templateId: 'rsi_mean_reversion' }),
      () => new Response(JSON.stringify({ error: { code: 429, message: 'rate limited' } }), { status: 429, headers: { 'content-type': 'application/json' } }),
    ]);
    const response = await request(app).post('/api/v2/agent/chat').send({ clientId, message: 'Load the RSI template', state: state() });
    expect(response.status).toBe(200);
    expect(response.body.assistantMessage.actions).toEqual([{ type: 'load_template', templateId: 'rsi_mean_reversion' }]);
    expect(response.body.assistantMessage.text).toContain('tool steps below were completed');
    expect(response.body.assistantMessage.text).not.toContain('Nothing was changed');
    const toolMessage = requests[1].body.messages.find((m: any) => m.role === 'tool' && m.name === 'load_template');
    expect(toolMessage.content).toContain('"strategy"');
    expect(requests[1].body.messages[0].content).toContain('rsi_mean_reversion');
  });

  it('asks once for a tools-disabled closing answer when the tool-step budget is used up', async () => {
    const bodies: any[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === OPENROUTER_CATALOG) return Response.json(catalog);
      bodies.push(JSON.parse(String(init?.body)));
      return bodies.length === 1
        ? toolResponse('read_workspace', {})
        : textResponse('Final summary after reading the workspace.');
    });
    const response = await runAgentTurn({
      clientId, message: 'Check the workspace', state: state(),
    }, {
      env: { AI_PROVIDER: 'openrouter', AI_COST_POLICY: 'free-only', OPENROUTER_API_KEY: key, AI_MODEL: OPENROUTER_FREE_MODEL },
      fetch: fetch as any, threads: new MemoryThreadStore(), maxSteps: 1,
    });
    expect(response.assistantMessage.text).toBe('Final summary after reading the workspace.');
    expect(response.assistantMessage.toolTrace).toEqual([expect.objectContaining({ name: 'read_workspace', status: 'ok' })]);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toHaveProperty('tools');
    expect(bodies[1]).not.toHaveProperty('tools');
    expect(bodies[1]).not.toHaveProperty('tool_choice');
  });

  it('sends an attached chart image to a vision model as an image content part', async () => {
    const { app, requests } = await appWith([() => textResponse('The chart shows a daily uptrend into resistance.')]);
    // Minimal PNG signature is enough for the byte validator; content is opaque to the route.
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(32, 1)]).toString('base64');
    const response = await request(app).post('/api/v2/agent/chat').send({
      clientId, message: 'What setup is this?', image: { mime: 'image/png', dataBase64: png }, state: state(),
    });
    expect(response.status).toBe(200);
    expect(requests).toHaveLength(1);
    const user = requests[0].body.messages.filter((m: any) => m.role === 'user').at(-1);
    expect(Array.isArray(user.content)).toBe(true);
    expect(user.content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,' + png } });
    // The image bytes are never persisted in the thread.
    const thread = await request(app).get('/api/v2/agent/threads/' + response.body.threadId).query({ clientId });
    expect(JSON.stringify(thread.body)).not.toContain(png.slice(0, 30));
    expect(thread.body.thread.messages[0].hasImage).toBe(true);
  });

  it('refuses a chart image for a non-vision model without calling the provider', async () => {
    const { app, requests } = await appWith([]);
    vi.stubEnv('AI_MODEL', 'liquid/lfm-3-1.7b:free');
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(16, 2)]).toString('base64');
    const response = await request(app).post('/api/v2/agent/chat').send({
      clientId, message: 'Read this chart', image: { mime: 'image/png', dataBase64: png }, state: state(),
    });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('VISION_MODEL_REQUIRED');
    expect(requests).toHaveLength(0);
  });

  it('reports a provider failure honestly and persists no fake assistant action', async () => {
    const { app } = await appWith([]);
    // The catalog fixture only lists gemma; selecting liquid makes free verification fail before a completion.
    vi.stubEnv('AI_MODEL', 'liquid/lfm-3-1.7b:free');
    const response = await request(app).post('/api/v2/agent/chat').send({ clientId, message: 'Do something', state: state() });
    expect(response.status).toBe(200);
    expect(response.body.assistantMessage.actions ?? []).toEqual([]);
    expect(response.body.provider.aiGenerated).toBe(false);
    expect(response.body.assistantMessage.text).toContain('could not complete');
  });

  it('polls Angel quotes through get_quotes without running a scan or claiming historical bars', async () => {
    const bodies: any[] = [];
    const quoteCalls: number[][] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === OPENROUTER_CATALOG) return Response.json(catalog);
      bodies.push(JSON.parse(String(init?.body)));
      return bodies.length === 1
        ? toolResponse('get_quotes', { symbols: ['RELIANCE', 7] })
        : textResponse('RELIANCE is quoted at 2900.');
    });
    const response = await runAgentTurn({ clientId, message: 'What is the live price of RELIANCE?', state: state() }, {
      env: { AI_PROVIDER: 'openrouter', AI_COST_POLICY: 'free-only', OPENROUTER_API_KEY: key, AI_MODEL: OPENROUTER_FREE_MODEL },
      fetch: fetch as any, threads: new MemoryThreadStore(),
      executeQuotes: async ({ symbolIds }) => {
        quoteCalls.push(symbolIds);
        return {
          source: 'ANGEL_SMARTAPI', fetchedAt: '2026-12-15T12:00:00.000Z', requested: symbolIds.length, fetched: symbolIds.length,
          quotes: symbolIds.map(id => ({
            symbolId: id, ticker: 'RELIANCE', name: 'Reliance Industries', exchange: 'NSE', sector: 'Energy',
            quote: { ltp: 2900, prevClose: 2880, percentChange: 0.69, exchTradeTime: '15-Dec-2026 15:29:59', exchFeedTime: '15-Dec-2026 15:29:59' },
          })),
          missing: [], warnings: ['Polled FULL quote snapshot from Angel One SmartAPI; not a streamed tick and not historical bars'],
        };
      },
    });
    expect(response.assistantMessage.toolTrace).toEqual([expect.objectContaining({ name: 'get_quotes', status: 'ok' })]);
    expect(quoteCalls).toEqual([[7]]);
    const toolMessage = bodies[1].messages.find((m: any) => m.role === 'tool' && m.name === 'get_quotes');
    expect(toolMessage.content).toContain('2900');
    expect(toolMessage.content).toContain('not historical bars');
    expect(bodies[0].tools.map((tool: any) => tool.function.name)).toContain('get_quotes');
  });
});
