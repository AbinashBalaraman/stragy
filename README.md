# Stragy research workspace

A strategy builder, stock scanner and research conversation for daily equity backtests. This local candidate starts from `90928dd`, keeps the builder as the home screen and selectively reuses reviewed-run, provenance and export safeguards. It is not a deployment or a live trading system.

## Try the workflow

To start directly from the builder, open **Conversation** and ask **Backtest my strategy** or **Backtest my strategy on TCS**. Ask **What are we testing?** to recap the current review or completed result. **Same for RELIANCE** prepares another review, not an automatic run. Switching the test stock does not rewrite the builder.

1. Run the local demo below. From **Strategy builder**, open **Conversation** and choose **Find Nifty 50 RSI reversals**. The rule diagram is illustrative. The demo uses a generated stock universe, not verified Nifty 50 membership.
2. Type **backtest this on RELIANCE**. Inspect the entry rules, cutoff, costs and exit assumptions. A review does not change the builder or start a backtest.
3. Reload, open **Conversation** again, and ask **What are we testing?**, then **same for TCS**. Only the screen and stock context return. The app prepares a fresh review, never an automatic run.
4. Choose **Use these assumptions and run** when ready. Ask **Why no trades?** about a zero-trade result, or open **View details** to compare trades, fills and costs. Download the run JSON or trades CSV. Saving the tested strategy is separate from applying it to your workspace.

Historical scanner runs and **Re-Simulate** retain the instrument and cutoff. Compare the dataset checksum before comparing performance; a provider can revise history. Unavailable data is not a zero-match result.

## Research agent (when external AI is enabled)

When a verified free OpenRouter model is configured, **Conversation** is a persistent, tool-using research agent. Threads are stored server-side (Postgres on the hosted deployment), carry the full conversation and tool history across turns, and can edit the Builder draft, load and edit the strategy from a completed run as a new draft, run scans and backtests, manage saved strategies, navigate the app and accept chart images directly through a vision-capable free model. Every number comes from the same validated tools and engine as the UI; completed runs stay immutable and there are no order tools. See [docs/agent-chat.md](docs/agent-chat.md). Without external AI the local browser conversation below remains in place.

## What the conversation remembers

- This browser stores up to 40 text messages for each of the active and immediately preceding chats, plus validated screen rules, source mode, cutoff and selected stock when available. **Inspect context** shows what is active. **Forget context** removes the active screen and pending review but keeps the transcript. **Delete this chat** removes the active conversation. Saved strategies are separate.
- **New chat** starts without the old context and keeps one previous conversation for **Restore previous** or **Delete previous chat**. Switching chats or reloading does not restore provider sharing, a backtest approval, a pending job, old quotes or a results card. Memory from another data mode stays inactive.
- Built-in rule parsing and local summaries do not require a model. External AI is off by default. If enabled by an operator, it can receive the current request and strategy. **Request options** controls two separate, off-by-default additions: the active screen and up to four subsequent exchanges (1,000 characters per message). Restored turns, local approvals and run records are not included in that window. Do not put secrets in prompts.

## Verification scope

The reproducible checks below use local production processes and generated bars. Provider tests use injected responses, not live accounts. Hosted deployment, exchange data availability, external model access and physical-device behavior remain unverified. Older [observed-data notes](docs/upgrade/observed-data-chat.md) and [release reports](docs/upgrade/verification/observed-release-report.json) document their original revisions only.

## Research behavior

- Daily (1D), long-only, cash-funded market orders. Close signals fill at the next open.
- Conservative gaps, stop-first intrabar ambiguity and next-bar trailing-stop changes.
- One fee-inclusive reconciled cash ledger. Slippage is embedded in fills, not charged twice.
- Explicit warmups, bounded requested evaluation windows and nullable undefined metrics with reasons.
- Seeded return bootstrap, independent chronological holdout windows and actual sensitivity reruns. These are exploratory diagnostics, not forecasts.
- Strict canonical strategy validation, documented legacy migration and explicit equality tolerance.
- Bounded jobs, cancellation, idempotency conflicts and immutable run identity. Incompatible runs are not ranked together.
- Local-first My Strategies: explicit save-as, rename, duplicate, immutable revisions, JSON export, trash/restore, retention limits and Web Locks conflict protection. Quota/denial failures are visible; corrupt bytes are preserved before replacement.
- Reviewed imports and one-step draft undo. Selecting retained results does not replace the builder draft.
- Copilot proposals are drafts. Applying and running are separate explicit actions. External AI is disabled by default.
- Historical scanner cutoffs are retained when launching a backtest. Modeled derivatives/order previews are labeled and never submit orders.

## Data and safety

The public-research configuration requests **observed daily OHLCV from the configured provider** (Yahoo by default, or Angel One SmartAPI / Fyers), not generated prices or live tick streaming. Nifty 50 membership comes from the official NSE CSV; current constituents introduce historical survivorship bias. Results expose source, cutoff, checksum, freshness, coverage, assumptions and warnings. Unavailable real data never falls back to generated bars. Catalog reference prices are not observed quotes and are hidden outside demo mode. The benchmark is the actual instrument's buy-and-hold series, not an unrelated index.

An instrument list is not evidence of price coverage. If the list is unavailable, use **Retry instruments** without losing edits or chat; this retries only the list, not a backtest. If prices are rate-limited, wait until the indicated local time (when supplied), then retry manually. Workers sharing a writable cache directory share the provider cooldown; separate hosts and ephemeral restarts do not. The cooldown reduces redundant requests but cannot restore provider availability.

Local development defaults to an explicitly labelled deterministic demo. Real mode requires `MARKET_PROVIDER=yahoo` (default), `angel`, or `fyers`; these adapters are not licensed exchange feeds. Provider credentials, Render steps and rate-limit behavior are documented in [docs/provider-setup.md](docs/provider-setup.md). Cash-fee rates are dated illustrative assumptions, not certified statutory/broker schedules. DP and other broker-specific charges are excluded. Calendars, corporate actions, settlement, tick/lot/margin rules and entitlement require independent review.

Optional local-file server storage is atomic and single-instance, not multi-instance storage or verified durability on ephemeral hosts. Public modes disable server strategy saves; browser-local My Strategies remains available. There are no broker logins or live orders. External AI in public-research mode requires per-request zero-price verification and has no paid fallback. A configured provider must authorize the selected free model. A parser is never labelled AI.

## Install and verify

Use Node **26.5.0** (see `.node-version`), npm **11.17.0** and the lockfile:

```text
npm ci --include=dev
npm run typecheck
npm run lint
npm run test:coverage
npm run build
node scripts/check-demo-research.mjs
npx playwright install chromium --only-shell
npm run test:e2e
```

If Chromium is already installed, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable instead of downloading a shell. The browser tests launch `npm start` on loopback port 3917 and exercise the production client, API and worker using desktop and phone-sized Chromium sessions. The worker check starts and closes its own loopback server.

`npm run dev` starts local demo development. The build produces public `dist/client` and private server/worker modules under `dist/server`. `npm start` requires these artifacts and never rebuilds automatically.

For a local production demo, set NODE_ENV=production, DATA_MODE=demo, AI_PROVIDER=none, EXPOSURE_MODE=demo-public, STORAGE_MODE=ephemeral and HOST=127.0.0.1 before starting. Then run `npm run test:smoke` against that server (SMOKE_BASE_URL selects its local port).

Private production requires an explicit API token or an independently verified authentication boundary. Do not publish a private instance without that verification. The Render blueprint describes public-research mode with AI disabled. A local checkout or branch does not change an existing hosted service. Deployment and provider connectivity must be checked independently.

Run manifests use SOURCE_COMMIT or Render's RENDER_GIT_COMMIT when it is a valid commit SHA; otherwise they honestly report unknown-working-tree rather than labeling modified code as the old baseline.

The build uses the official Rollup WASM Node distribution and Terser, avoiding native Windows compiler temporary-file failures. The real TypeScript compiler emits private server/worker modules. No parser, financial results or assertions are stubbed in the standard suite.

## Owner action and scope

The credential-shaped fallback removed from the original baseline must still be **revoked/rotated by its owner**, including copies in repository history. No value is reproduced here.

See `UPGRADE_PLAN.md` and `docs/upgrade/TASKS.json`. Plan acceptance criteria that have not been independently verified remain open. Optional P31-P34 work (licensed extended feeds, advanced research, accounts and order execution) is deferred.

## License

MIT. Original project: Abinash Balaraman, [stragy](https://github.com/AbinashBalaraman/stragy).
