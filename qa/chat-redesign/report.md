# Chat redesign — verification report

Date: 3 Dec 2026. Surface: custom Stragy frontend on `127.0.0.1:4300`.
Branch: `hermes/chat-desk-log`.

## What shipped

**Transcript — "The Desk Log."** A vertical turn spine, market-time footers,
serif question blocks, sans answer prose, one research-trace line and quiet
provenance/actions. No empty answer frames, no clock in a header.

**Composer — the desk bar.** One bar with a labelled `Send`/`Stop` control, a
truthful status line (`Ready`, `Reading… · N steps · 12s`, `Stopped`, `Needs
attention`), a visible queue chip and a compact phone layout (155px instead of
205px at 390px).

**Session log.** Two-line titles, time meta, exact-twin ordinals, roving
tabindex (one row stop instead of 100), a real mobile drawer with search and
delete, and a live working dot on the busy thread.

**Honesty fixes.** Provider failures are shown with a one-click free-router
fallback; stale failures clear when an answer lands; a stopped turn keeps the
text that arrived; follow-up chips never invent "data sources"; the cache line
says `loading cache…` until it settles; the ribbon shows `Reconnecting…` when
the event stream drops.

## Defects found by the visual QA subagents and fixed

| # | Report | Fix | Evidence |
|---|---|---|---|
| 1 | Stop blanked the partial answer, then the full answer jumped in | Freeze the arrived prefix; only replace it when the server transcript has a real answer; no blank frame | `stop-test.mjs` output, `/data/tmp/opencode/stop/*.png` |
| 2 | Provider failure was silent | Failure banner names the model, offers the free router, retry and model picker | `/data/tmp/opencode/flow/01-provider-failure.png` |
| 3 | Regenerate appended a duplicate prompt | Renamed to **Ask again** with an explicit title; it is a new turn, not an in-place rewrite | `/data/tmp/opencode/final/desk-thread.png` |
| 4 | Tool-turn streaming collapsed ~450px at settle | SSE text is folded into the transcript row by overlap (`mergeLiveText`), not appended twice | unit tests in `chat-smoothness.test.ts`; scan session |
| 5 | Auto-scroll lost the bottom on tool turns | `ResizeObserver` on the transcript content follows any growth while the reader is near the bottom | `probe` metrics; scan screenshot |
| 6 | Clicking Send moved focus to Stop | Composer refocuses the textarea after send | `flow.mjs` logged `focus-after-send composer-input` |
| 7 | Enter while busy was silently ignored | Exactly one follow-up is queued, shown, cancellable and sent when the turn settles | `/data/tmp/opencode/flow/03-queued.png`, 04 |

## UI audit items addressed

Latest button no longer covers the composer; 1024px hides the session panel
behind a drawer and gives chat 808px (was 564px); mobile has full search/delete
via the drawer; titles are shorter and two-line; session search has a focus
ring and an aria-label; chat touch targets are 40–44px; prose tables scroll
instead of crushing columns; tab order is roving; empty search says "No thread
matches"; the ribbon says `loading cache…`; the scanner strategy is full-width,
the idle copy matches the defaults, `NIFTY 50` is humanised, progress says
"evaluating cached bars", network errors are plain English, and the phone Run
button is above the fields (visible at y=284).

## Verification

```
npx tsc --noEmit                         PASS
npx eslint <changed frontend files>      PASS
npx vitest run (full suite)              154 files passed, 1349 tests passed, 2 skipped
node qa/quality-gate.mjs --sessions 4    PASS (12/12)
npm run build:frontend                   PASS
```

Screenshots (2× DPR): `/data/tmp/opencode/final/{desk,laptop,phone}-{home,threads,thread,scanner}.png`,
Tamil and failure states in `/data/tmp/opencode/final2/` and `/data/tmp/opencode/flow/`.

## Additional checks

- **Copy:** copied answer text matched the rendered answer exactly (485/485 chars).
- **Reload:** 4 user / 3 assistant rows before and after a full reload; no duplicates.
- **Switch mid-turn:** the other thread stayed `Ready` with no Stop button, a
  `A turn is still running in …` strip with View/Stop appeared, and the running
  thread kept its own transcript when reopened. The session list no longer
  refetches over a just-created row, so the new thread stays visible while its
  first turn is running.

## Honest limits

- The default `opencode-go/hy4-flash-free` is unavailable in this environment
  (provider quota); the UI surfaces it and switches to the free router in one
  click rather than failing silently.
- "Ask again" is a new turn; the transcript keeps the failed question. A true
  in-place regenerate needs a server-side message revert, which the current
  OpenCode API does not expose as a chat rewrite.
- Scanner visual polish beyond the items above (sticky progress while running,
  exact mobile table layout) is left for the next pass.
