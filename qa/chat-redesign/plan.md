# Chat redesign — "The Desk Log"

Status: implementation plan for the chat surface only. Session index, composer
and transcript change; the ribbon, scanner and design tokens stay.

## Brief

Stragy is a research desk, not a messenger. The chat should feel like reading a
clean research log: the question is the brief, the answer is the note, and the
agent's work is visible as a trace, not as chat chrome. Success is smoothness:
no flicker, no layout jumps, one status at a time, every turn settles.

## Concept

A **vertical time spine** runs down the transcript. Each turn starts with a
market-time stamp in a narrow gutter, then a serif question block, then a sans
answer. The eye follows one line of time rather than a stack of bubbles. The
spine and stamps are information, not decoration: they make chronology and the
boundary between question and answer obvious.

```
| 12:36 ●  What is RSI in two sentences?          <- Instrument Serif, 21px
|         RSI is a momentum oscillator ...        <- Inter, 16px / 1.7
|         [sources] [copy] [regenerate]
|         6 steps · 2 sources        (trace opens in place)
|
| 12:38 ●  Run a scan for RSI below 30 ...
|         Coverage: 47 of 50 ...
```

Desktop: 56px gutter, 72ch answer measure, session index 248px collapsible.
Mobile: no gutter; the stamp and a 2px marker sit on the turn's first line;
answers use the full width; composer is two rows, not three.

## Composer — the desk bar

A full-width bar at the foot of the transcript, not a floating pill:

```
┌──────────────────────────────────────────────────────────────┐
│ Ask the desk…                                                │
│ 📎 📷 🎙  [model] [EN|தமிழ்]                    [Send  ↵]     │
└──────────────────────────────────────────────────────────────┘
● Ready · End-of-day data · 1,460 symbols
```

- One status line owns the turn state: `Reading · 2 steps · 6s`,
  `Ready · 4 steps`, `Stopped`, `Reconnecting`.
- While busy the primary button becomes `Stop` (danger outline) and Enter
  **queues** the typed follow-up; a quiet "Queued — sends when this turn ends"
  chip appears above the bar. Drafts are never lost.
- Agent and slash-command selects move off the bar (one agent exists; commands
  are advanced). Model and language stay.
- Mobile: two rows total; language and model collapse into a "Desk" sheet.

## Session index — logbook

- Grouped Today / Yesterday / Previous 7 days / Earlier (existing grouping).
- Row: title on one line, time + model on a second, quiet line. Duplicate
  titles get their time suffix (existing `duplicatedTitles`).
- The header carries a count and a new-research button.
- Mobile gets a "Threads" button that opens a full-height sheet with the same
  list and search; the horizontal strip remains for quick switching.

## Reliability fixes carried by the redesign

1. **Provisional title.** Once the first prompt is sent, the masthead shows the
   server title if present, otherwise a first-question summary. It never says
   "New research chat" over a visible question.
2. **Cross-session guard.** A turn's polling loop may only write the transcript
   it owns; switching threads mid-turn cannot paint the wrong conversation.
3. **Queued follow-up.** Enter while busy queues exactly one prompt (text +
   attachments); it sends when the turn settles. Stop clears the queue.
4. **One live state.** Tools running and first-token wait share one trace/status;
   no empty answer frame, no second set of dots.
5. **Relevant follow-ups.** "Show the data sources" only appears when the turn
   actually used a tool/source. Generic answers offer explain/next-step chips.
6. **Recoverable errors.** A failed prompt keeps the draft/bubble, names the
   problem in plain language and offers Retry; the raw API payload stays in the
   console, not in the transcript.
7. **Connection truth.** The ribbon shows `Reconnecting` when the SSE bridge
   drops and returns to `Connected` on resume.

## Motion

One authored moment: when a question lands, a 1px amber rule under it draws in
180ms. Answers stream with a caret; no per-token animation, no section reveals,
no hover lifts. `prefers-reduced-motion` removes the rule draw and caret.

## Quality gates to keep

G1 raw payloads, G2 empty blocks, G3 one turn one block, G4 no per-message
language chip, G5 timestamps (user inside the block, assistant at the foot),
G6 hidden actions, G7 market time, G8 console clean, G9 mobile overflow,
G11 grouping, G12 named tools. G10 is revised from "Gemini pill" to "usable
desk bar": textarea + labelled send + 40px target + focus ring.
