import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/app';
import { parseConfig } from '../../server/config';
import { runtimeSettings } from '../../server/ai/runtimeSettings';
import { OPENROUTER_FREE_MODEL } from '../../server/ai/openRouterFree';
import { validStrategy } from '../../server/ai/testFixtures';

const opencodeKey = 'fixture-opencode-key';
const openrouterKey = 'fixture-openrouter-key';
const pass = 'fixture-settings-password-000000000';
const clientId = 'opencode-client-01';

function state() {
  return {
    view: 'chat', dataMode: 'real', strategy: validStrategy(), ticker: 'RELIANCE',
    recentRuns: [], library: [], symbols: [{ id: 7, ticker: 'RELIANCE', name: 'Reliance Industries', exchange: 'NSE' }],
  };
}
function completion(content: string) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
}

afterEach(() => {
  runtimeSettings.current = null;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function appWithOpencodeGo() {
  vi.stubEnv('OPENCODE_API_KEY', opencodeKey);
  vi.stubEnv('STRAGY_AI_ACCESS_TOKEN', pass);
  const sent: { url: string; headers: Record<string, string>; body: any }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return completion('OpenCode Go reply.');
  });
  vi.stubGlobal('fetch', fetch);
  const app = await createApp({
    config: parseConfig({
      NODE_ENV: 'test', DATA_MODE: 'real', MARKET_PROVIDER: 'yahoo', EXPOSURE_MODE: 'public-research',
      AI_PROVIDER: 'opencode-go', AI_MODEL: 'muse-ember-1.1-free', AI_COST_POLICY: 'free-only',
    }),
  });
  return { app, sent };
}

describe('OpenCode Go in the research agent and picker', () => {
  it('runs the agent against opencode.ai with its required headers and no pricing fetch', async () => {
    const { app, sent } = await appWithOpencodeGo();
    const first = await request(app).post('/api/v2/agent/chat').send({ clientId, message: 'Hello', state: state() });
    expect(first.status).toBe(200);
    expect(first.body.provider).toEqual({ name: 'opencode-go', model: 'muse-ember-1.1-free', aiGenerated: true });
    expect(first.body.assistantMessage.methodLabel).toContain('OpenCode Go');
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions');
    expect(sent[0].headers.Authorization).toBe('Bearer ' + opencodeKey);
    expect(sent[0].headers['User-Agent']).toBe('stragy-research/2.0');
    expect(sent[0].headers['x-opencode-session']).toBe(first.body.threadId);
    expect(sent[0].body).toMatchObject({ model: 'muse-ember-1.1-free', reasoning_effort: 'minimal' });
    expect(sent[0].body.messages[0].content).toContain('OpenCode Go');
    expect(sent[0].body.messages[0].content).toContain('muse-ember-1.1-free');

    const second = await request(app).post('/api/v2/agent/chat').send({ clientId, threadId: first.body.threadId, message: 'Continue', state: state() });
    expect(second.status).toBe(200);
    expect(sent[1].headers['x-opencode-session']).toBe(first.body.threadId);
    expect(sent[1].body.messages.some((m: any) => m.role === 'user' && m.content === 'Hello')).toBe(true);
  });

  it('sends chart images to an OpenCode Go vision free model', async () => {
    const { app, sent } = await appWithOpencodeGo();
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(24, 1)]).toString('base64');
    const response = await request(app).post('/api/v2/agent/chat').send({
      clientId, message: 'Read this chart', image: { mime: 'image/png', dataBase64: png }, state: state(),
    });
    expect(response.status).toBe(200);
    const user = sent[0].body.messages.filter((m: any) => m.role === 'user').at(-1);
    expect(Array.isArray(user.content)).toBe(true);
    expect(user.content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,' + png } });
  });

  it('lets the chat model picker switch provider between OpenRouter and OpenCode Go approved free models', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', openrouterKey);
    vi.stubEnv('OPENCODE_API_KEY', opencodeKey);
    vi.stubEnv('AI_MODEL', OPENROUTER_FREE_MODEL);
    vi.stubEnv('STRAGY_AI_ACCESS_TOKEN', pass);
    const app = await createApp({
      config: parseConfig({
        NODE_ENV: 'test', DATA_MODE: 'real', MARKET_PROVIDER: 'yahoo', EXPOSURE_MODE: 'public-research',
        AI_PROVIDER: 'openrouter', AI_COST_POLICY: 'free-only',
      }),
    });
    const switched = await request(app).put('/api/v2/ai/model').send({ provider: 'opencode-go', model: 'muse-ember-1.1-free' });
    expect(switched.status).toBe(200);
    expect(switched.body).toMatchObject({ provider: 'opencode-go', model: 'muse-ember-1.1-free' });
    const snapshot = await request(app).get('/api/v2/ai/settings');
    expect(snapshot.body).toMatchObject({ provider: 'opencode-go', model: 'muse-ember-1.1-free', ready: true });
    expect(snapshot.body.openCodeGoPins.map((pin: any) => pin.id)).toContain('muse-ember-1.1-free');
    const rejected = await request(app).put('/api/v2/ai/model').send({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe('MODEL_NOT_PINNED');
  });

  it('protects the settings screen with the server settings password', async () => {
    const { app } = await appWithOpencodeGo();
    const missing = await request(app).post('/api/v2/ai/unlock').send({});
    expect(missing.status).toBe(403);
    const wrong = await request(app).post('/api/v2/ai/unlock').set('X-Stragy-AI-Access', 'wrong').send({});
    expect(wrong.status).toBe(403);
    const right = await request(app).post('/api/v2/ai/unlock').set('X-Stragy-AI-Access', pass).send({});
    expect(right.status).toBe(200);
    expect(right.body).toEqual({ success: true });
  });
});
