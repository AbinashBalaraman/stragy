import { afterEach, describe, expect, it } from 'vitest';
import { openSettingsBackend } from '../../server/ai/settingsDb';
import { AISettingsStore } from '../../server/ai/settingsStore';
import { runtimeSettings } from '../../server/ai/runtimeSettings';

/**
 * These run against a real Postgres only when TEST_DATABASE_URL is set, so the
 * normal suite never needs a database. Point it at a scratch branch, never at
 * production data: the table is created and the active row is overwritten.
 */
const url = process.env.TEST_DATABASE_URL ?? '';
const suite = url ? describe : describe.skip;

afterEach(() => { runtimeSettings.current = null; });

suite('AI settings on Postgres', () => {
  it('writes, reads back and clears the active choice', async () => {
    const backend = await openSettingsBackend({ databaseUrl: url });
    expect(backend.kind).toBe('postgres');
    await backend.save({ provider: 'openrouter', model: 'google/gemma-4-31b-it:free', updatedAt: new Date().toISOString() });
    expect(await backend.load()).toMatchObject({ provider: 'openrouter', model: 'google/gemma-4-31b-it:free' });
    await backend.clear();
    expect(await backend.load()).toBeNull();
    await backend.close();
  });

  it('survives a new store instance, which is what a deploy does', async () => {
    const env = { AI_PROVIDER: 'none', AI_COST_POLICY: 'free-only', OPENROUTER_API_KEY: 'fixture' } as Record<string, string>;
    const first = await AISettingsStore.open({ databaseUrl: url });
    await first.save({ provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free' }, env);
    await first.close();
    runtimeSettings.current = null;

    const second = await AISettingsStore.open({ databaseUrl: url });
    expect(second.persistence).toBe('postgres');
    expect(second.snapshot(env)).toMatchObject({ source: 'settings', model: 'nvidia/nemotron-3.5-super-vl:free' });
    await second.reset(env);
    await second.close();
  });

  it('falls back to memory instead of failing when the database is unreachable', async () => {
    const backend = await openSettingsBackend({ databaseUrl: 'postgresql://nobody:nothing@127.0.0.1:1/none' });
    expect(backend.kind).toBe('memory');
    await backend.save({ provider: 'none', model: null, updatedAt: new Date().toISOString() });
    expect(await backend.load()).toMatchObject({ provider: 'none' });
  });
});
