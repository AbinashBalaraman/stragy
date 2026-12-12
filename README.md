# Stragy research upgrade

React 19, TypeScript, Vite, Tailwind, Express and Zod trading-research workspace. The reviewed starting revision was `163a80c6d603eec2bed28a7e9220b6a867e8dac7`.

## Current status

Start in chat with the Nifty 50 RSI example. After the read-only screen, ask “backtest this on RELIANCE”. Check the instrument, entry and exit rules, cutoff, sizing and costs before choosing **Use these assumptions and run**. **Save tested strategy** stores the exact strategy locally without changing the builder. **View details** opens that run's JSON and trade CSV downloads. Re-simulating uses the displayed strategy and evaluation dates, not a different builder draft. A new data download may differ from the original; compare the checksums.

Local verification of this candidate with Node **26.5.0** and npm **11.17.0**:

- Vitest: **446 tests passed in 49 files**. Coverage for the configured backtest and shared strategy modules: **96.18% lines/statements, 80.68% branches, 97.53% functions**. This is not whole-application coverage.
- Standard typecheck, lint and production build passed. Typecheck enables strictNullChecks; full TypeScript strict mode is not claimed.
- Desktop and phone Chromium checks used a local production server, real API calls, background workers and generated demo bars. They exercised a zero-trade review, local strategy save/reload, a historical scanner run with fills, re-simulation and evidence downloads. No broker, hosted service or live prices are required for these tests.

Earlier design notes and verification reports are historical: [chat-first design](docs/upgrade/chat-first-ui.md), [redesign checks](docs/upgrade/verification/chat-first-release-report.json), [observed data](docs/upgrade/observed-data-chat.md) and [observed release report](docs/upgrade/verification/observed-release-report.json). Hosted data access, durability and a full accessibility review remain unverified.

## Research behavior

- Daily (1D), long-only, cash-funded market orders. Close signals fill at the next open.
- Conservative gaps, stop-first intrabar ambiguity and next-bar trailing-stop changes.
- One fee-inclusive reconciled cash ledger. Slippage is embedded in fills, not charged twice.
- Explicit warmups, bounded requested evaluation windows and nullable undefined metrics with reasons.
- Seeded return bootstrap, independent chronological holdout windows and actual sensitivity reruns. These are exploratory diagnostics, not forecasts.
- Results → Robustness & Monte Carlo shows the actual path count, reasons for unavailable diagnostics, and sensitivity axes in their reported units. [How to read these panels](docs/upgrade/reading-robustness.md).
- Completed runs have local JSON evidence and trade CSV downloads. Exports preserve the run ID, source, window, fees and accounting, and do not include raw provider bars. [Audit, scope and test guide](docs/upgrade/research-evidence-audit.md).
- Strict canonical strategy validation, documented legacy migration and explicit equality tolerance.
- Bounded jobs, cancellation, idempotency conflicts and immutable run identity. Incompatible runs are not ranked together.
- Local-first My Strategies: explicit save-as, rename, duplicate, immutable revisions, JSON export, trash/restore, retention limits and Web Locks conflict protection. Quota/denial failures are visible; corrupt bytes are preserved before replacement.
- Reviewed imports and one-step draft undo. Selecting retained results does not replace the builder draft.
- Copilot proposals are drafts. Applying and running are separate explicit actions. External AI is disabled by default.
- Historical scanner cutoffs are retained when launching a backtest. Modeled derivatives/order previews are labeled and never submit orders.

## Data and safety

The public-research deployment uses **observed Yahoo daily OHLCV**, not generated prices or live tick streaming. Nifty 50 membership comes from the official NSE CSV; current constituents introduce historical survivorship bias. Results expose source, cutoff, checksum, freshness, coverage, assumptions and warnings. Unavailable real data never falls back to generated bars. Catalog reference prices are not observed quotes and are hidden outside demo mode. The benchmark is the actual instrument's buy-and-hold series, not an unrelated index.

Local development defaults to a deterministic demo. Its Nifty example runs on an illustrative pool, not the official 50 constituents. Generated screens require explicit demo mode; a public provider outage never activates demo data. With no successful observations, matches are unknown. After a Yahoo HTTP 429, that provider instance honors Retry-After (or waits 60 seconds by default) before fetching other uncached instruments. This is not a shared cooldown across workers. Real mode requires `MARKET_PROVIDER=yahoo`; this public adapter is not a licensed exchange feed. Cash-fee rates are dated illustrative assumptions, not certified statutory/broker schedules. DP and other broker-specific charges are excluded. Calendars, corporate actions, settlement, tick/lot/margin rules and entitlement require independent review.

Optional local-file server storage is atomic and single-instance, not multi-instance storage or verified durability on ephemeral hosts. Public modes disable server strategy saves; browser-local My Strategies remains available. There are no broker logins or live orders. External AI in public-research mode requires per-request zero-price verification and has no paid fallback. The existing provider key may need permission to use the selected free model; a parser is never labelled AI.

## Install and verify

Use the pinned runtime in `.node-version` and the npm lockfile:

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

`npm run dev` starts local demo development. The build produces public `dist/client` and private server/worker modules under `dist/server`. `npm start` requires these artifacts and never rebuilds automatically.

For a local production demo, set NODE_ENV=production, DATA_MODE=demo, AI_PROVIDER=none, EXPOSURE_MODE=demo-public, STORAGE_MODE=ephemeral and HOST=127.0.0.1 before starting. Then run `npm run test:smoke` against that server (SMOKE_BASE_URL selects its local port).

Playwright starts its own local `npm start` process on port 3917. If Chromium is already installed, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable instead of installing the browser above.

## Render branch and hosting

Pushing `main` can trigger deployment for an existing Render service configured to follow it. The [Blueprint](render.yaml) targets `main` **if applied**. Verify the hosted revision independently. It uses Render's assigned port, public-research mode, Yahoo delayed data, ephemeral storage and no external AI. Local verification does not switch a running service, apply the Blueprint or verify a hosted deployment.

`/health/ready` checks the app, not the data providers. To check observed coverage separately, verify the official instrument list at `/api/symbols` and a completed daily series (for example, RELIANCE at `/api/symbols/9/bars`). Check the returned ticker, mode, source, date range and checksum. A provider error or empty coverage is not a successful market-data check.

Private production requires an explicit API token or an independently verified authentication boundary. Do not publish a private instance without that verification.

Run manifests use SOURCE_COMMIT or Render's RENDER_GIT_COMMIT when it is a valid commit SHA; otherwise they honestly report unknown-working-tree rather than labeling modified code as the old baseline.

The build uses the official Rollup WASM Node distribution and Terser, avoiding native Windows compiler temporary-file failures. The real TypeScript compiler emits private server/worker modules. No parser, financial results or assertions are stubbed in the standard suite.

## Owner action and scope

The credential-shaped fallback removed from the original baseline must still be **revoked/rotated by its owner**, including copies in repository history. No value is reproduced here.

See `UPGRADE_PLAN.md` and `docs/upgrade/TASKS.json`. Plan acceptance criteria that have not been independently verified remain open. Optional P31-P34 work (licensed extended feeds, advanced research, accounts and order execution) is deferred.

## License

MIT. Original project: Abinash Balaraman, [stragy](https://github.com/AbinashBalaraman/stragy).
