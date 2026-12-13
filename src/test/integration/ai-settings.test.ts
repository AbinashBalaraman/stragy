import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/app';
import { parseConfig } from '../../server/config';
import { OPENROUTER_FREE_MODEL, OPENROUTER_MUSE_FREE } from '../../server/ai/openRouterFree';
import { runtimeSettings } from '../../server/ai/runtimeSettings';

const pass = 'synthetic-for-unit-tests-only-0000000';
const route = '/api/v2/ai/settings';
const openrouterKey = 'fixture-openrouter-key';

async function setup() {
  vi.stubEnv('OPENROUTER_API_KEY', openrouterKey);
  vi.stubEnv('STRAGY_AI_ACCESS_TOKEN', pass);
  vi.stubEnv('AI_MODEL', OPENROUTER_FREE_MODEL);
  const app = await createApp({
    config: parseConfig({
      NODE_ENV: 'test', DATA_MODE: 'real', MARKET_PROVIDER: 'yahoo', EXPOSURE_MODE: 'public-research',
      AI_PROVIDER: 'openrouter', AI_COST_POLICY: 'free-only',
    }),
  });
  return app;
}

afterEach(() => { vi.unstubAllEnvs(); runtimeSettings.current = null; });

describe('AI settings', () => {
  it('reports the deployed configuration without ever returning a key', async () => {
    const app = await setup();
    const response = await request(app).get(route);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      source: 'environment', provider: 'openrouter', model: OPENROUTER_FREE_MODEL,
      costPolicy: 'free-only', persistence: 'memory',
    });
    expect(response.body.keys.byProvider.openrouter).toBe('env');
    expect(response.text).not.toContain(openrouterKey);
    expect(response.text).not.toContain(pass);
  });

  it('refuses writes without the operator passphrase', async () => {
    const app = await setup();
    const missing = await request(app).put(route).send({ provider: 'openrouter', model: OPENROUTER_MUSE_FREE });
    expect(missing.status).toBe(403);
    const wrong = await request(app).put(route).set('X-Stragy-AI-Access', 'wrong-passphrase').send({ provider: 'openrouter', model: OPENROUTER_MUSE_FREE });
    expect(wrong.status).toBe(403);
    expect(runtimeSettings.current).toBeNull();
  });

  it('refuses a free-suffixed model that is not an approved pin', async () => {
    const app = await setup();
    const response = await request(app).put(route).set('X-Stragy-AI-Access', pass)
      .send({ provider: 'openrouter', model: 'someone/other-model:free' });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('MODEL_NOT_PINNED');
    expect(runtimeSettings.current).toBeNull();
  });

  it('applies a pinned model and a session key, and reports it in capabilities', async () => {
    const app = await setup();
    const saved = await request(app).put(route).set('X-Stragy-AI-Access', pass)
      .send({ provider: 'openrouter', model: OPENROUTER_MUSE_FREE, apiKey: 'fixture-entered-key' });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ source: 'settings', model: OPENROUTER_MUSE_FREE, ready: true });
    expect(saved.body.keys.byProvider.openrouter).toBe('settings');
    expect(saved.text).not.toContain('fixture-entered-key');

    const capabilities = await request(app).get('/api/v2/capabilities');
    expect(capabilities.body.ai.model).toBe(OPENROUTER_MUSE_FREE);
    expect(capabilities.body.ai.openRouterFreeModels.map((entry: { id: string }) => entry.id)).toContain(OPENROUTER_MUSE_FREE);
  });

  it('resets back to the deployed environment', async () => {
    const app = await setup();
    await request(app).put(route).set('X-Stragy-AI-Access', pass)
      .send({ provider: 'gemini', model: 'gemini-2.0-flash', apiKey: 'fixture-gemini-key' });
    const reset = await request(app).delete(route).set('X-Stragy-AI-Access', pass);
    expect(reset.status).toBe(200);
    expect(reset.body).toMatchObject({ source: 'environment', provider: 'openrouter', model: OPENROUTER_FREE_MODEL });
    expect(runtimeSettings.current).toBeNull();
  });

  it('never accepts an invalid provider or an over-long key', async () => {
    const app = await setup();
    const provider = await request(app).put(route).set('X-Stragy-AI-Access', pass).send({ provider: 'nope', model: 'x' });
    expect(provider.status).toBe(422);
    expect(provider.body.error.code).toBe('UNKNOWN_PROVIDER');
    const key = await request(app).put(route).set('X-Stragy-AI-Access', pass)
      .send({ provider: 'openrouter', model: OPENROUTER_FREE_MODEL, apiKey: 'k'.repeat(401) });
    expect(key.status).toBe(422);
    expect(key.body.error.code).toBe('KEY_TOO_LONG');
  });
});
