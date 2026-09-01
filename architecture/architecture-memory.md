# Architecture Memory

Persistent record of load-bearing facts and constraints discovered while
implementing Development OS. Read this before designing a new layer — it
saves re-discovering the same constraints the hard way.

## Environment

- **As of 2026-07-15, n8n runs natively via npm** (`D:\NodeJS\npm-global`,
  data at `D:\n8n-native\data`), NOT in Docker. Docker Desktop crashed
  under RAM pressure and was removed from the active plan per Chief
  Architect directive (Cursor removed at the same time). ngrok also runs
  as a native binary (`D:\NodeJS\ngrok\ngrok.exe`), same static domain as
  before. The host agent no longer needs `host.docker.internal` — all
  internal calls use `127.0.0.1` now that everything is on one host.
  (Historical note, no longer accurate: n8n used to run in Docker,
  `D:\Docker\n8n\docker-compose.yml`, image `n8nio/n8n:latest`, Alpine
  Linux base, with no PowerShell/`claude`/Cline access inside the
  container — this is why the host agent bridge pattern exists at all,
  and it's still needed even natively since n8n itself shouldn't be
  trusted to spawn arbitrary host processes directly.)
- **Host**: Windows, 7.75 GB RAM total. Prone to dropping below ~0.5 GB
  free under load, which causes visible instability (DB ping failures,
  slow restarts of 10-30+ seconds before the HTTP server responds,
  `npm install` hanging entirely under severe swap thrashing — reproduced
  and diagnosed 2026-07-15, see `execution/n8n-native-install-handoff.md`).
  This is a known, recurring pattern — not a new bug each time it happens.
- **ngrok** provides the public webhook URL (static domain
  `lint-recovery-daringly.ngrok-free.dev`), forwards to `localhost:5678`.
  Verified stable/healthy throughout.
- **Telegram auth**: single authorized user, checked by numeric Telegram
  `user_id` (`msg.from.id`), never username. Unauthorized messages are
  silently dropped (no mission created at all).
- **n8n's Telegram webhook is secured with a secret token** — Telegram
  calls back with a header n8n validates; POSTing directly to the
  webhook path without it returns `403 Provided secret is not valid`.
  This means the webhook cannot be smoke-tested by spoofing a raw HTTP
  POST from the host — real end-to-end testing requires an actual
  Telegram message. Confirmed working as intended, not a bug.

## n8n version-specific behavior (this instance, v2.30.4 native)

- This build has a **publish/draft/active-version system** distinct from
  the simple "active" boolean of older n8n. Every workflow has `versionId`
  (latest saved edit) and `activeVersionId` (what's actually running).
  **Editing a node in the UI and hitting Save only updates the draft.** If
  the workflow is already active/published, that edit does **not** take
  effect until you explicitly re-publish (UI Publish button, or
  `n8n publish:workflow --id=<id>` via CLI) — Save alone silently does
  nothing to the live behavior. This caused two "why didn't my fix work"
  incidents during Layer 4 (credential binding looked correct on
  inspection but the live version had none).
- **CLI-side changes need a full container restart** to take effect —
  `import:workflow`/`publish:workflow`/`unpublish:workflow` all print
  "Please restart n8n" and mean it. `n8n execute --id=...` cannot run
  while the main server is up (port 5679 Task Broker conflict) — there is
  no way to test-execute a workflow via CLI on a live instance.
- **`n8n import:workflow` matches by the JSON's `id` field.** Omit it and
  you get a brand-new duplicate workflow, not an update — happened once
  with `DevOS - Queue Processor`. Always pin `id` when re-importing an
  existing workflow.
- **No CLI delete command for workflows.** Only `import`/`export`/
  `publish`/`unpublish`. Deleting a workflow is UI-only.
- **Data Tables are not workflows.** Creating a table or adding/removing
  columns is UI-only — not covered by `import:workflow`/`export:workflow`
  at all. Budget for this manual step whenever a layer needs a new table
  or new columns.
- **`n8n export:nodes`** dumps the exact installed schema for every node
  type on this instance — use this instead of guessing or trusting
  general n8n documentation, which lags behind or generalizes across
  versions. This caught the Data Table `update` operation's real
  requirement (a top-level `filters` condition, `minRequiredFields: 1`;
  `matchingColumns` inside `columns` is an `upsert`-only concept and is
  silently ignored otherwise — the root cause of one real data-integrity
  bug in Layer 2/3).
- **Data Tables live in n8n's own SQLite DB**
  (`/home/node/.n8n/.n8n/database.sqlite`, table name
  `data_table_user_<dataTableId>`), reachable read-only via Node's
  built-in `node:sqlite` module for diagnostics. Direct writes to this
  file are possible but are a live production database while n8n is
  running — treat as a last resort, narrowly scoped, and only with
  explicit authorization for that specific write.

## Design patterns established (reuse these, don't reinvent)

- **Shared reply tail**: every "instant" command (`/ping /help /status
  /time /start /queue`, and Layer 5's `/idea /checkpoint`) is a small Code
  node that returns `{ ...mission, response: "<text>" }`, wired into the
  same `Compute Duration & Status` → `Update Mission Row` → `Build Final
  Message` → `Send Reply` tail. Adding a new instant command never
  touches that tail.
- **Queueable/execution commands** (`/build /create /audit /deploy`) go
  through `Queue Mission` → async pickup by `DevOS - Queue Processor` →
  real execution via the host agent. Don't route a command through this
  path unless it genuinely needs to run something — see the `/idea`
  reclassification below for why.
- **Real host execution always needs the host agent**
  (`execution/host-agent/`), reached via `http://host.docker.internal:7477`.
  This applies to *any* real filesystem/PowerShell/git/Claude Code
  operation, not just Layer 4's original scope — if a future layer needs
  to touch the real filesystem, it goes through this same bridge, not a
  new one.
- **Cline has no headless/CLI/API mode** — cannot be automated by any
  workflow engine. Dropped from the execution engine's runner whitelist.
  **Superseded 2026-07-14**: Cline CLI 2.0 added a headless mode; a
  `cline` runner (auto-approve, `--thinking none` to avoid this backend's
  vLLM rejecting the default `reasoning_effort:"auto"`) now exists in
  `execution/host-agent/agent.js`.
- **n8n's expression sandbox (`={{ }}` fields) blocks the literal
  property name `arguments`**, in both dot and bracket notation
  (`.arguments` and `["arguments"]` both throw `Cannot access "arguments"
  due to security concerns`) — it's treated as the reserved JS function
  `arguments` object regardless of the base object's actual type. This
  only affects inline `={{ }}` expressions, not `jsCode` inside Code
  nodes (plain JS there, no restriction). Every mission object in this
  project has an `arguments` field, so **any new node with an inline
  expression touching `.arguments` will hit this** — the fix is a small
  upstream Code node that copies the field to a differently-named key
  (e.g. `user_prompt`) before the node that needs it in an expression.
  Found and fixed in the `/ask` command (Layer 8).
- **Nodes with `onError: "continueErrorOutput"` have TWO outputs**
  (index 0 = success, index 1 = error) and **both must be wired**, even
  if to the same next node (the existing `Call Host Agent Health` →
  `Format Health Report` pattern does this correctly). Wiring only
  output 0 means an error response dead-ends silently — the workflow
  execution still shows `status: success` (no uncaught exception), it
  just never reaches any node past the error output, so nothing gets
  sent back on Telegram. Found via the `/ask` command going completely
  silent on a real OpenAI API error (a 429 quota error) — cost a full
  restart cycle to diagnose since the failure mode looks like "nothing
  happened" rather than a visible error.
- **The n8n Telegram node's `additionalFields.parse_mode` silently
  defaults to legacy `Markdown`** (`n8n-nodes-base/dist/nodes/Telegram/
  GenericFunctions.js`: `if (!additionalFields.parse_mode) parse_mode =
  'Markdown'`) whenever the node's JSON omits the field entirely — which
  every Telegram-sending node in this project did until 2026-07-23.
  Legacy Markdown requires every `_`/`*`/`` ` ``/`[` to pair up; a single
  stray character (a real one: `docs/adr/*` in a mission prompt) makes
  Telegram's API return 400 `can't parse entities`, and the send fails
  **before anything is delivered — no text, no buttons, nothing** (root
  cause of the M-907183 incident: the Decision Engine's `Request
  Approval` node crashed exactly this way, so the operator never saw the
  Approve/Reject buttons at all). Bot-authored fixed text can get away
  with this by simply avoiding the characters (see the `/help` TAP_HELP_V2
  fix above) — but any node that embeds arbitrary/untrusted content
  (mission text, captured stdout) cannot rely on that. **Fix pattern:**
  set `additionalFields.parse_mode: "HTML"` explicitly and HTML-escape
  (`&`→`&amp;`, `<`→`&lt;`, `>`→`&gt;`) only the untrusted substrings
  before interpolating — HTML mode needs just those 3 characters escaped,
  vs. legacy Markdown's fragile paired-entity matching. Applied to
  `Request Approval` (the fix) and proactively to the new `Send Heartbeat`
  node (2026-07-23) since it also embeds captured AI-CLI stdout.
- **`Call Host Agent`'s httpRequest node has its own client-side
  `options.timeout`, entirely independent of whatever timeout the Host
  Agent itself enforces.** Raising the Host Agent's timeout alone does
  nothing once it exceeds this ceiling — n8n severs the connection at its
  own limit regardless, and `Finalize Outcome` then sees an HTTP-level
  failure (`isAgentResponse === false`) and treats a mission that is
  still actively running server-side as failed/re-queued. As of
  2026-07-23 this is set to `4200000` (70 min), comfortably above the
  largest `timeoutPolicy` tier (`/research` = 60 min). **If a future
  policy tier exceeds ~65 minutes, bump this value too** — it is a
  separate constant from `config.json`'s `timeoutPolicy`, not
  auto-derived from it (deliberate: keeping n8n's client timeout as one
  conservative ceiling was judged simpler and less failure-prone than an
  extra network round-trip to keep the two perfectly in sync — see
  `DEVELOPMENTOS-RELIABILITY-REPORT.md`).
- **No AI CLI in this system (`claude`, `codex`) emits structured
  progress/phase markers on stdout.** Anything that wants to show "what a
  running mission is doing" (Mission Heartbeats, 2026-07-23) can only use
  real available signals — elapsed time vs. the resolved timeout, the
  Host Agent's `ACTIVE` registry's `provider`/`model`, and the last
  non-empty captured stdout/stderr line — not a genuine phase checklist.
  Don't build a heartbeat/progress feature that implies more structured
  visibility than this without first getting the underlying CLIs to emit
  something parseable (they don't today).
- **`$('NodeName')` cross-references require the referenced node to be a
  true ANCESTOR in the execution path, not a sibling branch off a shared
  parent** (hit previously wiring `Select Execution Profile`, and again
  building `DevOS - Mission Heartbeat`, 2026-07-23 — its `Get Active
  Missions` → `Get All Missions` → `Compute Due Heartbeats` chain is
  deliberately linear for exactly this reason, not two parallel branches
  merged later).
