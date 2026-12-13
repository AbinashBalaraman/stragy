import type { FetchLike } from './provider';

/**
 * Approved OpenRouter free variants.
 *
 * Explicit operator selection only: a model must be listed here, and its live
 * catalog record must still prove zero price before any prompt is sent. These
 * are alternatives, never fallbacks.
 *
 * Every pin below was accepted by the same catalog gate
 * (matchesFreeCatalog) against the live catalog when it was added: pricing of
 * exactly prompt 0 / completion 0, no expiry, the chat-completions endpoint,
 * and the parameters the copilot needs (tools, response_format, temperature,
 * max_tokens).
 */
export interface OpenRouterFreePin {
  /** Catalog id, exactly as OpenRouter publishes it. */
  id: string;
  /** Short name for docs and operator messages. */
  label: string;
  /** True when the model accepts images, so chart review can use it. */
  vision: boolean;
  /**
   * When a vendor pins a specific revision, require it. Used where a different
   * revision would silently change behavior (Muse defaults to max reasoning).
   */
  canonicalSlug?: string;
  /** Require an explicit minimal reasoning effort to be available. */
  minimalReasoning?: boolean;
}

export const OPENROUTER_FREE_PINS: readonly OpenRouterFreePin[] = [
  { id: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B', vision: true },
  { id: 'google/gemma-4-26b-a4b-it:free', label: 'Gemma 4 26B A4B', vision: true },
  { id: 'nvidia/nemotron-3.5-super-vl:free', label: 'Nemotron 3.5 Super VL', vision: true },
  { id: 'liquid/lfm-3-1.7b:free', label: 'LFM 3 1.7B', vision: false },
  {
    id: 'meta/muse-ember-1.1:free',
    label: 'Muse Ember 1.1',
    vision: true,
    canonicalSlug: 'meta/muse-ember-1.1-20261208',
    minimalReasoning: true,
  },
];

export const OPENROUTER_FREE_MODEL = 'google/gemma-4-31b-it:free';
export const OPENROUTER_MUSE_FREE = 'meta/muse-ember-1.1:free';
export const OPENROUTER_CATALOG = 'https://openrouter.ai/api/v1/models';
const MAX_BYTES = 2 * 1024 * 1024;

export function openRouterFreePin(model: unknown): OpenRouterFreePin | undefined {
  return typeof model === 'string' ? OPENROUTER_FREE_PINS.find(entry => entry.id === model) : undefined;
}

export const isOpenRouterFreePin = (model: unknown): boolean => Boolean(openRouterFreePin(model));

/** Pins that can read a chart image, for the operator message. */
export const openRouterVisionPins = (): OpenRouterFreePin[] => OPENROUTER_FREE_PINS.filter(entry => entry.vision);

export function matchesFreeCatalog(raw: unknown, model: string, needsTools = false): boolean {
  const pin = openRouterFreePin(model);
  if (!pin || !raw || typeof raw !== 'object' || !('data' in raw) || !Array.isArray(raw.data) || 'error' in raw) return false;
  const matches = raw.data.filter(row => row?.id === model);
  if (matches.length !== 1) return false;
  const row = matches[0];
  // A vendor revision we did not approve can change defaults under us.
  if (pin.canonicalSlug && row.canonical_slug !== pin.canonicalSlug) return false;
  // Muse requires reasoning and currently defaults to max. Do not silently
  // lose the minimal-effort control.
  if (pin.minimalReasoning && (
    row.reasoning?.mandatory !== true ||
    !Array.isArray(row.reasoning.supported_efforts) ||
    !row.reasoning.supported_efforts.includes('minimal') ||
    !Array.isArray(row.supported_parameters) || !row.supported_parameters.includes('reasoning')
  )) return false;
  // Approve only the observed text pricing schema. New fees, tiers or
  // malformed values require review, even on a model still named :free.
  return row.pricing?.prompt === '0' && row.pricing.completion === '0'
    && Object.keys(row.pricing).length === 2
    && !Object.keys(row).some(key => key !== 'pricing' && /pric|tier|cost|fee|billing|surcharge/i.test(key))
    && row.expiration_date === null
    && Array.isArray(row.endpoints) && row.endpoints.includes('/api/v1/chat/completions')
    && Array.isArray(row.supported_parameters)
    && (!needsTools || ['tools', 'tool_choice'].every(key => row.supported_parameters.includes(key)))
    && ['response_format', 'temperature', 'max_tokens'].every(key => row.supported_parameters.includes(key));
}

/** Public, keyless GET under the same deadline as the completion. Bound decoded bytes too. */
export async function verifyOpenRouterFree(fetcher: FetchLike, model: string, signal: AbortSignal, needsTools = false, onRateLimit?: (headers: Headers) => void): Promise<boolean> {
  if (signal.aborted || !isOpenRouterFreePin(model)) return false;
  try {
    const response: Response = await fetcher(OPENROUTER_CATALOG, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { Accept: 'application/json' }, signal,
    });
    if (response.status === 429) onRateLimit?.(response.headers);
    if (response.status !== 200 || response.redirected || !response.body ||
        Number(response.headers.get('content-length')) > MAX_BYTES ||
        response.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      await response.body?.cancel();
      return false;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (signal.aborted || size > MAX_BYTES) { await reader.cancel(); return false; }
        chunks.push(chunk.value);
      }
    } finally { reader.releaseLock(); }
    return !signal.aborted && matchesFreeCatalog(JSON.parse(Buffer.concat(chunks).toString('utf8')), model, needsTools);
  } catch { return false; }
}
