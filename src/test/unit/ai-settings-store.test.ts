import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AISettingsError, AISettingsStore } from '../../server/ai/settingsStore';
import { OPENROUTER_FREE_MODEL } from '../../server/ai/openRouterFree';
import { runtimeSettings } from '../../server/ai/runtimeSettings';

const dirs: string[] = [];
async function tempFile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stragy-settings-'));
  dirs.push(dir);
  return path.join(dir, 'ai-settings.json');
}
afterEach(async () => {
  runtimeSettings.current = null;
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const env = { AI_PROVIDER: 'none', AI_COST_POLICY: 'free-only', OPENROUTER_API_KEY: 'env-key' } as Record<string, string>;

describe('AI settings store', () => {
  it('persists provider and model but never the key', async () => {
    const file = await tempFile();
    const store = await AISettingsStore.open({ filePath: file });
    await store.save({ provider: 'openrouter', model: OPENROUTER_FREE_MODEL, apiKey: 'secret-entered-key' }, env);
    const onDisk = await readFile(file, 'utf8');
    expect(onDisk).toContain(OPENROUTER_FREE_MODEL);
    expect(onDisk).not.toContain('secret-entered-key');
    expect(JSON.parse(onDisk)).toMatchObject({ schemaVersion: 1, provider: 'openrouter', model: OPENROUTER_FREE_MODEL });
  });

  it('restores the saved model on reopen, with no key and an honest state', async () => {
    const file = await tempFile();
    const first = await AISettingsStore.open({ filePath: file });
    await first.save({ provider: 'openrouter', model: OPENROUTER_FREE_MODEL, apiKey: 'secret' }, env);
    runtimeSettings.current = null;
    const second = await AISettingsStore.open({ filePath: file });
    const snapshot = second.snapshot(env);
    expect(snapshot).toMatchObject({ source: 'settings', provider: 'openrouter', model: OPENROUTER_FREE_MODEL, persistence: 'file' });
    // The environment still supplies the key; the saved file never did.
    expect(snapshot.keys.byProvider.openrouter).toBe('env');
  });

  it('refuses a non-pinned model under free-only and changes nothing', async () => {
    const store = await AISettingsStore.open();
    await expect(store.save({ provider: 'openrouter', model: 'other/thing:free' }, env))
      .rejects.toBeInstanceOf(AISettingsError);
    expect(runtimeSettings.current).toBeNull();
  });

  it('allows a non-pinned model when the policy is not free-only', async () => {
    const store = await AISettingsStore.open();
    await store.save({ provider: 'openrouter', model: 'anthropic/claude-sonnet-5' }, { ...env, AI_COST_POLICY: 'operator-approved' });
    expect(store.snapshot({ ...env, AI_COST_POLICY: 'operator-approved' })).toMatchObject({ model: 'anthropic/claude-sonnet-5' });
  });

  it('falls back to the provider default, and refuses when there is none', async () => {
    const store = await AISettingsStore.open();
    await store.save({ provider: 'gemini' }, env);
    expect(store.snapshot(env).model).toBe('gemini-2.0-flash');
    await expect(store.save({ provider: 'openrouter', model: '' }, { ...env, AI_COST_POLICY: 'operator-approved' }))
      .rejects.toMatchObject({ code: 'MISSING_MODEL' });
  });

  it('clears a session key on request and reports where the key came from', async () => {
    const store = await AISettingsStore.open();
    await store.save({ provider: 'gemini', apiKey: 'entered' }, env);
    expect(store.snapshot(env).keys.byProvider.gemini).toBe('settings');
    await store.save({ provider: 'gemini', clearKey: true }, env);
    expect(store.snapshot(env).keys.byProvider.gemini).toBe('missing');
  });

  it('reset returns to the deployed environment', async () => {
    const store = await AISettingsStore.open();
    await store.save({ provider: 'gemini' }, env);
    const reset = await store.reset(env);
    expect(reset.source).toBe('environment');
    expect(runtimeSettings.current).toBeNull();
  });

  it('never returns a key value in a snapshot', async () => {
    const store = await AISettingsStore.open();
    await store.save({ provider: 'gemini', apiKey: 'super-secret-value' }, env);
    expect(JSON.stringify(store.snapshot(env))).not.toContain('super-secret-value');
  });
});
