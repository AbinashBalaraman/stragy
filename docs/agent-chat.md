# Stragy research agent

When the app has a verified free OpenRouter model configured (the production
configuration), **Conversation** uses a persistent, tool-using research agent
instead of the older browser-only keyword/one-shot conversation. The legacy
conversation remains available in local demo deployments where no external AI
is configured.

## What changed

- **Persistent threads.** Threads are stored server-side (Postgres when
  `DATABASE_URL` is set, a file for persistent local storage, memory
  otherwise) and scoped to an anonymous browser `clientId`. Reloading, restarting
  the process or deploying does not lose the conversation.
- **Real conversation context.** Every thread keeps user messages, assistant
  tool calls, tool results and assistant replies. The next turn receives the
  prior history plus the current workspace snapshot, not eight flattened lines.
- **Tool loop.** One user message can run several validated tool calls
  (edit → run → compare, or load a completed run → edit → rerun) before the final
  reply. There is no keyword regex that hijacks "setup" or "stocks" before the
  model sees the request.
- **Actions with verification.** Tools validate every argument and the engine
  computes any number. Actions are returned as typed `AgentAction`s and executed
  in the browser through the same callbacks and browser storage as the UI.
  Completed runs stay immutable: editing a run's strategy creates a new Builder
  draft, and running it creates a new run.
- **Vision input.** An attached PNG/JPEG chart is resized in the browser and sent
  directly as an `image_url` content part to a vision-capable approved free pin.
  The image is not stored in the thread; only the message marker and the
  assistant's reply are persisted. Non-vision pins are refused before any
  provider request. A server-side size and magic-byte check protects the route.

## Tools

| tool | effect |
|---|---|
| `read_workspace` | current strategy, instrument, screen, completed run summaries, saved strategy names |
| `search_symbols` | exact/partial instrument lookup by ticker, name or id |
| `edit_strategy` | instruction, replacement or top-level patch; validates before queuing a Builder draft action |
| `run_backtest` | runs the validated strategy/ticker through the bounded backtest runner, returns exact metrics and queues a result view |
| `run_scan` | runs a validated strategy over a supported universe and returns exact coverage/matches |
| `get_run` | reads a completed immutable run's strategy and metrics |
| `save_strategy` | queues saving a copy in browser My Strategies |
| `library_action` | load, duplicate, restore, rename or trash a saved copy by exact name |
| `load_template` | loads a built-in template into Builder |
| `open_view` | navigates to a view, Analytics tab or Builder section |
| `download_file` | starts a browser export download |
| `compare_recent` | opens the comparison matrix for compatible recent runs |
| `undo_last_change` | restores the previous Builder draft |
| `change_model` | switches to another approved free pin (no passphrase; paid models are impossible) |

Research only: there are no order, trade or broker tools. Real market data is
daily end-of-day; real intraday chart scanning is not wired and the agent is
instructed not to invent it.

## API

- `GET /api/v2/agent/threads?clientId=…`
- `POST /api/v2/agent/threads` `{clientId, title?}`
- `GET /api/v2/agent/threads/:id?clientId=…`
- `DELETE /api/v2/agent/threads/:id?clientId=…`
- `POST /api/v2/agent/chat` `{clientId, threadId?, message, image?, state}`

`state` carries a validated snapshot of the browser workspace (strategy,
instrument, last/recent runs, library names, catalog symbols). The server never
accepts a client-side claim about a backtest result as a tool output; numbers
come from the engine.
