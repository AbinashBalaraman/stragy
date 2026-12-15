import type { AIRuntimeConfig, FetchLike, RequestBudget } from './provider';
import { OPENCODE_GO_USER_AGENT } from './provider';
import { openRouterConsent } from './consent';
import { OPENROUTER_MUSE_FREE, verifyOpenRouterFree } from './openRouterFree';
import { isOpenCodeGoFreeModel, OPENCODE_GO_DEFAULT_MODEL } from './opencodeGo';

export const AGENT_MODEL_LIMITS = {
  maxRequestBodyBytes: 8 * 1024 * 1024,
  maxResponseBytes: 1_024 * 1024,
  maxToolCallsPerStep: 8,
  maxToolArgumentChars: 32_000,
} as const;

export type AgentModelMessage =
  | { role: 'system' | 'user'; content: string | AgentContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: AgentToolCall[] }
  | { role: 'tool'; tool_call_id: string; name?: string; content: string };

export type AgentContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface AgentToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface AgentModelToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AgentModelRequest {
  messages: AgentModelMessage[];
  tools: readonly AgentModelToolDefinition[];
  sessionId?: string;
  /** Final-answer calls omit tools so the model has to answer from completed tool results. */
  toolsEnabled?: boolean;
}

export interface AgentModelSuccess {
  ok: true;
  text: string;
  toolCalls: { id: string; name: string; argumentsRaw: string }[];
  finishReason: string | null;
}
export interface AgentModelFailure {
  ok: false;
  code: string;
  message: string;
  status?: number;
}
export type AgentModelResult = AgentModelSuccess | AgentModelFailure;

export interface AgentModelDeps {
  fetch?: FetchLike;
  budget?: RequestBudget;
}

function fail(code: string, message: string, status?: number): AgentModelFailure {
  return { ok: false, code, message, ...(status !== undefined ? { status } : {}) };
}

function openRouterLimit(headers: Headers | undefined): string {
  let seconds = 0;
  try {
    const value = headers?.get?.('retry-after')?.trim();
    if (value && value.length <= 32) {
      if (/^[0-9]{1,5}$/.test(value)) seconds = Number(value);
      else if (value.length === 29) {
        const date = new Date(value);
        if (date.toUTCString() === value) seconds = Math.ceil((date.getTime() - Date.now()) / 1000);
      }
    }
  } catch { /* keep the plain status */ }
  const hint = seconds >= 1 && seconds <= 86400
    ? 'Try again manually in ' + seconds + (seconds === 1 ? ' second.' : ' seconds.')
    : 'Try again manually later.';
  return 'OpenRouter is rate-limited (HTTP 429). ' + hint + ' No automatic retry or model switch was made.';
}

export function buildAgentProviderPayload(
  cfg: AIRuntimeConfig,
  request: AgentModelRequest,
  model: string,
): { url: string; headers: Record<string, string>; body: string } {
  if (!cfg.ready || (cfg.provider !== 'openrouter' && cfg.provider !== 'opencode-go') || !cfg.apiKey) {
    throw new Error('AI provider is not ready');
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`,
  };
  if (cfg.provider === 'opencode-go') {
    headers['User-Agent'] = OPENCODE_GO_USER_AGENT;
    headers['x-opencode-session'] = request.sessionId || 'stragy-agent-session';
    const payload: Record<string, unknown> = {
      model,
      messages: request.messages,
      ...(request.toolsEnabled !== false ? { tools: request.tools, tool_choice: 'auto' } : {}),
      temperature: 0.2,
      max_tokens: cfg.maxOutputTokens,
      ...(model === OPENCODE_GO_DEFAULT_MODEL ? { reasoning_effort: 'minimal' } : {}),
    };
    return {
      url: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
      headers,
      body: JSON.stringify(payload),
    };
  }
  const payload: Record<string, unknown> = {
    model,
    messages: request.messages,
    ...(request.toolsEnabled !== false ? { tools: request.tools, tool_choice: 'auto' } : {}),
    temperature: 0.2,
    max_tokens: cfg.maxOutputTokens,
    provider: {
      allow_fallbacks: false,
      require_parameters: true,
      max_price: { prompt: 0, completion: 0, request: 0 },
    },
  };
  if (model === OPENROUTER_MUSE_FREE) payload.reasoning = { effort: 'minimal', exclude: true };
  return {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    headers,
    body: JSON.stringify(payload),
  };
}

function textContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && (part as { type?: string }).type === 'text' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    }).join('');
  }
  return '';
}

/**
 * One OpenRouter tool-calling completion. Free-only verification, request
 * budget, no retries, no fallbacks, no cross-model routing and no secrets in
 * errors. The caller owns the bounded agent loop.
 */
export async function callAgentModel(
  cfg: AIRuntimeConfig,
  request: AgentModelRequest,
  deps: AgentModelDeps = {},
): Promise<AgentModelResult> {
  const consent = openRouterConsent.getStore();
  if (cfg.provider === 'openrouter' && consent && consent !== 'allowed') return fail('not_configured', 'External AI is locked.');
  if (!cfg.ready || (cfg.provider !== 'openrouter' && cfg.provider !== 'opencode-go') || cfg.costPolicy !== 'free-only' || !cfg.model) {
    return fail('not_configured', 'The research agent needs an unlocked, free-only OpenRouter or OpenCode Go model.');
  }
  const toolsEnabled = request.toolsEnabled !== false;
  const allowedTools = new Map(toolsEnabled ? request.tools.map(tool => [tool.function.name, tool]) : []);
  if (toolsEnabled && (!allowedTools.size || allowedTools.size > 32)) return fail('not_configured', 'No agent tools are configured.');
  if (!Array.isArray(request.messages) || !request.messages.length) return fail('invalid_response', 'The agent request has no messages.');
  const fetchImpl: FetchLike | undefined = deps.fetch ?? (globalThis.fetch as FetchLike | undefined);
  if (!fetchImpl) return fail('network_error', 'No fetch implementation available.');

  let built: { url: string; headers: Record<string, string>; body: string };
  try { built = buildAgentProviderPayload(cfg, request, cfg.model); }
  catch { return fail('not_configured', 'External AI is not configured.'); }
  if (Buffer.byteLength(built.body, 'utf8') > AGENT_MODEL_LIMITS.maxRequestBodyBytes) {
    return fail('request_too_large', 'The request and attached image exceed the AI request size limit.');
  }
  const host = new URL(built.url).host;
  if (host !== (cfg.provider === 'opencode-go' ? 'opencode.ai' : 'openrouter.ai')) return fail('not_configured', 'Endpoint is not allowlisted.');

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<AgentModelFailure>(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(fail('timeout', `AI request timed out after ${cfg.timeoutMs} ms.`));
    }, cfg.timeoutMs);
  });

  const work = (async (): Promise<AgentModelResult> => {
    if (cfg.provider === 'opencode-go') {
      if (!isOpenCodeGoFreeModel(cfg.model)) {
        return fail('cost_not_approved', 'No AI request was sent: the selected OpenCode Go model is not on the zero-priced free allowlist. Paid usage and paid fallbacks are disabled.');
      }
    } else {
      let limit: string | undefined;
      const verified = await verifyOpenRouterFree(fetchImpl, cfg.model!, controller.signal, true,
        headers => { limit = openRouterLimit(headers); });
      if (!verified && limit) return fail('cost_not_approved', 'No AI prompt was sent. ' + limit, 429);
      if (!verified) {
        return fail('cost_not_approved', 'No AI request was sent: the selected model could not be verified as a zero-priced tool-capable model. Paid usage and paid fallbacks are disabled.');
      }
    }
    if (controller.signal.aborted) return fail('timeout', 'AI pricing verification timed out. No completion was requested.');
    let response: any;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await fetchImpl(built.url, {
          method: 'POST', headers: built.headers, body: built.body,
          signal: controller.signal, redirect: 'error',
        });
      } catch (error: any) {
        if (error?.name === 'AbortError') return fail('timeout', `AI request timed out after ${cfg.timeoutMs} ms.`);
        if (attempt === 0) { await new Promise(resolve => setTimeout(resolve, 1_200)); continue; }
        return fail('network_error', 'Could not reach the AI provider.');
      }
      if (response && [502, 503, 504].includes(response.status) && attempt === 0) {
        try { await response.body?.cancel?.(); } catch { /* best effort */ }
        await new Promise(resolve => setTimeout(resolve, 1_200));
        continue;
      }
      break;
    }
    if (!response || typeof response.status !== 'number' && response.ok === undefined) {
      return fail('invalid_response', 'Malformed provider response.');
    }
    if (!response.ok) {
      try { await response.body?.cancel?.(); } catch { /* release best-effort */ }
      if (response.status === 429) return fail('http_error', cfg.provider === 'opencode-go'
        ? 'OpenCode Go is rate-limited (HTTP 429). Try again manually later. No automatic retry or model switch was made.'
        : openRouterLimit(response.headers), 429);
      if (response.status === 403) return fail('http_error', 'AI provider refused access (HTTP 403). Check the configured key\'s model permissions. No alternate or paid model was used.', 403);
      if (response.status === 422) return fail('http_error', 'AI provider rejected the request as unprocessable (HTTP 422). The selected model or its upstream provider could not process this input — for a chart image, try another vision model in the model picker. Nothing was changed or run.', 422);
      return fail('http_error', `AI provider returned HTTP ${response.status ?? 'error'}.`, response.status);
    }
    let raw: string;
    try {
      const len = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(len) && len > AGENT_MODEL_LIMITS.maxResponseBytes) return fail('response_too_large', 'AI response exceeds the size limit.');
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > AGENT_MODEL_LIMITS.maxResponseBytes) {
            await reader.cancel();
            controller.abort();
            return fail('response_too_large', 'AI response exceeds the size limit.');
          }
          chunks.push(chunk.value);
        }
        raw = Buffer.concat(chunks).toString('utf8');
      } else {
        raw = typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
      }
    } catch {
      return fail('invalid_response', 'Could not read provider response.');
    }
    if (Buffer.byteLength(raw, 'utf8') > AGENT_MODEL_LIMITS.maxResponseBytes) return fail('response_too_large', 'AI response exceeds the size limit.');
    let data: any;
    try { data = JSON.parse(raw); } catch { return fail('invalid_response', 'Provider response was not JSON.'); }
    if (data?.error?.code === 429) return fail('http_error', cfg.provider === 'opencode-go'
      ? 'OpenCode Go is rate-limited (HTTP 429). Try again manually later. No automatic retry or model switch was made.'
      : openRouterLimit(response.headers), 429);
    const choice = data?.choices?.[0];
    if (!choice) return fail('empty_response', 'Provider returned no choices.');
    if (choice.finish_reason === 'length') return fail('invalid_response', 'The selected model stopped at its output limit. No partial result was used.');
    if (choice.message?.refusal || choice.finish_reason === 'content_filter') return fail('refusal', 'Provider declined the request.');
    const message = choice.message ?? {};
    const text = textContent(message.content).trim();
    const rawCalls = message.tool_calls;
    const toolCalls: AgentModelSuccess['toolCalls'] = [];
    if (!toolsEnabled && Array.isArray(rawCalls) && rawCalls.length) {
      return fail('invalid_response', 'The model attempted a tool call when a final answer was required.');
    }
    if (rawCalls !== undefined && rawCalls !== null) {
      if (!Array.isArray(rawCalls) || rawCalls.length > AGENT_MODEL_LIMITS.maxToolCallsPerStep) {
        return fail('invalid_response', 'The selected model returned an unsupported tool request. No action was taken.');
      }
      for (const [index, call] of rawCalls.entries()) {
        if (!call || typeof call !== 'object' || call.type !== 'function' || typeof call.id !== 'string' || !call.id || call.id.length > 128) {
          return fail('invalid_response', 'The selected model returned a malformed tool call. No action was taken.');
        }
        const fn = call.function;
        if (!fn || typeof fn.name !== 'string' || !allowedTools.has(fn.name) || typeof fn.arguments !== 'string' || fn.arguments.length > AGENT_MODEL_LIMITS.maxToolArgumentChars) {
          return fail('invalid_response', 'The selected model requested an unavailable tool or oversized arguments. No action was taken.');
        }
        let parsedArgs: unknown;
        try { parsedArgs = JSON.parse(fn.arguments || '{}'); } catch { parsedArgs = null; }
        if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
          // Keep the raw text: the runtime returns a validation message to the
          // model so it can repair a malformed argument object once.
          toolCalls.push({ id: `${call.id}-${index}`.slice(0, 128), name: fn.name, argumentsRaw: fn.arguments || '{}' });
          continue;
        }
        toolCalls.push({ id: call.id, name: fn.name, argumentsRaw: fn.arguments || '{}' });
      }
    }
    if (!text && !toolCalls.length) return fail('empty_response', 'Provider returned neither text nor a tool call.');
    if (choice.finish_reason === 'tool_calls' && !toolCalls.length) {
      return fail('invalid_response', 'The model reported tool calls but none were usable.');
    }
    return { ok: true, text, toolCalls, finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null };
  })();

  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
