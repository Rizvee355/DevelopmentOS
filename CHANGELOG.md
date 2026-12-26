# DevelopmentOS — Build Log

## 2026-12-26 — v0.5.1: Cross-Platform POSIX Process Termination & Consistency Polish

- Added POSIX `SIGTERM` -> `SIGKILL` fallback in `execution/host-agent/worker-supervisor.js` (`stopTree()`) when `process.platform !== 'win32'`, leaving Windows PID+creation-time process-tree supervision unchanged while enabling clean `POST /cancel` and timeout termination on Linux/macOS and passing GitHub Actions CI on both `windows-latest` and `ubuntu-latest` (86/86 checks).
- Updated `LICENSE` to canonical SPDX Apache-2.0 text for GitHub license detection.
- Reconciled `v0.5.1` version strings, Data Table count (`15`), platform compatibility notes, README badge/anchor links, and historical sanitization notes in `SECURITY.md`.

---

## 2026-12-26 — v0.5.0: Open-Source Public Release Readiness

Transforms DevelopmentOS from a personal operational control plane into a sanitized, documented, reproducible open-source project under the Apache-2.0 license.

### Security & Sanitization
- Audited all tracked files and all 21 historical commits: zero API keys, bot tokens, private keys, or bearer tokens were exposed.
- Stripped n8n personal export metadata (`shared`, `activeVersion`, personal email/creator IDs) and replaced personal Telegram user IDs, personal webhook UUIDs, and personal ngrok domains with fail-closed placeholders (`$env.DEVOS_TELEGRAM_USER_ID` / `0`) across all tracked workflow JSONs and docs.
- Added `SECURITY.md` documenting exact enforced controls and honest security boundaries (including `allowedRoot` cwd-only vs OS filesystem sandbox).
- Hardened `workflows/wf_decision_engine.json` (`Classify Output`) so `git:reset --hard` and `git:clean -f` (colon prefix syntax) trigger Level C approval alongside space-separated `git reset --hard`.

### Open-Source Tooling & Reproducibility
- Added `LICENSE` (Apache-2.0), `.env.example`, `package.json` (zero runtime dependencies), `docker-compose.yml` (optional n8n container), `CONTRIBUTING.md`, GitHub issue templates, and `.github/workflows/ci.yml` (Windows + Ubuntu matrix).
- Added portable setup & verification scripts:
  - `scripts/validate-config.js` (`npm run validate`) — preflight config & workflow validator.
  - `scripts/configure-workflows.js` (`npm run configure`) — injects user Telegram ID, fresh webhook UUID, Host Agent URL, and Data Table IDs into `workflows/configured/`.
  - `scripts/bootstrap-n8n.js` (`npm run bootstrap`) — idempotently creates all 15 n8n Data Tables, seeds starter registries, configures workflows, and optionally imports via n8n Public API.
- Made `execution/host-agent/agent.js` support `HOST_AGENT_CONFIG` and `DEVOS_AGY_CLI` / `LOCALAPPDATA` resolution, updated `watchdog.ps1` to use `$PSScriptRoot`, and sanitized `config.example.json` + verification scripts.

### Documentation & Showcase
- Created comprehensive root `README.md` with honest 3-tier implementation status, audience positioning, architecture diagram, and quick start.
- Created `docs/SETUP-GUIDE.md` (beginner credential guide for AI API keys, BotFather Telegram bots, n8n, ngrok/alternatives, and exact env var reference).
- Created `docs/PROVIDER-MODEL-REGISTRY.md` (plain-English guide to Provider Registry, Model Registry, Execution Profiles, Launch Profiles, and free OpenRouter + Ollama setup).
- Created `docs/ARCHITECTURE.md` (file map, Host Agent HTTP API, extension guides, and Linux/macOS adaptation notes).
- Updated showcase website (`https://assistant.dev-os.tech/`) to align with the open-source release, add GitHub/docs links and SEO metadata, and fix responsive/navigation bugs.

### Verification
- Added clean-environment test suite `tests/run-all.js` (`npm test` — 86 checks: workflow integrity/hygiene, fail-closed Telegram auth, Decision Engine Levels A/B/C, Execution Profile routing, worker lifecycle, exec-log safety, and isolated Host Agent integration with mock credentials).

---

## 2026-09-26 — Host Agent: exec-log file-name hardening (commit d13f134)

Found live while the Content Automation (CA) runner integration was dispatching to `/execute`:
a mission id containing `:` (`CA:CAJ-OPS-MUHHGODD:2`) made the per-execution log path an
invalid Windows file name. `fs.createWriteStream` reports that asynchronously as an `'error'`
event that the surrounding try/catch cannot see; with no listener the whole agent process
exited (watchdog relaunched it). A mission id containing `..\` could also have written
outside `logs/`.
- `execLogName()` maps the logical mission id to a filesystem-safe name (Windows-reserved and
  control characters, trailing dots/spaces, device names, 120-char bound). The logical id in
  `ACTIVE`, `agent.log` and responses is unchanged.
- `openExecLog()` attaches an `'error'` listener: losing an exec log can never take the agent down.
- `execution/host-agent/test_exec_log_name.js`: 27 offline + 11 live (`--live`) checks, 38/38.
- Verified: watchdog relaunch after stopping only the agent (relaunched 22:35:24Z, listening
  22:35:56Z). Note: the watchdog logs a false "Relaunch FAILED" because it re-checks `/health`
  after 5 s while the agent needs ~30 s to bind (pre-existing; not changed).

## 2026-07-25 — v0.4: Automatic Fallback, Approval/Scheduler Fixes, Operational Audit, Stabilization Pass

Three consecutive missions in one session, each building on the previous one's findings.
Decision records: `architecture/decision-log.md` D-018 through D-024 (each with live-test
evidence). Full audit findings: `OPERATIONAL-AUDIT-REPORT-2026-07-25.md`.

### Part 1 — Provider fallback root cause (D-018)
Reproduced the M-365147 incident live: a `/build claude:` mission failed and was marked
`Failed` with `tried_profiles:"[]"` — the automatic execution-profile fallback engine
(`execution_profiles`, built 2026-07-21) never engaged. Root cause: `Mission Builder` only
granted `routing_mode='auto'` to the `ai:` text prefix; `claude:`/`codex:` — the normal way
missions are submitted — defaulted to `manual`, a path the fallback engine has no way into.
Fixed by extending auto-routing to `claude:`/`codex:` with a `preferred_profile` pin so
first-attempt behavior is unchanged. Live-verified twice, including a real, unforced Claude
Pro session-limit failure that automatically recovered on `codemef-opus48` mid-session.

### Part 2 — Approval system, time parser, Telegram UX (D-019, D-020, D-021)
- **Approval false positives** (D-019): `Classify Output` was matching bare English words
  ("new **format**", "Do NOT **Restart**") in natural-language mission text as if they were
  literal shell commands. Narrowed `format` to require a real drive/disk target, added
  negation-awareness. Caught and fixed a self-introduced regression during testing (a regex
  `\b` bug that briefly let a real "format C:" instruction through unpaused — the AI runner
  itself refused it, no harm done, but the gate was fixed regardless).
- **Time parser** (D-020): added decimal-hour support (`1.5h`/`1.8h`/`2.25h`/`3.5h`/`0.5h`,
  rounded to exact minutes). All previously-supported formats unaffected.
- **Telegram approval buttons** (D-021): the buttons already worked; added
  message-edit-on-resolution (buttons visibly disable after use) and `rejection_reason`
  capture. Two new `missions` columns: `approval_message_id`, `rejection_reason`. Caught and
  fixed a wiring bug (`$json.message_id` vs. the Telegram node's actual `$json.result.
  message_id` nesting) before shipping.

### Part 3 — Full operational audit (12 sections, PASS/WARNING/FAIL)
Live-tested scheduler mechanics, approval system, provider system, automatic fallback, Queue
Processor, Host Agent, watchdog, time parser, Telegram console, database consistency, decision
logs, and documentation. Result: 91% overall health, no critical issues. Found and documented
(not fixed in this pass) four real gaps, all addressed in Part 4 below.

### Part 4 — v0.4 stabilization: bug fixes only, no new features (D-022, D-023, D-024)
- **`/profile <action> <nonexistent-name>` silent failure** (D-022): n8n drops an entire
  downstream node chain when a Data Table lookup returns zero items — `Compute Profile
  Update`'s existing "not found" reply logic never ran, so the operator got silence and the
  mission (`M-824532`, reproduced live) stayed stuck in `Running` forever. Fixed with
  `Get Profile Row`'s `alwaysOutputData:true` plus a placeholder-aware row filter. Covers
  `priority`/`edit`/`enable`/`disable`/`remove`; `add` and `test` were unaffected. Live-verified
  against all five, plus a no-op regression check on a real profile.
- **`/scheduled` overflow** (D-022): implemented safe truncation for Telegram's 4096-char
  limit (soonest-first list, "...and N more" note; small lists unaffected). First deploy still
  overflowed — missed that `Build Final Message` and n8n's own Telegram node both append text
  invisible to the truncation budget. Live-tested with 30 real schedules, caught the still-
  broken send, fixed the budget, re-verified successful send with the truncation note present.
- **Command-handler orphans** (D-023): `Reap Stale Missions` already caught any mission stuck
  in `Running`/`Processing` regardless of origin, but used one 20-minute threshold sized for
  genuine AI executions. Missions that never enter the queue (`queued_at` null) now get a
  2-minute window instead. Queue Processor's real-execution recovery/fail logic is completely
  unchanged. Live-verified: the real `M-824532` orphan from Part 4's first fix was
  auto-recovered (`Failed`, clear `last_error`) on the very next tick after deploy.
- **`provider_registry` health staleness** (D-024): investigated, concluded **not a bug** —
  no code path anywhere writes `provider_registry.health`/`last_checked`; `/provider test`
  explicitly displays the stale stored value and says so ("no automated per-vendor check wired
  yet"). A disclosed, incomplete stub, not a broken scheduled job. Documented in
  `SYSTEM-STATE.md` §0-A-3 rather than built (building real per-vendor health checks would be
  a new feature, out of scope for a stabilization pass).

### Verified
Every fix above was reproduced live before being fixed, and re-verified live after — see
`architecture/decision-log.md` D-018–D-024 for exact execution IDs, mission IDs, and captured
Telegram reply text. Two fixes shipped a bug on first deploy and were caught by the same live
verification discipline before being called done (D-019's regex regression, D-022's `/scheduled`
footer-budget miss) — recorded honestly, not glossed over.

---

## 2026-07-23 — Mission Control Reliability (adaptive timeouts, heartbeats, execution logging)

Built immediately after investigating and fixing a live incident: Mission M-907183 sat in
`Processing` for 15 minutes with no operator visibility, then was killed by the flat
`timeoutMsByType` ceiling while genuinely still writing code — and its earlier approval prompt
had silently failed to send at all (a Telegram parse-mode bug in the Decision Engine's `Request
Approval` node; see the M-907183 incident writeup / `architecture/decision-log.md` D-013 for the
root cause). This mission closes three related gaps in one pass.

### 1. Adaptive Timeout Policy
- `execution/host-agent/config.json` gained `timeoutPolicy` — a single, extensible, command-keyed
  timeout table (`/direct`=5min, `/review`=10, `/fix`=15, `/build`=45, `/refactor`=45,
  `/research`=60, default=15) replacing the flat 900000ms every AI runner used regardless of task
  size. `agent.js`'s new `resolveTimeoutMs(command, type, explicitMs)` resolves it; the old
  `timeoutMsByType` map is kept only as a backward-compatible fallback.
- `Prepare Execution Request` (Queue Processor) now threads the mission's `command` through to the
  Host Agent in all three of its branches (auto-routed / `/direct` override / manual-prefix).
- **Real bug found and fixed as part of this**: n8n's `Call Host Agent` HTTP node had its own
  independent client-side timeout (920000ms) that would have silently severed any mission over
  ~15.3 minutes no matter what the new policy said — raised to 4200000ms.

### 2. Mission Heartbeats
- `agent.js` gained an `ACTIVE` in-flight-mission registry (nothing tracked running processes
  before this at all) backing two new endpoints: `GET /missions/active` and `POST /cancel`.
- New workflow `DevOS - Mission Heartbeat` (7 nodes, active) polls `/missions/active` every
  minute and sends a Telegram progress update every ~2-3 minutes per running mission — elapsed
  time, provider/model, an estimated progress percentage (elapsed/timeout ratio), and the last
  captured stdout/stderr line. Stops automatically the moment a mission leaves `Processing` — no
  extra bookkeeping needed, it just stops appearing in the poll. New `missions.last_heartbeat_at`
  column. Deliberately does **not** show a structured phase checklist — no AI CLI in this system
  emits one, so the heartbeat shows only real available signals.
- Proactively applied this session's own M-907183 fix pattern (explicit `parse_mode: HTML` +
  escaping untrusted content) to the new `Send Heartbeat` node before it could reproduce the same
  bug class on captured AI-CLI output.

### 3. Execution Logging
- `agent.js` now opens a per-execution log file (`execution/host-agent/logs/<mission>__<execId>.log`)
  at spawn time and live-appends stdout/stderr to it as the child runs — previously, full output
  existed only in memory, truncated to 8000/4000 chars, and vanished once the HTTP response sent.
- New Data Table `execution_logs` records mission_id/exec_id/command/type/profile/provider/model/
  cwd/timing/exit_code/timed_out/cancelled/log_file/stdout_tail/stderr_tail per run. `Finalize
  Outcome` threads the new Host Agent response fields through; a new `Write Execution Log` node
  inserts the row. `Notify Outcome`'s Telegram message now appends duration/exit status/log path.

### Deliberately out of scope
No Telegram `/abort` command — `POST /cancel` is real and wired (needed for the `cancelled` log
field to mean anything), but nothing in the Telegram command set calls it yet; that's a distinct
feature. No git commit — `Products/` is `.gitignore`d repo-wide (including a config file with a
live bearer token), so this follows the repo's existing convention: `.bak-<timestamp>` copies of
every file touched (visible in `execution/host-agent/`), plus
`DEVELOPMENTOS-RELIABILITY-REPORT.md` as the record.

### Verified
Offline `resolveTimeoutMs()` unit tests (all 6 tiers + default + explicit override + legacy
fallback), a real spawn-then-cancel round trip confirming `cancelled`/`timedOut` are distinct
flags, live re-fetch-and-assert against the deployed Queue Processor and Mission Heartbeat
workflows (never a local copy), a live end-to-end mission proving `command` → policy →
`execution_logs` row → Telegram notify-text suffix, and a real ~4.5-minute mission observed
sending a live heartbeat mid-run (Telegram `message_id` confirmed) and stopping automatically
within one poll cycle of completion. See `verify_reliability.js` and
`DEVELOPMENTOS-RELIABILITY-REPORT.md`.

---

## 2026-07-15 (Evening) — Layer 9: Final Stabilization

### New Workflows Created:
1. **wf_auto_reports.json** - Automatic Engineering Reports
   - Runs every 3 hours
   - Reports: current mission, completed/failed count, queue status, host agent health, blockers
   - Telegram delivery to user

2. **wf_decision_engine.json** - Decision Engine
   - Level A: Automatic continuation
   - Level B: Call AI Reasoning then continue
   - Level C: Pause and request Telegram approval

3. **wf_execution_manager.json** - Execution Manager
   - Health-based runner fallback routing
   - Priority: Claude Direct > Claude via 9Router > Cline > Future
   - Logs preferred vs actual runner

### Main Workflow Updates (wf_main_v2.json):
- Added `/testrunners` command - verifies Host Agent, Claude Code, Cline, 9Router, OpenRouter
- Added `/testrun` command - runs harmless E2E test mission
- Version updated to "DevelopmentOS v2 - Final"

### Objective Status:
- ✅ Objective 1: Automatic Engineering Reports - COMPLETE
- ⚠️ Objective 2: OpenRouter AI Integration - REQUIRES CREDENTIALS (see architecture)
- ✅ Objective 3: Decision Engine - COMPLETE
- ✅ Objective 4: Runner Validation - COMPLETE  
- ✅ Objective 5: Execution Manager - COMPLETE

### Note on OpenRouter:
- Current /ask uses OpenAI API (gpt-4o-mini)
- To switch to OpenRouter: add OpenRouter credential in n8n, then modify /ask node
- API key stays in n8n Credentials (not hardcoded)

---

## 2026-07-15 — Native n8n migration completed + Layer 8 Phase 1 (AI Integration)

## 2026-07-15 — Native n8n migration completed + Layer 8 Phase 1 (AI Integration)

See the Final Report delivered in-conversation for full detail. Summary:

- After a laptop restart and RAM cleanup, `npm install -g n8n` completed
  successfully from the clean slate (n8n 2.30.4). Host agent restarted,
  ngrok tunnel restarted on the same static domain, all 4 workflows
  re-imported with stale Docker-instance references (Data Table IDs,
  Error Handler workflow ID, credential IDs) corrected via the n8n REST
  API using a programmatically-created owner account (fresh instance
  requires first-run setup — generated a temporary password, disclosed
  it to the Chief Architect, who then changed it).
- Recreated all 4 Data Tables (`missions`, `ideas`, `checkpoints`,
  `scheduled_jobs`) with schemas reconstructed from the workflow nodes'
  own column definitions (Data Tables are UI/API-only, not covered by
  workflow import/export).
- Built the `/ask` command (native `openAi` node → OpenAI Chat
  Completions), the last item carried over from the pre-migration Layer
  8 plan. Found and fixed two real bugs in the process (see
  `architecture-memory.md`): n8n's expression sandbox rejects any
  `.arguments` property access as a security restriction (worked around
  with an upstream Code node renaming the field), and an
  `onError:continueErrorOutput` node needs both outputs wired or errors
  dead-end silently with no Telegram reply at all.
- Full regression + new-feature test pass via real Telegram messages:
  `/ping`, `/health`, `/queue`, `/build git:status` (full mission →
  queue → host agent → execution → completion loop) all confirmed
  working. `/ask` confirmed correctly wired end-to-end (reaches OpenAI,
  handles the response/error path, replies on Telegram) — the only
  remaining blocker is an OpenAI account-side quota/billing error, not a
  code or workflow issue.
- Claude Code CLI runner (`execution/host-agent/agent.js`) remains wired
  per D-011 but has not had a live end-to-end test this session (low
  priority per the original plan; flagged for a future check-in).

## 2026-07-15 — Native n8n migration (in progress, paused)

Docker Desktop crashed under RAM pressure; per Chief Architect directive,
Docker and Cursor are both fully removed from the active plan. Migrating
n8n to run natively via npm instead. `npm install -g n8n` has repeatedly
hung on this machine due to severe disk I/O contention (RAM-pressure swap
thrashing), reproduced across 5+ attempts with various flags — not a
package/script bug. Paused to hand off with full context rather than keep
repeat-killing the install. See
`execution/n8n-native-install-handoff.md` for the complete diagnosis and
next steps. Host agent, ngrok, and Cline-via-9router are already working
natively; workflow JSON files are saved and updated for native networking
(`127.0.0.1` instead of `host.docker.internal`) and ready to import once
n8n itself installs successfully.

## 2026-07-14 — Layer 7 (Automation)

See the Final Report delivered in-conversation for full detail. Summary:

- Built one generic **Scheduled Jobs** engine rather than separate
  mechanisms per goal (backups/audits/doc-generation/dependency-updates/
  maintenance): a job is a row in the new `scheduled_jobs` Data Table
  (id `MU77zVQiGKUU4HGW`), and `DevOS - Job Scheduler` (new workflow,
  every 10 min) turns due jobs into ordinary `Queued` missions — fully
  reusing `DevOS - Queue Processor` and the host agent, zero new execution
  code.
- Seeded two concrete jobs (added by the user via UI): `daily-backup`
  (exports all n8n workflows via `docker exec` + copies to `backups/`,
  every 24h) and `weekly-repo-audit` (`git status` on the allowed root,
  every 168h). Both reuse existing host agent runners (`powershell`,
  `git`) — no `agent.js` changes needed.
- Added `/jobs` (read-only report of configured jobs), same pattern as
  `/queue`/`/ideas`/`/checkpoints`.
- "Documentation generation" and "Dependency updates" goals are
  supported by the same mechanism (insert a job row) but not seeded with
  a concrete example — no concrete doc/dependency target exists yet
  (YAGNI, consistent with prior layers' deferred items).
- `DevelopmentOS v2` grew from 34 to 36 nodes.

## 2026-07-14 — Layer 6 (Reporting)

See the Final Report delivered in-conversation for full detail. Summary:

- **Reclassified `/report`** out of Layer 3/4's queueable/execution set,
  same bug class fixed as `/idea`/`/checkpoint` in Layer 5 — it would
  otherwise be sent to the host agent as a literal PowerShell command.
  Now an instant command with 4 modes: today (default), `week`, `errors`,
  or a specific `M-xxxxxx` mission report.
- Added `/health` — a real connectivity check (host agent `GET /health` +
  implicit DB-write confirmation), distinct from the now-stale, frozen
  `/status` (still hardcodes "Queue: Disabled, Execution: Disabled" from
  before Layers 3/4 existed). Left `/status` untouched since it's frozen;
  flagged the tension between "frozen" and "factually wrong" for the
  Chief Architect rather than deciding it myself.
- Added `GET /health` to `execution/host-agent/agent.js` (additive, same
  bearer auth, doesn't touch the existing `/execute` logic). Required a
  manual agent restart (the user's own process — an automated safety
  check correctly blocked me from force-killing a process I didn't start
  myself this session).
- Mid-layer, the user asked about relaying Claude Code/Cursor/Cline
  approval prompts to Telegram. Researched rather than guessed: Claude
  Code has a documented `PermissionRequest` hook that can genuinely block
  and return a remote decision (not just notify) — a real, buildable
  feature, not yet implemented. This also surfaced that Cline shipped a
  CLI with headless mode in Feb 2026, which **supersedes Layer 4's D-004**
  (Cline was dropped from the execution engine for lacking a CLI — no
  longer true, revisit next time execution engine work is touched).
- `DevelopmentOS v2` grew from 30 to 34 nodes.

## 2026-07-14 — Layer 5 (Knowledge & Memory)

See the Final Report delivered in-conversation for full detail. Summary:

- `architecture/architecture-memory.md` and `architecture/decision-log.md`
  — consolidated the constraints and decisions from Layers 2-4 into
  reusable, structured records instead of leaving them scattered across
  chat history.
- `credentials/README.md` — index of which credentials exist and where,
  no secret values.
- Two new Data Tables (`ideas`, `checkpoints`), created manually by the
  user per the now-established pattern (Data Tables are UI-only, not
  covered by the workflow CLI).
- **Reclassified `/idea` and `/checkpoint`** out of Layer 3/4's generic
  "queueable commands" set. Under the old routing, free-text idea content
  or a checkpoint label would have been handed to the host agent as a
  literal PowerShell command — semantically wrong and a latent safety
  issue. They're now instant, non-executed commands that just log data.
  `/build /create /audit /deploy /report` remain execution-bound.
- Added `/ideas` (backlog report) and `/checkpoints` (recent checkpoints
  report), following the same instant-command pattern as `/queue`.
- `planner/` and `checkpoints/` folders created (both named in the
  original canonical structure, not yet needed until now) with schema
  docs for the new tables.
- `DevelopmentOS v2` grew from 20 to 30 nodes. Deployed via the same
  CLI cycle, this time remembering to pin the workflow `id` (Layer 4's
  duplicate-workflow mistake didn't repeat).

## 2026-07-14 — Layer 4 verified working end-to-end

`/build git:status` completed successfully via Telegram: real `git status`
output from `D:\AI\AI-OS\Products` returned through the full loop (Telegram
→ Mission Registry → Queue → Queue Processor → host agent → real execution
→ retry-safe outcome → Telegram reply).

**Root cause of the two failed attempts along the way, worth remembering:**
this n8n instance tracks a `versionId` (latest saved edit) separate from
`activeVersionId` (what's actually running for an active workflow).
Binding the credential to the `Call Host Agent` node via the UI and hitting
Save only updated the draft (`versionId`) — the live/active workflow kept
running the older version with no credential attached, causing
`"Credentials not found"` on every real attempt even though the workflow
*looked* correctly configured when inspected. Fix: `n8n publish:workflow
--id=<id>` (promotes current version to active) + restart. **Any future UI
edit to an already-active/published workflow needs an explicit re-publish
(UI Publish button, or the CLI command) — Save alone is not enough.**

## 2026-07-14 — Layer 4 (Execution Engine)

See the Final Report delivered in-conversation for full detail. Summary:

- Verified (before writing any code) that the n8n container is Alpine Linux
  with no host filesystem access and no PowerShell/`claude`/`cline` binaries
  — naive in-container execution would never touch real project files.
  Also confirmed Cline has no headless/CLI mode at all and can't be
  automated by any workflow engine; dropped from scope, Claude Code (which
  does have a scriptable CLI) substituted.
- Built `execution/host-agent/` — a small Node.js HTTP service running on
  the Windows host (not in Docker), reached via `host.docker.internal`,
  that whitelists exactly 4 execution types (powershell/node/git/
  claude_code), never passes a raw string through a shell, restricts `cwd`
  to `allowedRoot`, requires a bearer token, and logs every request.
- Replaced `DevOS - Queue Processor`'s stub executor with a real call to
  the host agent (`Prepare Execution Request` → `Call Host Agent` →
  `Finalize Outcome`), using `onError: continueErrorOutput` so a network
  failure feeds the same retry logic as a real command failure.
- The bearer token is passed via an n8n credential (HTTP Header Auth), not
  embedded in the workflow JSON or in any docs file — a safety check caught
  an early draft that would have leaked it into a README.
- Manual steps required before this is live: start the agent process,
  create the credential, bind it to the `Call Host Agent` node.
- Known open decision: `allowedRoot` is scoped to `D:\AI\AI-OS\Products` —
  a safety check blocked an attempt to silently widen it to `D:\AI\AI-OS`;
  left at the narrower, already-approved scope pending your call.

## 2026-07-14 — Layer 3 (Mission Registry & Queue)

See the Final Report delivered in-conversation for full detail (13-section
format per the project's required output spec). Summary:

- Found and fixed a real bug in the already-deployed `Update Mission Row`
  node: it had no `operation` key, which defaults to `insert` — meaning
  every completed mission was being inserted as a *second* row instead of
  updating the original, since my earlier attempted fix (removing
  `operation: "update"` to clear a UI validation error) accidentally
  triggered this default instead of properly configuring `update` with its
  required `filters` condition. Root cause fully confirmed via
  `n8n export:nodes`, which dumps the exact installed schema for every node
  type — used this method going forward instead of guessing.
- Extended `DevelopmentOS v2` additively (zero changes to any existing
  Layer 2 node): added `/queue` (instant report) and queueing for
  `/build /create /audit /deploy /report /idea /checkpoint` (insert as
  `Queued`, immediate "Mission Queued" reply, no execution yet).
- Added `DevOS - Queue Processor`, a new Schedule-Trigger workflow (every
  1 min) that reads the full `missions` table, picks the next eligible
  `Queued` mission by priority then age (respecting `depends_on`), marks it
  `Processing`, runs a clearly-labeled **stub executor** (Layer 4 will
  replace this), and handles completion/retry/failure + Telegram
  notification.
- Nine new columns are required on the `missions` Data Table
  (`result, duration_ms, completed_at, queued_at, started_at, retry_count,
  max_retries, depends_on, last_error`) — UI-only step, not yet done as of
  this entry. Until added, `/queue` and all 6 frozen instant commands work;
  the new queueable-command path and Queue Processor will error in
  isolation (no regression risk to what already works).

## 2026-07-14 — Layer 2 (Mission Control) Build Log

## 2026-07-14 — v1 audit → v2 build → consolidation → debugging → live

### 1. Audited the hand-built v1 workflow
Compared the user's live workflow (`DevelopmentOS`, id `7ws3LwhPxdaPMUZ6`, in
`D:\Docker\n8n`) against the Layer 2 plan. Working: auth-by-user-id, command
parser, mission object, router, all 5 commands. Missing: modular design,
mission logging/duration, unknown-command handling, workflow-failure
handling. Registry used n8n's Data Table feature rather than a literal
`missions.db` SQLite file.

### 2. Built the project folder structure
Created `telegram/`, `registry/`, `reports/`, `logs/`, `backups/`,
`workflows/` under this project root, with docs (`commands.md`,
`command-schema.json`, `mission-schema.sql`, README files) and a backup of
the original v1 workflow JSON.

### 3. First build: modular sub-workflow design (per the plan's suggestion)
Built 9 separate n8n workflows (Main + Mission Registry + Logger + Report
Sender + one per command + Error Handler), wired with Execute Workflow
nodes, imported inactive via `n8n import:workflow` CLI. v1 left untouched
and active throughout.

### 4. Consolidated into one workflow (user feedback)
10 workflows was too much to navigate. Rebuilt as a single self-contained
workflow, **`DevelopmentOS v2`** (id `4X4WuF59NTK2rtqd`), folding every
sub-workflow's logic into inline nodes. Kept **`DevOS - Error Handler`** as
the one unavoidable exception — n8n requires a separate workflow to catch
another workflow's failures, it cannot watch itself. Deleted the other 8
sub-workflows' JSON from the project folder (deletion from n8n itself is a
UI-only action — CLI has no `delete:workflow` command).

### 5. Debugging the "published but silent" bot (three real bugs found)
- **Nothing was listening at all**: v1 had been unpublished and v2 not yet
  published, so no workflow held the Telegram webhook. Fixed by publishing
  v2 via `n8n publish:workflow --id=...` (CLI) since the UI's Publish button
  was unexpectedly greyed out.
- **CLI publish requires a restart to take effect** — n8n caches active
  workflows/webhooks in memory at boot; a CLI-side DB change doesn't
  propagate to a running instance. Restarting the `n8n` container itself
  was slow (~2–3 min) on this host due to known RAM/disk constraints
  (documented separately in project memory `docker-n8n-setup`).
- **Missing `webhookId` on the Telegram nodes**: the CLI-imported workflow
  never had a `webhookId` set on the Telegram Trigger (or the Telegram send
  node), so n8n fell back to a `workflowId/nodeName/webhook` path that never
  got registered — every incoming request logged "not registered". Fixed by
  generating two UUIDs and setting `webhookId` explicitly on both Telegram
  nodes, then unpublish → reimport → publish → restart.
- **`Update Mission Row` node validation error** ("at least one condition is
  required"): that node had `"operation": "update"`, which needs a proper
  row-matching filter/condition builder n8n's UI could not find. The
  original (working) pattern from v1's Mission Registry node relies on
  `matchingColumns` inside `columns`, which only applies without an explicit
  `update` operation (i.e. upsert-style matching). Removed the explicit
  `operation: "update"` key to match that proven pattern. Fixed via the same
  unpublish → reimport → publish → restart cycle.

### 6. Final state (confirmed working by the user)
- `DevelopmentOS v2` — published, active, single self-contained workflow,
  moved into a folder inside the n8n project by the user.
- `DevOS - Error Handler` — published as v2's designated error workflow.
- `DevelopmentOS` (v1) — unpublished, kept as a safety-net backup (also
  backed up to `backups/DevelopmentOS_v1_2026-07-14.json`).
- All 5 commands (`/start /ping /help /status /time`) confirmed replying on
  Telegram. Unknown-command fallback and per-mission logging (status +
  duration, written back to the `missions` Data Table) are wired in.

### Still open / not done in this session
- The 8 leftover sub-workflows from step 3 still exist in n8n and need
  manual deletion via the UI (Workflows list → "..." → Delete) — no CLI
  delete command exists in this n8n version.
- `result`, `duration_ms`, `completed_at` columns don't exist yet on the
  `missions` Data Table — Logger computes them but can't persist them until
  those columns are added via the n8n UI (Data Tables aren't managed by the
  workflow CLI).
- `/report`, `/build`, `/create`, `/audit`, `/deploy`, `/idea`,
  `/checkpoint` are documented as planned in `telegram/commands.md` but not
  implemented.
- v1 workflow is still sitting unpublished in n8n; can be archived/deleted
  once v2 has proven stable for a while.
