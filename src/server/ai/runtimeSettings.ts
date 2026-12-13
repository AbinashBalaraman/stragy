/**
 * In-process AI settings overrides.
 *
 * Kept in its own module so both the resolver and the settings store can read
 * it without an import cycle. Nothing here reads the environment or touches the
 * network. A null value means "use the environment exactly as deployed".
 */
export interface AISettingsRuntime {
  /** Provider selected in the app, or 'none'. */
  provider: string;
  /** Model selected in the app; null lets the provider spec decide. */
  model: string | null;
  /** Keys entered in the app, per provider key env name. Never written to disk. */
  keys: Record<string, string>;
}

export const runtimeSettings: { current: AISettingsRuntime | null } = { current: null };
