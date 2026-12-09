# Stragy project review: from question to a durable research result

**Reviewed baseline:** `0242e3c1699b87744cf34ac9f8d0be0c73fb425b` on `main`. This is a review of the working checkout, not a certification of the hosted service.

## What the project is trying to finish

Stragy is an approachable research workbench for someone who wants to test rules on Indian equities without programming. The default journey is a conversation, a screen or stock follow-up, an explicit review of the assumptions, a bounded backtest, and a result the researcher can inspect. Experienced users can enter the same engine via the visual builder. The current instrument schema covers NSE/BSE, daily long-only cash-funded research. A repository tagline mentioning global assets is not evidence of support for them.

History matters: `43d7c14` introduced the research core and strategy workspace; `89be9be` introduced observed data and temporal screening; `91b003b` addressed provider pacing/cache; `0242e3c` made chat the front door. The old backlog's global “NOT_STARTED” label is **not** the state of this revision. Replacing the engine or defaulting to an external LLM would discard useful machinery. The chosen work completes a traceable stretch of the original [P19/P22 backlog](03-implementation-backlog.md): keeping and understanding the result.

## Architecture and evidence

| Boundary | Ownership and constraints |
| --- | --- |
| User intent → reviewed request | React `App`, `AiCopilotDock`, review card and builder own the active draft, separate from the last run. Research chat uses structured contracts; an optional external provider is not required for local demo. Strategy library persists drafts locally, not completed analysis files. |
| Request → data snapshot | Browser API validates result identity, polls a research job and can cancel it. Express validates the canonical strategy, dates/eligibility and limits. Provider and demo paths are distinct. Request windows retain older data for indicator warmup but only evaluate the requested interval. An unavailable real observation must never become a synthetic success. |
| Snapshot → ledger | Bounded worker operates on validated bars. Completed-close signals act at next open; modeled fees debit cash, slippage is embedded in fills. Net marked equity, closed trades, fee breakdown and reconciliation have different meanings. |
| Ledger → analysis | Metrics, chronological holdout, seeded resampling and actual sensitivity reruns feed a checked result contract. Data source and checksum, engine/policy and run ID describe the result. A checksum identifies an input snapshot; it does not establish provider entitlement or historical accuracy. |
| Analysis → retained evidence | The UI's result and comparisons use run identity, not the mutable editor draft. Public deployment uses ephemeral storage. **Previously:** the user could export a draft, but not keep the result manifest, trade evidence and diagnostic assumptions as a local file from Results. |

## Why this work took priority

1. **High: contradictory numbers across the actual user journey.** A synthetic entry at INR 100 and exit at INR 101 for ten units produces INR 10 gross. With INR 8 per fill, the journal's “Net PnL” showed INR -6 alongside the **positive gross 1%**. The engine was charging correctly; the decision-facing screen mixed two different quantities. Old filters also counted breakeven as a loss. One shared calculation now gives INR -6 and **-0.60% of entry notional** in the journal and CSV. Flats agree with aggregate win/loss counts.
2. **High: a marked position was present, but the diagnostic treated it as no exposure.** A buy with no closing sale still changes equity. The previous test of `trades.length` made its bootstrap unavailable. Use the fill ledger, retain the true no-position outcome, and reject numerically unrepresentable paths rather than serializing nonfinite values. Quantiles for a given step share one numeric sort, preserving the original RNG draw order and nearest-rank policy.
3. **High: results could not outlive the current view as an inspectable artifact.** A strategy-only JSON file cannot explain the observed net result, the source/cutoff or the open position. Results now offers local **run JSON** and **trades CSV**. A dedicated pure projection validates the completed result and checks equity, cash plus marked units, fees and closed-trade net values before export. JSON includes identifiers, strategy, dates, units, warnings, accounting, diagnostics and a fill ledger. The CSV has an explicit run metadata row even when no trades closed. Each subsequent trade row distinguishes gross/fees/net. No raw provider bar history or arbitrary runtime metadata is copied. No server save, clipboard, account or upload is necessary.
4. **High: the diagnostic panels themselves overstated the evidence.** Replaced hardcoded “500”, wrong parameter units and apparently measured zeroes on unavailable panels. The active diagnostic names its units, horizon and limitations; seed and count come from the result. A historical holdout does not imply a calibrated overfitting score. See [panel guide](reading-robustness.md).

## External reference checks

[QuantConnect's report](https://www.quantconnect.com/docs/v2/cloud-platform/backtesting/report) keeps the algorithm parameters with performance analysis. That is a useful design comparison; Stragy should preserve context, not claim feature parity or copy a PDF. [Backtrader's TradeAnalyzer](https://www.backtrader.com/docu/analyzers-reference/#tradeanalyzer) distinguishes open from closed trades; that distinction guided the ledger/summary split. [RFC 4180](https://datatracker.ietf.org/doc/html/rfc4180) informs quoting embedded commas/quotes and row delimiters. [SciPy](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.bootstrap.html) documents with-replacement resampling, not a guarantee about serially dependent returns. The app has no dependency on these external services.

## Reproduce and understand the checks

Use Node 26.5.0 with the committed lockfile. Run `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, then `node scripts/check-demo-research.mjs`. The last command starts its own loopback production server on a temporary port. It verifies that an invalid date interval is rejected without a job, then submits a generated-data job through the real API and worker: 10 evaluated bars, one buy, no sale, 100 bootstrap paths and a holdout. No internet feed, external model, broker or persistent storage is needed.

Additional tests enter through the actual Results dashboard and assert navigation, download types and filenames, cleanup/failure, unit consistency, zero versus unavailable, and active-run switching. Engine tests exercise deterministic quantiles, open equity and overflow. The headless UI tests use a simulated DOM; they do not prove a pixel layout or that an OS download completed.

## Remaining priorities

- **Provider correctness before expanding markets:** instrument trading calendars, splits/adjustments, point-in-time constituents, current/historical fee schedules and data licences require independent evidence; none is asserted here. Current universe survivorship still matters.
- **Replay is a separate deliverable:** the export deliberately retains results and snapshot identity, not a licensed raw dataset or its pre-window indicator history. It cannot independently reproduce a provider history after revision. Do not describe it as a replay file or signed verification.
- **Browser and hosted acceptance:** a full real-browser desktop/mobile run and visual accessibility audit remain outstanding. The production service and dashboard integration tests were verified separately; this environment's browser could not reach the loopback service. No deployment or external provider/LLM check was performed.
- **Operational constraints:** ephemeral hosting is not a durable multiuser portfolio store. Historical credential rotation remains an owner action recorded in the original README. No keys were required, and this work did not touch broker integrations or live orders.
