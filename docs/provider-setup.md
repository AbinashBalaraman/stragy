# Market data provider setup

Stragy can read observed daily bars from three providers. The provider is
selected by `MARKET_PROVIDER`; there is no silent cross-provider fallback.

| Provider | Value | Credentials | Notes |
|---|---|---|---|
| Yahoo public chart | `yahoo` | None | Default. Free, delayed, and shared datacenter IPs are frequently HTTP 429. |
| Angel One SmartAPI | `angel` | `ANGEL_*` or `SMARTAPI_*` | TOTP login, automatic daily session refresh. Best fit for a Render deployment. |
| Fyers API v2 | `fyers` | `FYERS_ACCESS_TOKEN` | Daily OAuth access token; expires and must be refreshed. |

## Render

Render dashboard environment variables override `render.yaml`. After changing a
provider:

1. Add the credentials in **Render → Service → Environment**.
2. Set `MARKET_PROVIDER` to `angel` or `fyers`.
3. Keep `DATA_MODE=real` and `EXPOSURE_MODE=public-research`.
4. Redeploy or restart the service.
5. Verify:

```bash
curl -s https://YOUR-SERVICE.onrender.com/api/v2/capabilities
curl -s https://YOUR-SERVICE.onrender.com/api/smartapi/status
curl -s https://YOUR-SERVICE.onrender.com/api/fyers/status
```

`/api/v2/capabilities` reports `marketProvider` and
`marketProviderConfigured`. A provider can be selected but not configured; that
is reported honestly and no generated prices are substituted.

The free Render plan uses an ephemeral filesystem. Daily bars are cached under
`.cache/daily/` for 18 hours, but the cache disappears when the instance
restarts. For a stable production cache, attach a persistent disk or use a paid
instance. Angel/Fyers have per-client rate limits; Stragy paces candle requests
and a cold 50-symbol snapshot can take roughly 75 seconds with Angel. The
blueprint allows `MAX_JOB_MS=300000`; verified daily bars are mirrored to Postgres (`stragy_daily_cache`) so later scans and deploys are fast.

## Angel One SmartAPI

Add all four values:

```text
MARKET_PROVIDER=angel
ANGEL_API_KEY=...
ANGEL_CLIENT_CODE=...
ANGEL_PASSWORD=...
ANGEL_TOTP_SECRET=...
```

The older aliases are also accepted:

```text
SMARTAPI_API_KEY=...
SMARTAPI_CLIENT_CODE=...
SMARTAPI_PASSWORD=...
SMARTAPI_TOTP_KEY=...
```

The ticker-to-token resolver downloads Angel's official instrument master once
per day and maps the full NSE cash universe, not only the 32 static tokens. The
first request after a cold start pays that download (about 7 seconds in testing).
`/api/smartapi/status` shows `configured: true` when all four values are present;
it never authenticates or prints the client code.

Angel One SmartAPI validates the `X-ClientPublicIP` header against the public
IP making the request. Stragy resolves the host's current egress IP at runtime
(and caches it for five minutes) instead of sending a fixed address. If the
host has a stable egress IP or echo services are unreachable, set
`ANGEL_PUBLIC_IP=<public-ip>` explicitly. On Render's shared free-tier egress,
set `ANGEL_PUBLIC_IP` to the registered SmartAPI client public IP (the same
residential IP used by the original app); otherwise other tenants sharing the
egress IP can make Angel rate-limit the whole scan. A mismatch or a genuine rate limit
used to surface as the broker's misleading HTTP 403 "Access denied because of
exceeding access rate"; Stragy now maps that to a clear provider error. On
Render free instances the outbound IP may change on restart, so the runtime
resolution is preferred over a hard-coded value.

Angel data is broker-sourced. Confirm that your Angel entitlement permits the
public display/redistribution you intend. Stragy labels the source
`ANGEL_SMARTAPI` and warns that adjustment is provider-observed, not
exchange-certified.

## OpenCode Go

OpenCode Go is an OpenAI-compatible provider at
`https://opencode.ai/inference/go/openai/v1` using `OPENCODE_API_KEY`.

```text
AI_PROVIDER=opencode-go
AI_MODEL=muse-ember-1.1-free
OPENCODE_API_KEY=...
```

The chat model picker lists each provider's approved zero-priced models in
groups and can switch between OpenRouter and OpenCode Go without re-entering
anything. Under `AI_COST_POLICY=free-only` only the verified zero-priced, tool-history
compatible model is accepted: `muse-ember-1.1-free` (supports tools and chart
images). Paid OpenCode Go models and `subq-savant-1.4-free` are refused before
any request (the latter is zero-priced but its upstream rejects tool-result
history with HTTP 400).

## Fyers API v2

```text
MARKET_PROVIDER=fyers
FYERS_ACCESS_TOKEN=...
FYERS_CLIENT_ID=...
FYERS_SECRET_KEY=...
FYERS_REDIRECT_URI=...
```

`FYERS_ACCESS_TOKEN` is the only value used to sign history requests. Fyers
issues short-lived tokens through a daily OAuth login; client ID and secret
alone cannot mint one. When the token expires, the provider fails with
`PROVIDER_AUTH_FAILED` and the UI says the token must be refreshed; it does not
invent prices or silently switch to Yahoo.

`/api/fyers/status` reports whether a token/client ID is present without
printing either. Fyers symbols are formed as `NSE:RELIANCE-EQ` (and
`NSE:^NSEI` for indices).

## Why Yahoo gets rate-limited

The Yahoo provider calls `query2.finance.yahoo.com` anonymously. Yahoo throttles
datacenter and shared egress IPs aggressively; Render's free tier uses shared
outbound IPs. The first request can return HTTP 429, after which the provider
cools down for 60 seconds and every pending symbol fails closed. A fresh job can
repeat the 429 even though the same request succeeds from a residential IP.

For production, prefer Angel or Fyers. If Yahoo must remain, use a persistent
cache, avoid free-tier spin-down, and do not treat Yahoo as a licensed feed.

## AI provider

TokenRouter rotates its free catalog. With `AI_COST_POLICY=free-only`, Stragy
verifies the selected model against the public pricing feed before every
completion. If `AI_MODEL` names a model that is no longer zero-priced, the
configuration selects the current pinned free model instead of failing every
request. The current free models are:

- `deepseek/deepseek-v4.1-flash-1017-free`
- `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`

Set `AI_MODEL` explicitly if you want a different zero-priced model. Paid models
require `AI_COST_POLICY=operator-approved`; public-research mode rejects that
combination. The AI is optional: the local keyword parser and all market tools
work with `AI_PROVIDER=none`.

## Choosing the provider and model in the app

The **Settings** tab (left navigation, under Saved strategies) changes the AI
provider and model without a redeploy. It reads `/api/v2/ai/settings` and writes
through the same route.

OpenRouter chat has no app-side hourly request budget (`AI_MAX_REQUESTS_PER_HOUR` is ignored for OpenRouter); only OpenRouter's own upstream limits apply. Other providers keep the bounded local budget.

In the chat itself there is no consent prompt and no passphrase. External AI is
on for the workspace as soon as the operator has chosen a provider, and the
screen rules, ticker, cutoff and the recent turns of the current chat are sent
with the request so follow-ups and tool calls work. A model can be switched from
the chat's Request options dropdown, but only among the approved free pins.

Two rules keep the operator side safe:

- **Settings writes need the operator passphrase.** Set `STRAGY_AI_ACCESS_TOKEN` on the
  server and paste the same value into the Settings screen. Without it the route
  refuses every write, including from the screen itself, and the read-only view
  still works.
- **Keys entered on the screen stay in memory.** They are never written to disk,
  because a key on disk ends up in a backup, a support bundle and a crash dump.
  The screen reports whether a key came from the environment or from the screen,
  never the value. Set the key as an environment variable when it must survive a
  restart.

What is persisted depends on storage:

| Where | Provider and model | Keys |
|---|---|---|
| `DATABASE_URL` set (Neon or any Postgres) | `stragy_ai_settings` table — survives deploys and restarts | memory |
| `STORAGE_MODE=local-file` | `ai-settings.json` beside `STORAGE_PATH` | memory |
| neither (Render default) | memory — resets on restart and on the next deploy | memory |

The table is created on first start:

```sql
CREATE TABLE IF NOT EXISTS stragy_ai_settings (
  id text PRIMARY KEY, provider text NOT NULL, model text, updated_at timestamptz NOT NULL DEFAULT now()
);
```

One row is kept (`id = 'active'`). If `DATABASE_URL` is set but unreachable
the app logs a warning, starts anyway, and reports memory persistence on the
Settings screen rather than pretending the choice is durable. Point a scratch
database at `TEST_DATABASE_URL` to run the Postgres tests; without it they are
skipped.

With `AI_COST_POLICY=free-only` and provider `openrouter`, only the pinned free
models are accepted (`OPENROUTER_FREE_PINS` in `src/server/ai/openRouterFree.ts`):

- `google/gemma-4-31b-it:free` — vision, default pin
- `google/gemma-4-26b-a4b-it:free` — vision
- `nvidia/nemotron-3.5-super-vl:free` — vision, 1M context
- `liquid/lfm-3-1.7b:free` — no images
- `meta/muse-ember-1.1:free` — vision, pinned revision

`GET /api/v2/capabilities` reports the effective provider, model and the approved
list, so a deploy can be checked without opening the screen.

