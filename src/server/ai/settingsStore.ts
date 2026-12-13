import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  AI_PROVIDERS, PROVIDER_SPECS, resolveAIConfig,
  type AIProviderName, type EnvLike,
} from './provider';
import { OPENROUTER_FREE_PINS, isOpenRouterFreePin } from './openRouterFree';
import { runtimeSettings } from './runtimeSettings';

export class AISettingsError extends Error {
  constructor(public code: string, message: string, public status = 422) { super(message); }
}

interface StoredSettings { schemaVersion: 1; provider: AIProviderName; model: string | null; updatedAt: string; }

export interface AISettingsInput { provider?: unknown; model?: unknown; apiKey?: unknown; clearKey?: unknown }

const clean = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/**
 * Operator-chosen AI provider and model.
 *
 * Provider and model are persisted when a file path is given. Keys are held in
 * memory only and never written to disk: a key on disk is a key in a backup, a
 * support bundle and a crash dump. Set keys as environment variables when they
 * must survive a restart.
 */
export class AISettingsStore {
  private stored: StoredSettings | null = null;
  private keys: Record<string, string> = {};

  private constructor(private filePath?: string) {}

  static async open(filePath?: string): Promise<AISettingsStore> {
    const store = new AISettingsStore(filePath);
    if (filePath) {
      try {
        const raw = await readFile(filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<StoredSettings>;
        if (parsed?.schemaVersion === 1 && typeof parsed.provider === 'string'
          && (AI_PROVIDERS as readonly string[]).includes(parsed.provider)) {
          store.stored = {
            schemaVersion: 1,
            provider: parsed.provider as AIProviderName,
            model: typeof parsed.model === 'string' && parsed.model ? parsed.model : null,
            updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
          };
          store.apply();
        }
      } catch (error) {
        // A missing file is a first run. Anything else is left for the caller:
        // silently discarding an unreadable settings file would hide a problem.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new AISettingsError('SETTINGS_UNREADABLE', 'The saved AI settings file could not be read.', 500);
      }
    }
    return store;
  }

  private apply(): void {
    if (!this.stored) { runtimeSettings.current = null; return; }
    runtimeSettings.current = { provider: this.stored.provider, model: this.stored.model, keys: { ...this.keys } };
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const body = JSON.stringify(this.stored, null, 2);
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = this.filePath + '.tmp';
    await writeFile(temporary, body, 'utf8');
    await rename(temporary, this.filePath);
  }

  /** Read-only view: never returns a key, only whether one is present and where it came from. */
  snapshot(env?: EnvLike) {
    const base = env ?? process.env;
    // The store reports what is in effect, which includes its own override.
    const cfg = resolveAIConfig();
    const keySource = (provider: Exclude<AIProviderName, 'none'>): 'settings' | 'env' | 'missing' => {
      if (this.keys[provider]) return 'settings';
      const spec = PROVIDER_SPECS[provider];
      return base[spec.keyEnv]?.trim() ? 'env' : 'missing';
    };
    return {
      success: true as const,
      source: this.stored ? 'settings' as const : 'environment' as const,
      provider: cfg.provider,
      model: cfg.model,
      state: cfg.state,
      ready: cfg.ready,
      costPolicy: cfg.costPolicy,
      persistence: this.filePath ? 'file' as const : 'memory' as const,
      updatedAt: this.stored?.updatedAt ?? null,
      keys: {
        settings: Boolean(this.keys.gemini || this.keys.openai || this.keys.openrouter || this.keys.deepseek || this.keys.tokenrouter),
        byProvider: {
          gemini: keySource('gemini'), openai: keySource('openai'), openrouter: keySource('openrouter'),
          deepseek: keySource('deepseek'), tokenrouter: keySource('tokenrouter'),
        },
      },
      providers: AI_PROVIDERS.filter(p => p !== 'none').map(provider => ({
        provider, keyEnv: PROVIDER_SPECS[provider].keyEnv, defaultModel: PROVIDER_SPECS[provider].defaultModel,
      })),
      freePins: OPENROUTER_FREE_PINS.map(pin => ({ id: pin.id, label: pin.label, vision: pin.vision })),
    };
  }

  async save(input: AISettingsInput, env?: EnvLike) {
    const base = env ?? process.env;
    const providerName = clean(input.provider).toLowerCase();
    if (!(AI_PROVIDERS as readonly string[]).includes(providerName)) {
      throw new AISettingsError('UNKNOWN_PROVIDER', 'Choose one of the listed providers.');
    }
    const provider = providerName as AIProviderName;

    let model: string | null = null;
    if (provider !== 'none') {
      const spec = PROVIDER_SPECS[provider];
      model = clean(input.model) || spec.defaultModel;
      if (!model) throw new AISettingsError('MISSING_MODEL', 'This provider has no default model, so choose one.');
      if (!spec.modelPattern.test(model)) throw new AISettingsError('INVALID_MODEL', 'That model name is not a valid identifier for this provider.');
      const policy = (base.AI_COST_POLICY ?? '').trim();
      if (provider === 'openrouter' && policy === 'free-only' && !isOpenRouterFreePin(model)) {
        throw new AISettingsError('MODEL_NOT_PINNED', 'Free-only policy: choose one of the approved free pins. Nothing was changed.');
      }
    }

    const apiKey = clean(input.apiKey);
    if (apiKey && provider !== 'none') {
      if (apiKey.length > 400) throw new AISettingsError('KEY_TOO_LONG', 'That key is longer than any provider accepts.');
      this.keys[provider] = apiKey;
    }
    if (input.clearKey === true && provider !== 'none') delete this.keys[provider];

    this.stored = { schemaVersion: 1, provider, model, updatedAt: new Date().toISOString() };
    this.apply();
    await this.persist();
    return this.snapshot(env);
  }

  async reset(env?: EnvLike) {
    this.stored = null;
    this.keys = {};
    this.apply();
    await this.persist();
    return this.snapshot(env);
  }
}
