# DevelopmentOS Improvement Mission — Mission Control Reliability

**Date:** 2026-07-23
**Trigger:** live investigation and fix of Mission M-907183 (stuck in `Processing`,
its earlier Telegram approval prompt had silently failed to send at all). See
`architecture/decision-log.md` D-013 for the structured decision record.

---

## 1. Summary

Three reliability gaps, all directly evidenced by the M-907183 incident, are closed:

1. **Adaptive Timeout Policy** — timeouts are now keyed by the Telegram command
   that created a mission (`/direct`=5min … `/research`=60min), not one flat
   900000ms for every AI runner regardless of task size.
2. **Mission Heartbeats** — a running mission now gets a Telegram progress
   update every ~2-3 minutes, sourced from a new live in-flight-mission
   registry on the Host Agent, and stops automatically on completion.
3. **Execution Logging** — every execution now gets a live-appended log file
   on disk plus a structured `execution_logs` row (provider, model, timing,
   exit code, timeout/cancel flags, log path), replacing the previous
   in-memory-only, 8000-char-truncated, response-lifetime-only capture.

All three were built, deployed to the live system, and verified against real
running missions (not just unit tests) — see §5.

---

## 2. Architecture changes

No existing architecture was redesigned. Every change is additive to the
existing pipeline:

```
Telegram -> Main workflow -> Queue Mission -> [Queue Processor, every minute]
  Pick Next Eligible Mission -> Mark Processing -> Classify Before Execute
  -> Apply Gate -> Needs Approval? -> Prepare Execution Request
  -> Call Host Agent (/execute) -> Finalize Outcome -> Write Final Outcome
  -> Notify Outcome
```

- `Prepare Execution Request` now also sends the mission's `command` field to
  the Host Agent (all 3 of its branches: auto-routed / `/direct` override /
  manual-prefix) — previously the Host Agent never knew *which Telegram
  command* created a mission, only its resolved runner *type*.
- `Call Host Agent`'s own client-side HTTP timeout was raised (see §3.1).
- `Finalize Outcome` now threads through several new fields from the Host
  Agent's response and appends a duration/exit/log-path line to
  `notify_text`; a new `Write Execution Log` node (gated by a new `Has
  Execution To Log?` IF node, so it's skipped for the Operator-Bridge pause
  branch) writes one row per completed execution.
- A **wholly new, separate workflow** (`DevOS - Mission Heartbeat`) handles
  progress polling — it does not touch the Queue Processor's execution path
  at all, avoiding any risk to the existing, working mission pipeline.
- The Host Agent (`agent.js`) gained: a policy-based timeout resolver, an
  in-memory `ACTIVE` mission registry, two new endpoints
  (`GET /missions/active`, `POST /cancel`), and per-execution log-file
  writing — all additive; every existing endpoint and the `/execute`
  response's original fields are unchanged.

---

## 3. Files touched, and why each was necessary

### `execution/host-agent/config.json`
Added `timeoutPolicy` (`defaultMinutes` + `byCommand` map). This is the
**single source of truth** for the adaptive timeout feature — extending it
to a new command tier requires editing only this file. `timeoutMs` and
`timeoutMsByType` are unchanged, kept as backward-compatible fallbacks.
Backed up first: `config.json.bak-20260723-080610`.

### `execution/host-agent/agent.js`
- `resolveTimeoutMs(command, type, explicitMs)` — replaces the old
  `timeoutFor(type)` call site in `/execute`. Resolution order: explicit
  override → command policy → legacy per-type map → policy default →
  absolute floor. Necessary because the timeout decision has to happen
  *before* spawning the child process, and the brief explicitly asked for
  command-keyed tiers, not runner-type-keyed ones.
- `ACTIVE` registry (`Map<mission_id, {...}>`), populated at spawn time in
  `/execute`, cleared in the same `close`/`error` handlers that already
  existed for timeout/kill cleanup. Necessary because **nothing tracked
  in-flight missions at all before this** — each `/execute` call held its
  child process in a local closure with no way for a second request to find
  it, which is what made both heartbeats and cancellation impossible to
  build without this registry existing first.
- `GET /missions/active` — read-only snapshot of `ACTIVE`, bearer-gated like
  every other route. Backs Mission Heartbeats.
- `POST /cancel {mission_id}` — looks up `ACTIVE`, calls the existing
  `killTree()` on demand. Necessary so the execution log's `cancelled` field
  is a real, settable flag rather than permanently `false` (see §6 for what
  this does *not* include).
- Per-mission log file (`execution/host-agent/logs/<mission>__<execId>.log`),
  opened at spawn time, `child.stdout`/`stderr` piped to it as chunks arrive
  (prefixed `[OUT]`/`[ERR]`), closed with an `[AGENT] exit=… cancelled=…`
  footer in the `close` handler. Necessary for the "live appending while
  running" requirement — a DB row alone can only ever be written after the
  fact.
- `/execute`'s JSON response gained `execId, logFile, cancelled, provider,
  model, profile, startedAt, finishedAt, stdoutTail, stderrTail` — all
  additive; `exitCode, durationMs, timedOut, stdout, stderr,
  waitingForOperator, operatorQuestion, operatorContext, sessionId,
  resumeHandle` are byte-identical to before.
- `module.exports = { resolveTimeoutMs }` behind an `if (require.main ===
  module)` guard around `server.listen(...)`. Necessary so
  `verify_reliability.js` can `require()` the real resolver function
  directly (proving the *actual* running logic, not a hand-copied
  duplicate) without also trying to bind port 7477 a second time.

Backed up first: `agent.js.bak-20260723-080610`.

### n8n `DevOS - Queue Processor` (`5tciQaZn57gBfGzT`)
`Prepare Execution Request`, `Call Host Agent`, `Finalize Outcome` edited;
`Has Execution To Log?` (IF) and `Write Execution Log` (Data Table insert)
added — see §2. n8n's own workflow versioning (`versionId`/
`activeVersionId`) is the change history here, consistent with how every
other workflow edit in this project has been made (GET → modify → PUT).

### New n8n workflow `DevOS - Mission Heartbeat` (`K8dzifQAnRp1Eyls`)
7 nodes, active: `Every Minute` → `Get Active Missions` (HTTP, Host Agent) →
`Get All Missions` (Data Table, unfiltered — same established pattern the
Queue Processor itself already uses) → `Compute Due Heartbeats` (Code) →
`Format Heartbeat Message` (Code) → `Send Heartbeat` (Telegram) → `Update
Last Heartbeat` (Data Table). Deliberately a straight linear chain, not
parallel branches, to avoid a documented n8n gotcha (`$('Node')`
cross-references need a true ancestor).

### New n8n Data Table `execution_logs` (`0tWiWVnOQ1Ppi7gw`)
17 columns (see `SYSTEM-STATE.md` §4). Created via the same
`POST /data-tables` pattern already used for every other table in this
project.

### `missions` table — new column `last_heartbeat_at`
Added via `POST /data-tables/{id}/columns`, confirmed against the live
OpenAPI spec before use (not guessed).

### `verify_reliability.js` (new, repo root)
Test suite — see §5.

### Documentation
`architecture/decision-log.md` (new entry D-013), `architecture/
architecture-memory.md` (5 new load-bearing facts — the Telegram parse-mode
gotcha, the two-timeouts coupling gotcha, the no-structured-phase-data fact,
the ACTIVE registry, the ancestor-reference gotcha hit again), `SYSTEM-STATE.md`
(new §0-A-2, updated workflow/table/endpoint inventories), `CHANGELOG.md`
(new dated entry) — see §7 for why these specific files rather than newly
created `ARCHITECTURE.md`/`IMPLEMENTATION-STATUS.md`/`CONTINUATION.md`.

---

## 4. Compatibility verification

- **Backward compatibility**: a caller that doesn't send `command` in its
  `/execute` payload still resolves a sane timeout via the legacy
  `timeoutMsByType` map (verified: `resolveTimeoutMs(undefined, 'claude_code')
  === 900000`, unchanged from before this mission). Every existing
  `/execute` response field is present and unchanged; the new fields are
  additive only. No existing workflow's Switch routing, gate logic, retry
  logic, or Operator Bridge behavior was touched.
- **No architecture redesign**: confirmed by inspection — the mission
  pipeline's node graph is the same shape as before, with only additive
  nodes/fields inserted at the points required for these three features.
- **Provider-neutral**: the timeout policy keys off the Telegram *command*
  (a UX concept), never a specific AI provider/model; the heartbeat pulls
  provider/model from whatever the Host Agent already resolved (generic);
  execution logging captures provider/model as opaque strings. Nothing here
  hardcodes claude/codex/opencode-specific behavior beyond what already
  existed.
- **AI OS untouched**: every change is scoped to `DevelopmentOS/` (mission
  orchestration, approval workflow, scheduler, execution pipeline) as
  instructed; nothing outside this product was modified.

---

## 5. Verification performed

**Given this repo has no `package.json`, no test framework, no lint config,
and no build step anywhere** (confirmed by inspection before starting —
`agent.js` is plain Node using only core modules) — "typecheck/tests/build/
lint" are satisfied with the closest real equivalents for this stack, stated
here explicitly rather than silently assumed:

- **"typecheck"/"build" →** `node -c` (syntax check) on every `.js` file
  touched, plus actually restarting the Host Agent afterward and confirming
  it boots and serves `/health` — the real equivalent of "does it compile
  and start" when there's no compiler. Every new/edited n8n Code node's
  `jsCode` was also extracted and syntax-checked the same way before deploy.
- **"lint" →** no lint tooling exists in this repo to run. Kept consistent
  with the existing file's style (2-space indent, `const`/arrow functions,
  same comment conventions) as the de facto standard.
- **"tests" →** `verify_reliability.js`, framework-free (matching
  `test_select_tier.js`/`verify_all.js`'s existing convention exactly), run
  via `node verify_reliability.js`. **36/36 passing**, including:
  - Offline unit tests of the real `resolveTimeoutMs()` (required directly
    from `agent.js`, not a hand-copied duplicate) — all 6 command tiers,
    the default fallback, the legacy-map fallback, an explicit override, and
    the full unrecognized-type-and-no-command chain.
  - A real spawn-then-cancel round trip against the live Host Agent,
    proving `cancelled` and `timedOut` are genuinely distinct flags and that
    a log file gets created even for a cancelled run.
  - Live re-fetch-and-assert against the *deployed* Queue Processor and
    Mission Heartbeat workflows (this session's own hard-won rule: never
    trust a local copy, never conclude "live" from HTTP 200 alone) —
    asserting on the actual deployed expressions, not just marker strings.
  - A live end-to-end mission (bypassing Telegram, inserted directly into
    the `missions` table — the established technique for proving the queue
    path without needing a real Telegram round trip) proving `command` →
    resolved policy → `execution_logs` row → log file on disk, in one real
    run through the actual production pipeline.

**Additional manual live verification, beyond the automated suite:**
- A real ~4.5-minute mission (`M-TESTHEARTBEAT-01`) observed sending a live
  Telegram heartbeat mid-run (`message_id: 956` confirmed delivered, correct
  format including a real captured "Last activity" line from the running
  script) roughly one minute after starting, then **heartbeats stopping
  automatically** — confirmed by inspecting the very next heartbeat-workflow
  execution after completion and seeing `Get Active Missions` return an
  empty list, with zero items reaching `Format Heartbeat Message`/`Send
  Heartbeat` at all.
- Two earlier end-to-end missions (`M-TESTRELIAB-01`, `-02`) through the real
  queue path confirmed `command=/fix`/`/review` correctly reached
  `agent.log`'s `REQUEST` line with the correct resolved `timeout=…ms`, and
  caught and fixed a real bug in the process (see next paragraph).
- **A real bug found and fixed live during this mission's own verification**:
  the first version of `Finalize Outcome`'s `execution_logs` field-threading
  left `type` and `cwd` unset (the Host Agent's response never echoed them
  back), producing `NULL` in the DB for those columns. Caught by inspecting
  `M-TESTRELIAB-01`'s actual `execution_logs` row rather than assuming the
  edit worked from the deploy succeeding, fixed by sourcing both from
  `$('Prepare Execution Request').item.json` (a valid ancestor reference in
  this node chain), redeployed, and reconfirmed correct
  (`M-TESTRELIAB-02`: `type: 'git'`, matching the mission's `git:status`
  prefix).

---

## 6. Deliberate scope boundaries

- **No Telegram `/abort` command.** `POST /cancel` (the underlying kill
  primitive) is real, wired, and tested — but nothing in the Telegram
  command Switch calls it. Building the end-user command (a new Switch
  rule, confirmation UX, `telegram/commands.md` documentation) is a
  distinct feature the brief's execution-logging requirement (a
  `cancelled` flag) did not itself ask for; adding the underlying mechanism
  was necessary to make that flag meaningful, adding the Telegram-facing
  command was not.
- **No structured phase checklist in heartbeats.** The brief's example
  showed `✓ Reading architecture / ⏳ Writing implementation`-style
  progress. No AI CLI in this system (`claude`, `codex`) emits anything
  like that on stdout — building it would mean fabricating progress data.
  The heartbeat instead shows real signals: elapsed time, provider/model,
  an estimated percentage (elapsed/timeout ratio, explicitly capped at 99%
  and framed as an estimate), and the last captured output line. Flagged
  during planning, not discovered as a surprise afterward.
- **No git commit.** `Products/` (the entire DevelopmentOS tree, including
  `execution/host-agent/config.json` which holds a live plaintext bearer
  token) is excluded by a blanket `/Products/` rule in the AI-OS repo's
  `.gitignore` — nothing under it has ever been tracked. Confirmed with the
  user directly rather than assumed; the user chose to follow this repo's
  existing convention (`.bak-<timestamp>` copies + narrative reports, which
  is how every prior DevelopmentOS change has been recorded) over adjusting
  `.gitignore` or force-adding files.
- **Docs mapping, not new files.** "Update architecture documentation /
  implementation status / continuation document" was satisfied by updating
  this repo's existing analogous docs (`architecture/*.md`,
  `SYSTEM-STATE.md`, `CHANGELOG.md`) rather than creating three new,
  differently-named files that would fragment documentation the repo
  already has a working convention for.

---

## 7. Remaining risks

- **`missions.status='Processing'` polling in the heartbeat workflow, and
  the Queue Processor's own `Pick Next Eligible Mission`, both fetch the
  *entire* unfiltered `missions` table every minute** (356+ rows and
  growing at time of writing). This is a pre-existing pattern the new
  workflow deliberately matches rather than diverging from — not a new
  performance characteristic introduced here, but worth knowing it will
  keep growing linearly with mission history.
- **Heartbeat "current activity" is a best-effort last-stdout-line
  heuristic**, not a real parse of what an AI CLI is doing — a CLI that
  goes quiet for several minutes mid-tool-call will show a stale line until
  its next output. Acceptable given no structured signal exists to parse
  instead (see §6).
- **The Host Agent process was restarted via a plain `node agent.js`
  background launch** (the intended hidden-VBS relaunch, mirroring
  `watchdog.ps1`'s own mechanism, hit an escaping issue and was abandoned
  in favor of a working direct launch instead of spending further time on
  it). Confirmed the existing `DevOS-HostAgent-Watchdog` scheduled task is
  enabled (`State: Ready`) and checks health every 5 minutes — if this
  process ever exits, the watchdog's own proven relaunch mechanism will
  bring it back automatically. Not a production-readiness blocker, but
  worth knowing the exact process lineage differs slightly from the
  watchdog's own launch pattern for this one restart.
- **`n8n's Call Host Agent timeout (4200000ms) is a separate constant from
  config.json's timeoutPolicy`, not auto-derived from it** — if a future
  policy tier exceeds ~65 minutes, this n8n-side value needs a manual bump
  too. Documented in `architecture-memory.md` specifically so this isn't
  rediscovered the hard way.
- **Test-artifact missions left in the `missions`/`execution_logs` tables**
  (`M-TESTRELIAB-01`, `M-TESTRELIAB-02`, `M-TESTHEARTBEAT-01`,
  `M-TESTRELIAB-VERIFY-*`, `M-TESTMDFIX-01` from the earlier incident
  investigation) — all in terminal states (`Completed`/`Rejected`), left
  intentionally as verification evidence, matching this project's existing
  convention (`M-TESTEXECPROFILE-*` rows from the v0.3 build were kept the
  same way).

---

## 8. Production-readiness assessment

All three features are deployed live, active, and verified against real
executions through the actual production pipeline (not a staging copy).
Backward compatibility is explicit and tested. The one real bug found during
implementation (missing `type`/`cwd` in execution log rows) was caught by
inspecting real data rather than trusting the deploy, and fixed before
being reported as done. Recommended before considering this fully closed:
watch the next few real `/build`/`/refactor`/`/research` missions (this
session's testing used short synthetic missions for the longer tiers, since
waiting a real 45-60 minutes per tier wasn't a practical verification
method — the resolved timeout *values* were asserted directly instead,
which is the number that actually matters).
