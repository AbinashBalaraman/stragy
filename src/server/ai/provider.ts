/**
 * Explicit, single-provider AI adapter.
 *
 * Rules enforced here:
 *  - exactly one provider chosen by AI_PROVIDER (none|gemini|openai|openrouter|deepseek)
 *  - each provider reads only its own key (GEMINI_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, DEEPSEEK_API_KEY)
 *  - fixed, allowlisted HTTPS endpoint per provider (no user supplied URLs, no redirects)
 *  - no cross-provider and no cross-model fallback, no retries
 *  - bounded timeout, output tokens, request body, response size and request count
 *  - nothing here runs at import or startup; the network is only touched inside callProvider()
 *  - the key never appears in status, errors, or enumerable config properties
 */

import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { MARKET_TOOL_NAMES, marketToolDefinitions, type MarketToolName } from '../../shared/contracts/market-tools';
import { CONTEXT_TOOL, contextToolRequest, isContextCall } from './contextTool';
import { openRouterConsent } from './consent';
import { OPENROUTER_MUSE_FREE, verifyOpenRouterFree } from './openRouterFree';
import { OPENCODE_GO_DEFAULT_MODEL, isOpenCodeGoFreeModel } from './opencodeGo';
import { runtimeSettings } from './runtimeSettings';
import { verifyFreeModel, VERIFIED_FREE_MODEL, VERIFIED_FREE_MODELS } from './freeModel';
export type AIProviderName = 'none' | 'gemini' | 'openai' | 'openrouter' | 'deepseek' | 'tokenrouter' | 'opencode-go';
export const AI_PROVIDERS: readonly AIProviderName[] = ['none', 'gemini', 'openai', 'openrouter', 'deepseek', 'tokenrouter', 'opencode-go'];

/** OpenCode Go asks clients to identify themselves and keep one session id per conversation. */
export const OPENCODE_GO_USER_AGENT = 'stragy-research/2.0';
const OPENCODE_GO_PROCESS_SESSION = randomUUID();

export type AIConfigState = 'locked' | 'disabled' | 'missing_key' | 'missing_model' | 'invalid_model' | 'invalid_provider' | 'ready';

export type FetchLike = (input: string, init?: any) => Promise<any>;
export type EnvLike = Record<string, string | undefined>;

export const AI_LIMITS = {
  defaultTimeoutMs: 20_000,
  minTimeoutMs: 1_000,
  maxTimeoutMs: 60_000,
  defaultOutputTokens: 1_500,
  minOutputTokens: 64,
  maxOutputTokens: 4_000,
  maxRequestBodyBytes: 64 * 1024,
  maxResponseBytes: 256 * 1024,
  defaultRequestsPerHour: 600,
  maxRequestsPerHour: 600,
} as const;

interface ProviderSpec {
  keyEnv: string;
  host: string;
  defaultModel: string | null;
  modelPattern: RegExp;
  url: (model: string) => string;
}

export const PROVIDER_SPECS: Record<Exclude<AIProviderName, 'none'>, ProviderSpec> = {
  'opencode-go': {
    keyEnv: 'OPENCODE_API_KEY', host: 'opencode.ai', defaultModel: OPENCODE_GO_DEFAULT_MODEL,
    modelPattern: /^[a-z0-9][a-z0-9.-]{1,63}$/,
    url: () => 'https://opencode.ai/inference/go/openai/v1/chat/completions',
  },
  tokenrouter: {
    keyEnv: 'TOKENROUTER_API_KEY', host: 'api.tokenrouter.com', defaultModel: null,
    modelPattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/,
    url: () => 'https://api.tokenrouter.com/v1/chat/completions',
  },
  gemini: {
    keyEnv: 'GEMINI_API_KEY',
    host: 'generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.0-flash',
    modelPattern: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
    url: (m) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`,
  },
  openai: {
    keyEnv: 'OPENAI_API_KEY',
    host: 'api.openai.com',
    defaultModel: 'gpt-4o-mini',
    modelPattern: /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/,
    url: () => 'https://api.openai.com/v1/chat/completions',
  },
  openrouter: {
    keyEnv: 'OPENROUTER_API_KEY',
    host: 'openrouter.ai',
    // No default: OpenRouter routes to many paid/free models, so the operator must choose one.
    defaultModel: null,
    modelPattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/,
    url: () => 'https://openrouter.ai/api/v1/chat/completions',
  },
  deepseek: {
    keyEnv: 'DEEPSEEK_API_KEY',
    host: 'api.deepseek.com',
    defaultModel: 'deepseek-chat',
    modelPattern: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
    url: () => 'https://api.deepseek.com/chat/completions',
  },
};

export interface AIRuntimeConfig {
  provider: AIProviderName;
  model: string | null;
  state: AIConfigState;
  /** true only when provider selected AND its own key present AND model valid */
  ready: boolean;
  keyPresent: boolean;
  endpointHost: string | null;
  timeoutMs: number;
  maxOutputTokens: number;
  requestsPerHour: number;
  costPolicy?: 'free-only' | 'operator-approved';
  /** Non-enumerable: never serialised, never logged by JSON.stringify. */
  readonly apiKey?: string;
}

function clampInt(raw: string | undefined, def: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function resolveAIConfig(env?: EnvLike): AIRuntimeConfig {
  // Settings saved in the app win over the deployed environment, but only for
  // the live process environment: an explicitly passed env (tests, fixtures)
  // stays authoritative for itself.
  const base: EnvLike = env ?? process.env;
  const override = env === undefined ? runtimeSettings.current : null;
  let applied: EnvLike = base;
  if (override) {
    applied = { ...base, AI_PROVIDER: override.provider, AI_MODEL: override.model ?? base.AI_MODEL };
    const spec = override.provider in PROVIDER_SPECS
      ? PROVIDER_SPECS[override.provider as Exclude<AIProviderName, 'none'>]
      : null;
    if (spec) {
      const saved = override.keys[override.provider];
      if (saved) applied = { ...applied, [spec.keyEnv]: saved };
    }
  }
  const rawProvider = (applied.AI_PROVIDER ?? 'none').trim().toLowerCase() || 'none';
  const timeoutMs = clampInt(applied.AI_TIMEOUT_MS, AI_LIMITS.defaultTimeoutMs, AI_LIMITS.minTimeoutMs, AI_LIMITS.maxTimeoutMs);
  const maxOutputTokens = clampInt(applied.AI_MAX_OUTPUT_TOKENS, AI_LIMITS.defaultOutputTokens, AI_LIMITS.minOutputTokens, AI_LIMITS.maxOutputTokens);
  const requestsPerHour = clampInt(applied.AI_MAX_REQUESTS_PER_HOUR, AI_LIMITS.defaultRequestsPerHour, 1, AI_LIMITS.maxRequestsPerHour);

  const build = (provider: AIProviderName, model: string | null, state: AIConfigState, key?: string, host: string | null = null): AIRuntimeConfig => {
    const cfg: AIRuntimeConfig = {
      provider, model, state,
      ready: state === 'ready',
      keyPresent: Boolean(key),
      endpointHost: host,
      timeoutMs, maxOutputTokens,
      // OpenRouter free pins have no app-side hourly request cap. The provider's
      // own upstream limits still apply and are reported honestly if hit.
      requestsPerHour: provider === 'openrouter' || provider === 'opencode-go' ? Number.MAX_SAFE_INTEGER : requestsPerHour,
      costPolicy: applied.AI_COST_POLICY === 'free-only' ? 'free-only' : 'operator-approved',
    };
    if (key && state === 'ready') Object.defineProperty(cfg, 'apiKey', { value: key, enumerable: false });
    return cfg;
  };

  if (!(AI_PROVIDERS as readonly string[]).includes(rawProvider)) return build('none', null, 'invalid_provider');
  const consent = openRouterConsent.getStore();
  if (rawProvider === 'openrouter' && consent && consent !== 'allowed') return build('none', null, consent);
  if (rawProvider === 'none') return build('none', null, 'disabled');

  const provider = rawProvider as Exclude<AIProviderName, 'none'>;
  const spec = PROVIDER_SPECS[provider];
  // Only this provider's own key is consulted. Other providers' keys are never read.
  const key = (applied[spec.keyEnv] ?? '').trim();
  if (provider === 'tokenrouter' && applied.TOKENROUTER_BASE_URL && applied.TOKENROUTER_BASE_URL.replace(/\/$/, '') !== 'https://api.tokenrouter.com/v1') return build(provider, null, 'invalid_provider');
  let requestedModel = (applied.AI_MODEL ?? (provider === 'tokenrouter' ? applied.TOKENROUTER_MODEL : '') ?? '').trim();
  // TokenRouter retires free models. In free-only mode, do not keep failing
  // every request because Render still has an old AI_MODEL; select the current
  // pinned zero-priced model instead. Operator-approved mode keeps the choice.
  if (provider === 'tokenrouter' && applied.AI_COST_POLICY === 'free-only' && requestedModel && !(VERIFIED_FREE_MODELS as readonly string[]).includes(requestedModel)) {
    requestedModel = VERIFIED_FREE_MODEL;
  }
  const model = requestedModel || spec.defaultModel;

  if (!key) return build(provider, model, 'missing_key', undefined, spec.host);
  if (!model) return build(provider, null, 'missing_model', key, spec.host);
  if (!spec.modelPattern.test(model)) return build(provider, null, 'invalid_model', key, spec.host);
  return build(provider, model, 'ready', key, spec.host);
}

export type ProviderErrorCode =
  | 'not_configured' | 'budget_exceeded' | 'request_too_large' | 'timeout' | 'network_error'
  | 'http_error' | 'response_too_large' | 'invalid_response' | 'empty_response' | 'refusal' | 'cost_not_approved';

// Decode exactly one model-selected call as untrusted data. The planner
// separately validates its arguments against the selected local schema.
const marketToolReply = z.object({
  error:z.never().optional(),
  choices:z.tuple([z.object({
    finish_reason:z.literal('tool_calls'),
    message:z.object({
      role:z.literal('assistant').optional(), content:z.literal('').nullish(),
      refusal:z.null().optional(), function_call:z.null().optional(),
      tool_calls:z.tuple([z.object({
        id:z.string().min(1).max(256), type:z.literal('function'), index:z.literal(0).optional(),
        function:z.object({name:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),arguments:z.string().min(2).max(16384)}).strict(),
      }).strict()]),
    }),
  })]),
});
export interface ProviderCallSuccess { ok: true; text: string; marketCall?: {name:string; arguments:string}; tool?: typeof CONTEXT_TOOL; provider: AIProviderName; model: string }
export interface ProviderCallFailure { ok: false; code: ProviderErrorCode; message: string; status?: number }
export type ProviderCallResult = ProviderCallSuccess | ProviderCallFailure;

export interface ProviderRequest {
  system: string;
  /** Stable conversation/session id for providers that ask for one (OpenCode Go). */
  sessionId?: string;
  /** Single user message containing JSON-encoded untrusted data. */
  user: string;
  json: boolean;
  tool?: typeof CONTEXT_TOOL;
  marketPlan?: true;
  candidates?: readonly MarketToolName[];
  argumentNames?: readonly string[];
}

/** Rolling-window request budget. Injectable for tests. */
export interface RequestBudget { tryConsume(limit: number): boolean }
export function createRequestBudget(now: () => number = Date.now, windowMs = 3_600_000): RequestBudget {
  const stamps: number[] = [];
  return {
    tryConsume(limit: number) {
      const t = now();
      while (stamps.length && t - stamps[0] >= windowMs) stamps.shift();
      if (stamps.length >= limit) return false;
      stamps.push(t);
      return true;
    },
  };
}
const defaultBudget = createRequestBudget();

export interface ProviderDeps {
  fetch?: FetchLike;
  budget?: RequestBudget;
}

// Display only a derived, bounded delay. Provider bodies and raw headers
// never appear in UI messages, and no timer schedules another request.
function openRouterLimit(headers: Headers | undefined): string {
  let seconds = 0;
  try {
    const value = headers?.get('retry-after')?.trim();
    if (value && value.length <= 32) {
      if (/^[0-9]{1,5}$/.test(value)) seconds = Number(value);
      else if (value.length === 29) {
        const date = new Date(value);
        if (date.toUTCString() === value) seconds = Math.ceil((date.getTime() - Date.now()) / 1000);
      }
    }
  } catch { /* An invalid header should not hide the HTTP status. */ }
  const hint = seconds >= 1 && seconds <= 86400
    ? 'Try again manually in ' + seconds + (seconds === 1 ? ' second.' : ' seconds.')
    : 'Try again manually later.';
  return 'OpenRouter is rate-limited (HTTP 429). ' + hint + ' No automatic retry or model switch was made.';
}

function fail(code: ProviderErrorCode, message: string, status?: number): ProviderCallFailure {
  return { ok: false, code, message, ...(status !== undefined ? { status } : {}) };
}

// Project each candidate schema onto the *authorized input names* and the
// minimum fields for relevant alternatives. Never send fabricated defaults,
// a value constraint that supplies the answer, or a pre-chosen function.
// Full contract validation and exact intent comparison still follow inference.
function planningTools(req:ProviderRequest) {
  const tools=marketToolDefinitions(req.candidates);
  const names=req.argumentNames;
  if(!req.candidates||!names)return tools;
  const core:Partial<Record<MarketToolName,readonly string[]>>={
    market_quote:['tickers'], market_symbols:['query'], market_parse:['rule'],
    market_strategy:['id'],
  };
  return tools.map(tool=>{
    const f=tool.function;
    const schema=f.parameters as {properties?:Record<string,unknown>;required?:string[]};
    const allowed=new Set([...names,...(schema.required??[]),...(core[f.name]??[])]);
    const entries=Object.entries(schema.properties??{}).filter(([k])=>allowed.has(k));
    const properties=Object.fromEntries(entries.map(([name,value])=>{
      // Use portable scalar descriptions for a model. Real validation includes
      // syntax, ranges, dates, cross-field constraints and full equality.
      const v=value as {type?:string;items?:{type?:string}};
      if(v.type==='array')return [name,{type:'array',items:{type:v.items?.type??'string'}}];
      return [name,v.type?{type:v.type}:value];
    }));
    const required=entries.filter(([k])=>names.includes(k)||schema.required?.includes(k)).map(([k])=>k);
    return {type:tool.type, function:{...f,parameters:{type:'object',properties,required,additionalProperties:false}}};
  });
}

export function buildProviderPayload(cfg: AIRuntimeConfig, req: ProviderRequest): { url: string; headers: Record<string, string>; body: string } {
  if (!cfg.ready || cfg.provider === 'none' || !cfg.model || !cfg.apiKey) throw new Error('AI provider is not ready');
  const spec = PROVIDER_SPECS[cfg.provider];
  const url = spec.url(cfg.model);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  let payload: unknown;
  if (cfg.provider === 'gemini') {
    headers['x-goog-api-key'] = cfg.apiKey;
    payload = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig: {
        maxOutputTokens: cfg.maxOutputTokens,
        temperature: 0.2,
        ...(req.json ? { responseMimeType: 'application/json' } : {}),
      },
    };
  } else {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
    if (cfg.provider === 'opencode-go') {
      headers['User-Agent'] = OPENCODE_GO_USER_AGENT;
      headers['x-opencode-session'] = req.sessionId || OPENCODE_GO_PROCESS_SESSION;
    }
    payload = {
      model: cfg.model,
      ...(cfg.provider === 'opencode-go' && cfg.model === 'muse-ember-1.1-free' ? { reasoning_effort: 'minimal' } : {}),
      // One explicit free variant only; never send a models fallback array.
      ...(cfg.provider === 'openrouter' && cfg.costPolicy === 'free-only' ? {
        ...(req.tool === CONTEXT_TOOL ? contextToolRequest : {}),
        ...(req.marketPlan ? { tools:planningTools(req), tool_choice:'auto' } : {}),
        ...(cfg.model === OPENROUTER_MUSE_FREE ? { reasoning: { effort: 'minimal', exclude: true } } : {}),
        provider: { allow_fallbacks: false, require_parameters: true, max_price: { prompt: 0, completion: 0, request: 0 } },
      } : {}),
      messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
      temperature: 0.2,
      ...(cfg.provider === 'openai' ? { max_completion_tokens: cfg.maxOutputTokens } : { max_tokens: cfg.maxOutputTokens }),
      ...(req.json ? { response_format: { type: 'json_object' } } : {}),
    };
  }
  return { url, headers, body: JSON.stringify(payload) };
}

function extractText(provider: AIProviderName, data: any): ProviderCallFailure | { text: string } {
  if (!data || typeof data !== 'object') return fail('invalid_response', 'Provider response was not an object.');
  if (provider === 'gemini') {
    if (data.promptFeedback?.blockReason) return fail('refusal', 'Provider declined the request.');
    const cand = data.candidates?.[0];
    if (!cand) return fail('empty_response', 'Provider returned no candidates.');
    if (cand.finishReason === 'SAFETY' || cand.finishReason === 'PROHIBITED_CONTENT' || cand.finishReason === 'RECITATION') {
      return fail('refusal', 'Provider declined the request.');
    }
    const text = (cand.content?.parts ?? []).map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('');
    return text.trim() ? { text } : fail('empty_response', 'Provider returned empty text.');
  }
  const choice = data.choices?.[0];
  if (!choice) return fail('empty_response', 'Provider returned no choices.');
  if (choice.message?.refusal || choice.finish_reason === 'content_filter') return fail('refusal', 'Provider declined the request.');
  const content = choice.message?.content;
  if (typeof content !== 'string') return fail('invalid_response', 'Provider message content was not text.');
  return content.trim() ? { text: content } : fail('empty_response', 'Provider returned empty text.');
}

/**
 * Perform exactly one request to the configured provider. Never retries, never tries another
 * provider or model. All failures are returned as values with key-free messages.
 */
export async function callProvider(cfg: AIRuntimeConfig, req: ProviderRequest, deps: ProviderDeps = {}): Promise<ProviderCallResult> {
  const consent = openRouterConsent.getStore();
  if (cfg.provider === 'openrouter' && consent && consent !== 'allowed') return fail('not_configured', 'External AI is locked.');
  if (!cfg.ready || cfg.provider === 'none' || !cfg.model) return fail('not_configured', 'External AI is not configured.');
  if (req.marketPlan && (req.tool || MARKET_TOOL_NAMES.length !== 12)) return fail('not_configured', 'The local market tools are not configured.');
  if ((req.tool || req.marketPlan) && ((req.tool && req.tool !== CONTEXT_TOOL) || cfg.provider !== 'openrouter' || cfg.costPolicy !== 'free-only' || req.json || consent !== 'allowed')) {
    return fail('not_configured', 'This tool needs an unlocked, free OpenRouter conversation.');
  }
  const fetchImpl: FetchLike | undefined = deps.fetch ?? (globalThis.fetch as FetchLike | undefined);
  if (!fetchImpl) return fail('network_error', 'No fetch implementation available.');

  let built;
  try { built = buildProviderPayload(cfg, req); } catch { return fail('not_configured', 'External AI is not configured.'); }
  if (Buffer.byteLength(built.body, 'utf8') > AI_LIMITS.maxRequestBodyBytes) return fail('request_too_large', 'AI request exceeds the size limit.');
  const host = new URL(built.url).host;
  if (host !== PROVIDER_SPECS[cfg.provider].host) return fail('not_configured', 'Endpoint is not allowlisted.');

  if (cfg.provider !== 'openrouter' && cfg.provider !== 'opencode-go' && !(deps.budget ?? defaultBudget).tryConsume(cfg.requestsPerHour)) {
    return fail('budget_exceeded', 'AI request budget exhausted for this hour. Please try again shortly.');
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ProviderCallFailure>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve(fail('timeout', `AI request timed out after ${cfg.timeoutMs} ms.`)); }, cfg.timeoutMs);
  });

  const work = (async (): Promise<ProviderCallResult> => {
    if (cfg.costPolicy === 'free-only') {
      let limit: string | undefined;
      let verified = false;
      if (cfg.provider === 'opencode-go') {
        // Static zero-priced allowlist verified against OpenCode Go's /models catalog.
        verified = isOpenCodeGoFreeModel(cfg.model);
      } else {
        const verify = cfg.provider === 'tokenrouter' ? verifyFreeModel
          : cfg.provider === 'openrouter' ? verifyOpenRouterFree : undefined;
        verified = Boolean(verify && await verify(fetchImpl, cfg.model!, controller.signal, req.tool === CONTEXT_TOOL || !!req.marketPlan,
          headers => { limit = openRouterLimit(headers); }));
      }
      if (!verified && limit) return fail('cost_not_approved', 'No AI prompt was sent. ' + limit, 429);
      if (!verified) return fail('cost_not_approved', 'No AI request was sent: the selected model could not be verified as zero-priced. Paid usage and paid fallbacks are disabled.');
    }
    if (controller.signal.aborted) return fail('timeout', 'AI pricing verification timed out. No completion was requested.');
    let res: any;
    try {
      res = await fetchImpl(built.url, { method: 'POST', headers: built.headers, body: built.body, signal: controller.signal, redirect: 'error' });
    } catch (e: any) {
      if (e?.name === 'AbortError') return fail('timeout', `AI request timed out after ${cfg.timeoutMs} ms.`);
      return fail('network_error', 'Could not reach the AI provider.');
    }
    if (!res || typeof res.status !== 'number' && res.ok === undefined) return fail('invalid_response', 'Malformed provider response.');
    if (!res.ok) {
      try { await res.body?.cancel?.(); } catch { /* best-effort release */ }
      if (cfg.provider === 'openrouter' && res.status === 429) return fail('http_error', openRouterLimit(res.headers), 429);
      return fail('http_error', res.status === 403 ? 'AI provider refused access (HTTP 403). Check the configured key\'s model permissions. No alternate or paid model was used.' : `AI provider returned HTTP ${res.status ?? 'error'}.`, res.status);
    }
    let raw: string;
    try {
      const len = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(len) && len > AI_LIMITS.maxResponseBytes) return fail('response_too_large', 'AI response exceeds the size limit.');
      if (res.body?.getReader) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > AI_LIMITS.maxResponseBytes) {
            await reader.cancel();
            controller.abort();
            return fail('response_too_large', 'AI response exceeds the size limit.');
          }
          chunks.push(chunk.value);
        }
        raw = Buffer.concat(chunks).toString('utf8');
      } else {
        // Small fixture response objects can implement text()/json() without a stream.
        raw = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
      }
    } catch {
      return fail('invalid_response', 'Could not read provider response.');
    }
    if (Buffer.byteLength(raw, 'utf8') > AI_LIMITS.maxResponseBytes) return fail('response_too_large', 'AI response exceeds the size limit.');
    let data: any;
    try { data = JSON.parse(raw); } catch { return fail('invalid_response', 'Provider response was not JSON.'); }
    if (cfg.provider === 'openrouter' && cfg.costPolicy === 'free-only') {
      if (data?.error?.code === 429) return fail('http_error', openRouterLimit(res.headers), 429);
      const choice = data?.choices?.[0];
      if (choice?.finish_reason === 'length') return fail('invalid_response', 'The selected model stopped at its output limit. No partial result was used.');
      if (req.marketPlan) {
        const checked = marketToolReply.safeParse(data);
        if (!checked.success) return fail('invalid_response', 'Specify one market task with its required inputs, or use a direct tool name and JSON arguments. No tool ran.');
        const marketCall = checked.data.choices[0].message.tool_calls[0].function;
        if (!(req.candidates ?? MARKET_TOOL_NAMES).some(name => name === marketCall.name)) return fail('invalid_response', 'The selected tool is unavailable. No tool ran.');
        return {ok:true, text:'', marketCall, provider:cfg.provider, model:cfg.model!};
      }
      if (req.tool === CONTEXT_TOOL) {
        if (!isContextCall(data)) return fail('invalid_response', 'The model did not return exactly one valid context call. No tool ran.');
        return {ok:true, text:'', tool:CONTEXT_TOOL, provider:cfg.provider, model:cfg.model!};
      }
      if (choice?.finish_reason === 'tool_calls' || choice?.message?.tool_calls?.length || choice?.message?.function_call) {
        return fail('invalid_response', 'An unexpected tool request was rejected. No action was taken.');
      }
    }
    const extracted = extractText(cfg.provider, data);
    if ('ok' in extracted) return extracted;
    return { ok: true, text: extracted.text, provider: cfg.provider, model: cfg.model! };
  })();

  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
