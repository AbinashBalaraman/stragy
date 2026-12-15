import { afterEach, describe, expect, it, vi } from 'vitest';
import { callProvider, createRequestBudget, resolveAIConfig } from '../../server/ai/provider';
import { isOpenCodeGoFreeModel, OPENCODE_GO_FREE_PINS } from '../../server/ai/opencodeGo';
import { AISettingsStore } from '../../server/ai/settingsStore';
import { runtimeSettings } from '../../server/ai/runtimeSettings';
import { fakeResponse, openAIBody, recordingFetch } from '../../server/ai/testFixtures';
import { OPENROUTER_FREE_MODEL } from '../../server/ai/openRouterFree';

afterEach(() => { runtimeSettings.current = null; vi.unstubAllEnvs(); });

const env = {
  AI_PROVIDER: 'opencode-go', AI_MODEL: 'muse-ember-1.1-free',
  OPENCODE_API_KEY: 'fixture-opencode-go-key', AI_COST_POLICY: 'free-only',
} as Record<string, string>;

describe('OpenCode Go provider', () => {
  it('resolves with the documented endpoint, key variable and free default model', () => {
    expect(resolveAIConfig({ AI_PROVIDER: 'opencode-go', OPENCODE_API_KEY: 'fixture' })).toMatchObject({
      provider: 'opencode-go', model: 'muse-ember-1.1-free', ready: true, keyPresent: true, endpointHost: 'opencode.ai',
    });
    expect(resolveAIConfig({ AI_PROVIDER: 'opencode-go' })).toMatchObject({ state: 'missing_key', model: 'muse-ember-1.1-free' });
    expect(resolveAIConfig({ ...env, AI_MODEL: 'Bad Model' }).state).toBe('invalid_model');
    expect(isOpenCodeGoFreeModel('muse-ember-1.1-free')).toBe(true);
    expect(isOpenCodeGoFreeModel('subq-savant-1.4-free')).toBe(true);
    expect(isOpenCodeGoFreeModel('deepseek-v4.1-flash')).toBe(false);
    expect(OPENCODE_GO_FREE_PINS.every(pin => pin.vision)).toBe(true);
  });

  it('sends OpenAI-compatible requests to opencode.ai with identity and session headers', async () => {
    const cfg = resolveAIConfig(env);
    const fetch = recordingFetch(() => fakeResponse({ body: openAIBody('OpenCode Go answer') }));
    const result = await callProvider(cfg, { system: 'sys', user: 'hi', json: false, sessionId: 'thread-abc' }, { fetch, budget: createRequestBudget() });
    expect(result).toMatchObject({ ok: true, text: 'OpenCode Go answer', provider: 'opencode-go', model: 'muse-ember-1.1-free' });
    expect(fetch.calls).toHaveLength(1);
    expect(fetch.calls[0].url).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions');
    expect(fetch.calls[0].init.headers.Authorization).toBe('Bearer fixture-opencode-go-key');
    expect(fetch.calls[0].init.headers['User-Agent']).toBe('stragy-research/2.0');
    expect(fetch.calls[0].init.headers['x-opencode-session']).toBe('thread-abc');
    const body = JSON.parse(fetch.calls[0].init.body);
    expect(body).toMatchObject({ model: 'muse-ember-1.1-free', reasoning_effort: 'minimal', temperature: 0.2 });
    expect(body).not.toHaveProperty('provider');
  });

  it('refuses a non-free OpenCode Go model under free-only before any request', async () => {
    const cfg = resolveAIConfig({ ...env, AI_MODEL: 'deepseek-v4.1-flash' });
    expect(cfg.ready).toBe(true);
    const fetch = recordingFetch(() => fakeResponse({ body: openAIBody('must not happen') }));
    const result = await callProvider(cfg, { system: 's', user: 'u', json: false }, { fetch, budget: createRequestBudget() });
    expect(result).toMatchObject({ ok: false, code: 'cost_not_approved' });
    expect(fetch.calls).toHaveLength(0);
  });

  it('accepts OpenCode Go free pins in settings and reports its pins and key source', async () => {
    vi.stubEnv('OPENCODE_API_KEY', 'fixture-opencode-go-key');
    const store = await AISettingsStore.open();
    const saved = await store.save({ provider: 'opencode-go', model: 'subq-savant-1.4-free' }, env);
    expect(saved).toMatchObject({ provider: 'opencode-go', model: 'subq-savant-1.4-free', ready: true });
    expect(saved.keys.byProvider['opencode-go']).toBe('env');
    expect(saved.openCodeGoPins.map(pin => pin.id)).toContain('muse-ember-1.1-free');
    await expect(store.save({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, env)).rejects.toMatchObject({ code: 'MODEL_NOT_PINNED' });
    expect(runtimeSettings.current).toMatchObject({ provider: 'opencode-go', model: 'subq-savant-1.4-free' });
  });

  it('does not apply the app-side hourly request budget to OpenCode Go', async () => {
    const cfg = resolveAIConfig({ ...env, AI_MAX_REQUESTS_PER_HOUR: '1' });
    const fetch = recordingFetch(() => fakeResponse({ body: openAIBody('ok') }));
    const budget = { tryConsume: vi.fn(() => false) };
    const result = await callProvider(cfg, { system: 's', user: 'u', json: false }, { fetch, budget });
    expect(result.ok).toBe(true);
    expect(budget.tryConsume).not.toHaveBeenCalled();
  });
});
