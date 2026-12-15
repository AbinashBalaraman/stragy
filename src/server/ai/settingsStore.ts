import {
  AI_PROVIDERS, PROVIDER_SPECS, resolveAIConfig,
  type AIProviderName, type EnvLike,
} from './provider';
import { OPENROUTER_FREE_PINS, isOpenRouterFreePin } from './openRouterFree';
import { OPENCODE_GO_FREE_PINS, isOpenCodeGoFreeModel } from './opencodeGo';
import { runtimeSettings } from './runtimeSettings';
import { openSettingsBackend, type PersistenceKind, type SettingsBackend, type StoredChoice } from './settingsDb';

export class AISettingsError extends Error {
  constructor(public code: string, message: string, public status = 422) { super(message); }
}

export interface AISettingsInput { provider?: unknown; model?: unknown; apiKey?: unknown; clearKey?: unknown }
export interface AISettingsOpenOptions { databaseUrl?: string; filePath?: string }

const clean = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/**
 * Operator-chosen AI provider and model.
 *
 * The choice is kept in a durable backend when one is configured (Postgres via
 * DATABASE_URL, or a file on a persistent disk) and in memory otherwise. Keys
 * entered in the app are held in process memory only: a key on disk is a key in
 * a backup, a support bundle and a crash dump.
 */
export class AISettingsStore {
  private stored: StoredChoice | null = null;
  private keys: Record<string, string> = {};

  private constructor(private backend: SettingsBackend) {}

  static async open(options: AISettingsOpenOptions = {}): Promise<AISettingsStore> {
    const backend = await openSettingsBackend(options);
    const store = new AISettingsStore(backend);
    try {
      const stored = await backend.load();
      if (stored && (AI_PROVIDERS as readonly string[]).includes(stored.provider)) {
        store.stored = { provider: stored.provider, model: stored.model, updatedAt: stored.updatedAt };
        store.apply();
      }
    } catch (error) {
      throw new AISettingsError('SETTINGS_UNREADABLE', 'The saved AI settings could not be read: ' + (error as Error).message, 500);
    }
    return store;
  }

  get persistence(): PersistenceKind { return this.backend.kind; }

  private apply(): void {
    if (!this.stored) { runtimeSettings.current = null; return; }
    runtimeSettings.current = { provider: this.stored.provider, model: this.stored.model, keys: { ...this.keys } };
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
      // 'postgres' and 'file' survive a restart and a deploy; memory does not.
      persistence: this.persistence,
      updatedAt: this.stored?.updatedAt ?? null,
      keys: {
        settings: Boolean(this.keys.gemini || this.keys.openai || this.keys.openrouter || this.keys.deepseek || this.keys.tokenrouter || this.keys['opencode-go']),
        byProvider: {
          gemini: keySource('gemini'), openai: keySource('openai'), openrouter: keySource('openrouter'),
          deepseek: keySource('deepseek'), tokenrouter: keySource('tokenrouter'), 'opencode-go': keySource('opencode-go'),
        },
      },
      providers: AI_PROVIDERS.filter(p => p !== 'none').map(provider => ({
        provider, keyEnv: PROVIDER_SPECS[provider].keyEnv, defaultModel: PROVIDER_SPECS[provider].defaultModel,
      })),
      freePins: OPENROUTER_FREE_PINS.map(pin => ({ id: pin.id, label: pin.label, vision: pin.vision })),
      openCodeGoPins: OPENCODE_GO_FREE_PINS.map(pin => ({ id: pin.id, label: pin.label, vision: pin.vision })),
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
      if (policy === 'free-only' && provider === 'openrouter' && !isOpenRouterFreePin(model)) {
        throw new AISettingsError('MODEL_NOT_PINNED', 'Free-only policy: choose one of the approved free pins. Nothing was changed.');
      }
      if (policy === 'free-only' && provider === 'opencode-go' && !isOpenCodeGoFreeModel(model)) {
        throw new AISettingsError('MODEL_NOT_PINNED', 'Free-only policy: choose one of the approved OpenCode Go free models. Nothing was changed.');
      }
    }

    const apiKey = clean(input.apiKey);
    if (apiKey && provider !== 'none') {
      if (apiKey.length > 400) throw new AISettingsError('KEY_TOO_LONG', 'That key is longer than any provider accepts.');
      this.keys[provider] = apiKey;
    }
    if (input.clearKey === true && provider !== 'none') delete this.keys[provider];

    const choice: StoredChoice = { provider, model, updatedAt: new Date().toISOString() };
    // Persist before applying, so a failed write cannot leave the app running a
    // choice that was never stored.
    await this.backend.save(choice);
    this.stored = choice;
    this.apply();
    return this.snapshot(base);
  }

  async reset(env?: EnvLike) {
    await this.backend.clear();
    this.stored = null;
    this.keys = {};
    this.apply();
    return this.snapshot(env);
  }

  async close(): Promise<void> { await this.backend.close(); }
}
