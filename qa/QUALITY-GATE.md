# Stragy UI Quality Gate — rulebook

Every rule here exists because a real defect shipped. Each rule has an
automated check in `qa/quality-gate.mjs` (rule ids G1…G12). Run it before any
UI commit:

```bash
cd stragy-code
npm run gate:quality          # against http://127.0.0.1:4300
node qa/quality-gate.mjs --base http://127.0.0.1:4300 --sessions 4
```

Exit code 0 = gate passed. Any FAIL = do not ship.

---

## G1 — No raw payloads in the transcript
**Rule:** the rendered chat must never contain `[object Object]`, and must not
leak raw JSON tool arguments into a message body.
**Why:** a failed `scan_market` rendered `[object Object]` plus a JSON blob to
the operator (23 Nov incident).
**Check:** `chat-log` inner text must not match `[object Object]`; a leading
`{ "` JSON blob is reported as a warning.

## G2 — No empty assistant blocks
**Rule:** every rendered assistant turn shows either prose, an image, or a
tool row. Never a bare frame.
**Why:** "the empty message is there, flickering while the reply shows".
**Check:** each `.msg.assistant` has `assistant-text` with non-empty text, an
image, or a `tool-row`.

## G3 — One turn is one block
**Rule:** consecutive assistant messages from one tool loop merge into a single
rendered block. The transcript alternates user → assistant, never
assistant → assistant.
**Why:** one RSI question produced 6 separate reply cards, each with its own
clock and Copy/Regenerate.
**Check:** no `.msg.assistant` immediately follows another `.msg.assistant`.

## G4 — No per-message language chip
**Rule:** the reply-language indicator belongs in the composer, not repeated on
every message.
**Why:** "தமிழில் பதிலளிக்கவும்" appeared on 12 English replies.
**Check:** no `Reply in Tamil` text inside the chat log.

## G5 — Clock placement
**Rule:** the user's time sits **inside** the bubble, bottom-right. The
assistant's time sits at the **foot** of the reply. No clock in the message
header.
**Why:** "the timestamp should inside the message like a normal chatting
experience".
**Check:** `.ububble .ts` exists; `.answer-time` exists per answer;
`.amark .ts` count is 0.

## G6 — Hidden actions are not copied or read out
**Rule:** on hover-capable devices, Copy/Regenerate are hidden with
`visibility: hidden` (not just `opacity: 0`) until the message is hovered or
focused.
**Why:** invisible actions were pasted into copied transcripts.
**Check:** when `(hover: hover)` matches, computed `visibility` of
`.answer-actions` is `hidden`.

## G7 — Market-time stamps
**Rule:** every rendered timestamp is `HH:MM` or `DD Mon, HH:MM`, in
Asia/Kolkata, 24-hour.
**Why:** "the time stamp looks strange".
**Check:** regex over every `.answer-ts` and `.ububble .ts`.

## G8 — Zero console errors
**Rule:** no console errors and no uncaught page errors during the run.
**Check:** collected from the page.

## G9 — No horizontal overflow on mobile
**Rule:** at 390×844 the document must not scroll sideways.
**Check:** `scrollWidth <= innerWidth + 1`.

## G10 — Composer is a usable desk bar
**Rule:** the composer has a textarea, a visible send action with a text label,
a send target at least 40×30px, and deliberate rounding (radius ≥ 8px).
**Why:** the desk-bar redesign; a control that cannot be identified or tapped
is not a composer, and the old floating pill no longer applies.
**Check:** computed styles, element presence, and the send label.

## G11 — Sessions are grouped and distinguishable
**Rule:** the session list renders recency group headers, and no two rows have
identical title + meta text. Exact title+minute twins get an ordinal instead of
lengthening every title with a date suffix.
**Why:** six identical "Greeting" rows were indistinguishable.
**Check:** `session-group` count > 0; no duplicate normalised row text.

## G12 — Tool rows are named
**Rule:** no tool row renders without a name.
**Check:** no `.tool-name` whose text is empty or `tool`.

---

## Definition of done for a UI change
1. `npx tsc --noEmit` passes.
2. Relevant unit/component suites pass.
3. `npm run gate:quality` passes on the rebuilt bundle.
4. Desktop (1440×900) **and** mobile (390×844) screenshots reviewed.
5. Only then commit.

## Known-good evidence locations
- Gate output: `qa/quality-gate.log` (written by the script)
- Screenshots: `/data/tmp/opencode/ui-*.png`
