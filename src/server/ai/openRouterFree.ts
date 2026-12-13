import type { FetchLike } from './provider';

export const OPENROUTER_FREE_MODEL = 'google/gemma-4-31b-it:free';
// Explicit operator selection only. These are alternatives, never fallbacks.
export const OPENROUTER_MUSE_FREE = 'meta/muse-ember-1.1:free';
export const isOpenRouterFreePin = (model: unknown): boolean =>
  model === OPENROUTER_FREE_MODEL || model === OPENROUTER_MUSE_FREE;
export const OPENROUTER_CATALOG = 'https://openrouter.ai/api/v1/models';
const MAX_BYTES = 2 * 1024 * 1024;

export function matchesFreeCatalog(raw: unknown, model: string, needsTools = false): boolean {
  if (!isOpenRouterFreePin(model) || !raw || typeof raw !== 'object' || !('data' in raw) || !Array.isArray(raw.data) || 'error' in raw) return false;
  const matches = raw.data.filter(row => row?.id === model);
  if (matches.length !== 1) return false;
  const row = matches[0];
  // Muse requires reasoning and currently defaults to max. Do not silently
  // lose the minimal-effort control or accept a different revision.
  if (model === OPENROUTER_MUSE_FREE && (
    row.canonical_slug !== 'meta/muse-ember-1.1-20261208' ||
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
