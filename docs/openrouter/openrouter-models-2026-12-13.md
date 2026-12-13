# OpenRouter models — full list and what Stragy accepts

Snapshot of OpenRouter’s public catalog, fetched Sat 13 Dec 2026. 466 models total, 11 with a `:free` suffix, 5 of those accepted by Stragy’s free gate.

Two files:

- `stragy-openrouter-models.csv` — every model, with prices, context, modalities and the gate verdict.

- this file — what matters for Stragy: what is approved, what is not, and why.


## How Stragy decides

`AI_COST_POLICY=free-only` means a model must be **pinned in code** and its live catalog record must prove, on every call:

1. prompt price exactly `0` and completion price exactly `0`
2. no other pricing keys (no request, image or tiered fees), no `expiration_date`
3. the `/api/v1/chat/completions` endpoint
4. `tools`, `tool_choice`, `response_format`, `temperature`, `max_tokens` all supported

A model that quietly changes price, expires, or gains a fee is blocked at the next call with `cost_not_approved`. That is deliberate.


## Approved free pins (5)

| id | context | vision | notes |
|---|---|---|---|
| `meta/muse-ember-1.1:free` | 1,048,576 | yes | pinned revision, minimal-reasoning control |
| `nvidia/nemotron-3.5-super-vl:free` | 1,000,000 | yes | largest context of the free set |
| `liquid/lfm-3-1.7b:free` | 262,144 | no | small and fast, no images |
| `google/gemma-4-26b-a4b-it:free` | 262,144 | yes | same family, MoE |
| `google/gemma-4-31b-it:free` | 262,144 | yes | default pin; unchanged |

Set one of these as `AI_MODEL` with `AI_PROVIDER=openrouter` and `OPENROUTER_API_KEY` present.


## Free models Stragy refuses (6)

| id | why |
|---|---|
| `~recursive/flint-latest:free` | missing tools/tool_choice |
| `recursive/flint-v1.1:free` | missing tools/tool_choice |
| `scaledown/toolcall:free` | missing response_format, missing temperature, missing max_tokens |
| `nvidia/nemotron-3.5-lightning:free` | missing response_format |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | missing response_format |
| `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | missing response_format |

They are free on OpenRouter but cannot be pinned safely today: the copilot needs tool calls and a JSON response format, and a model that cannot accept `response_format` would break structured replies rather than fail cleanly.


## Paid models that would qualify if the policy changed (top 15 by price)

These support tools, tools_choice, response_format and image input. Listed only so the decision is informed — **none are enabled**. Prices are USD per token.

| id | prompt | completion | context | vision |
|---|---|---|---|---|
| `openrouter/auto` | -1 | -1 | 2,000,000 | yes |
| `openrouter/auto-code` | -1 | -1 | 2,000,000 | yes |
| `typesafe/jev-router` | -1 | -1 | 1,000,000 | yes |
| `openrouter/auto-beta` | -1 | -1 | 2,000,000 | yes |
| `openrouter/free` | 0 | 0 | 200,000 | yes |
| `z-ai/glm-5.3-flash:batch` | 0.000000023 | 0.000000068 | 1,048,576 | yes |
| `qwen/qwen4-35b-a3b` | 0.000000024 | 0.000000144 | 1,048,576 | yes |
| `thinkingmachines/inkling-2-mini:tee` | 0.0000000241 | 0.0000000965 | 262,144 | yes |
| `~deepseek/deepseek-flash-latest` | 0.000000026 | 0.00000026 | 1,048,576 | yes |
| `qwen/qwen4-35b-a3b:tee` | 0.000000029 | 0.000000175 | 1,048,576 | yes |
| `qwen/qwen3.7-flash` | 0.00000003 | 0.00000013 | 1,000,000 | yes |
| `google/gemma-4-26b-a4b-it:tee` | 0.000000032 | 0.000000117 | 262,144 | yes |
| `deepseek/deepseek-v4.1-flash-1017:batch` | 0.000000035 | 0.000000149 | 1,048,576 | yes |
| `~z-ai/glm-flash-latest` | 0.0000000356 | 0.0000000815 | 1,048,576 | yes |
| `qwen/qwen3.8-27b` | 0.00000004 | 0.00000135 | 1,024,000 | yes |

To allow one: add it to `OPENROUTER_FREE_PINS` in `src/server/ai/openRouterFree.ts` with a label, and set `AI_COST_POLICY` to an operator-approved mode. Free-only will keep refusing it until then, and that is the point.


## Changing the model on Render

```
AI_PROVIDER=openrouter
AI_COST_POLICY=free-only
AI_MODEL=nvidia/nemotron-3.5-super-vl:free
OPENROUTER_API_KEY=<already set>
```

`/api/v2/capabilities` reports `ai.openRouterFreeModels` so you can confirm the live list from the deployed app.

