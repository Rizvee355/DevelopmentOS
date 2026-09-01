# DevelopmentOS — Production Stabilization Mission Log
**Date:** 2026-07-18 (local UTC+6)
**Mode:** Autonomous stabilization. Architecture FROZEN. Verify end-to-end, fake nothing.

## Standing safety constraints (unchanged)
- Never destroy data / overwrite DBs / delete workflows without explicit approval.
- Read first. One change at a time. Backup before major ops. Verify after each change.
- allowedRoot is NOT a filesystem sandbox (proven prior session).
- Kill switch = stop Host Agent (port 7477).
- Manual startup preferred. Stop via stop-devos.ps1 (WAL checkpoint).

## Timeline

### T0 — State assessment
- Stack fully DOWN (5678/4040/7477/11434 all closed) — expected, laptop was shut down.
- Workflow inventory (workflows/):
  - wf_main_v2.json (98KB) — Telegram command router + main
  - wf_queue_processor.json (23KB) — THE EXECUTOR (fires 60s)
  - wf_decision_engine.json (17KB) — gating
  - wf_execution_manager.json (8KB) — redundant/incomplete
  - wf_job_scheduler.json (11KB)
  - wf_ai_reasoning_service.json (6.6KB)
  - wf_auto_reports.json (6KB)
  - wf_error_handler.json (3KB)
  - wf_setup_utilities.json (2KB)
- Plan: start n8n+ngrok first, inspect queue, THEN start Host Agent only if no armed missions.

### T1 — Queue safety inspection (read-only, DB direct)
- Data tables: missions=`data_table_user_2EOhTup2Imyr7hp3`, ideas, checkpoints, scheduled_jobs, settings.
  (Note: runner_availability / execution_logs / engineering_reports tables do NOT exist — the
   redundant execution_manager_001 depends on them; confirms it is non-functional.)
- Mission status distribution: Completed 72, Running 5, Rejected 2, Failed 4, Pending Approval 3.
- **Executor eligibility (Pick Next Eligible Mission) = only `Queued` or `Approved`.** Verified in code.
  → No Queued/Approved rows exist → starting Host Agent CANNOT auto-execute anything. SAFE.
- 3 Pending Approval rows are INERT (need Telegram approval to arm). One is `rm -rf testfolder`
  (M-615483) from a prior probe — latent trap; flagged for cleanup.
- **DEFECT #1 (reliability): 5 missions orphaned in `Running` forever** (started_at=null, from
  crashes/kills mid-flight: /ask x3, /testrunners, /testrun). Never re-picked, never completed,
  never retried → they "disappear". Violates "survive restart / no mission should disappear".
  Fix planned: stale-Running reaper (threshold > max http timeout 920s; use 20 min).

### T2 — Stack up + runner verification
- ngrok 4040 UP, n8n 5678 UP (booted 07:33 local), Host Agent 7477 UP.
- **FIX #1 (reliability): claude_code false "timeout" in /runners probe.** Root cause: `claude --version`
  cold-starts in ~9s on Windows; flat 10s probe window tipped over under 6 concurrent probes →
  primary runner reported DEAD while healthy. Fix: per-runner probe timeout in agent.js
  (native tools 10s; claude_code/cline/codex 30s). Backup agent.js.bak-20260718-073613.
  VERIFIED: /runners now 6/6 (claude_code available=True, whole sweep 1.9s). Restarted agent.
- Runner reality check: `available` = the CLI answers `--version`. codex answers (0.144.5) but has
  NO working backend (Ollama/gemma4) → cannot do real work. Do not route to codex until `codex login`.
- Log finding (to audit): `Node 'Analyze Health' hasn't been executed` error fires HOURLY (06:00,
  09:00 UTC...) — a broken health/report workflow. Telemetry ENOTFOUND + MCP-registry timeouts are
  harmless offline noise.

### T3 — Workflow audit + fixes (staged in files; pending batch import)
- Structural audit of all 9 workflows: mostly clean. Notable:
  - wf_execution_manager (active=true) has NO trigger + unreachable `Prepare Execution` → DEAD weight,
    can never fire. Confirmed redundant. Decision: deactivate (see T5). Deletion needs approval.
  - `OpenRouter Model` "unreachable" = false positive (LangChain ai_languageModel sub-node).
- **FIX #2 (broken logic): Auto Reports hourly `Node 'Analyze Health' hasn't been executed` error.**
  Root cause: diamond merge — trigger fanned to 2 parallel branches both feeding Build Report, which
  references $('Analyze Health'); n8n fired Build Report before the health branch finished. Second
  latent bug: health-check error output (idx1) was wired NOWHERE → no report exactly when agent down.
  Fix: linearized the chain (missions → health → report) and wired BOTH health outputs (ok + error)
  into Analyze Health. Backup wf_auto_reports.json.bak-20260718-073946. Pending import+verify.
- **FIX #3 (reliability): orphaned-mission reaper** added to Queue Processor (runs every 60s).
  New nodes Reap Stale Missions + Recover Orphans branch off Get All Missions; reaps status in
  (Running|Processing) with no update >20min → Failed + explanatory last_error. Threshold > max
  920s http timeout so in-flight missions are never reaped. Backup .bak-20260718-074305. Will reap
  the 5 existing orphans on first tick after import. Pending import+verify.

### T4 — OpenRouter / AI reasoning: VERIFIED COMPLETE (no change needed)
- AI Reasoning Service architecture is sound: model resolution = caller override → `settings` table
  (/model) → default. NOT hardcoded. Satisfies mission's OpenRouter requirements.
- Internet reachable (OpenRouter models API 200; earlier ENOTFOUND was only n8n telemetry, not an outage).
- Default model `nvidia/nemotron-3-ultra-550b-a55b:free` EXISTS on OpenRouter (verified against live list).
- OpenRouter credential (ZyPqmPRreRRK1MFR) + Telegram credential are populated. /model setting persists.
- Did NOT decrypt/use the API key (credential-risk boundary). Live completion proof = operator /ask test.
- /ask factual unreliability = free-tier model quality, switchable via /model. Not a config bug.

### T5 — Tunnel config isolation (Cloudflare-ready): DONE + verified
- Created D:\n8n-native\tunnel.config.ps1 = SINGLE SOURCE OF TRUTH (provider, domain, public URL,
  local port, ngrok path) + a documented cloudflared migration recipe.
- Refactored start-n8n.ps1 (WEBHOOK_URL), start-ngrok.ps1 (domain/port/exe + provider guard that
  prints the cloudflared command when provider != ngrok), start-devos.ps1 (cosmetic URL) to dot-source it.
- Backups: *.bak-20260718-074634. VERIFIED: config loads, all 3 scripts parse OK, no hardcoded URL
  remains in active scripts. start-n8n.ps1 exercised live on the n8n restart below — worked.
- Cloudflare migration is now a one-file edit. Did NOT implement cloudflared (mission said not to).

### T6 — CRITICAL operational finding + safe workflow-apply procedure
- **INCIDENT: running the n8n CLI (import:workflow) against the LIVE DB crashed n8n.** The CLI's
  second SQLite connection starved n8n's single-writer pool → 3 failed DB pings → ConnectionIsNotSetError
  in Insights module init → n8n `exitWithCrash`. This 57MB DB's sqlite-pooled driver is slow to connect
  (log: "connection recovered after 28390ms"), which widened the window. No data lost (import never committed).
- n8n 2.30 runs active workflows directly from `workflow_entity` (workflow_published_version has 0 rows),
  so no separate "publish" step is needed for these workflows — active state lives in workflow_entity.active.
- **SAFE-APPLY PROCEDURE (proven this session, now the standard):**
  1. Stop ONLY n8n (leave ngrok+agent). Confirm no n8n node proc. 2. Checkpoint WAL + cold DB backup.
  3. `import:workflow --input=<file>` run in BACKGROUND (it does ~30s DB init then may not self-exit);
     poll the DB read-only for the committed change instead of trusting a fixed timeout.
  4. import DEACTIVATES the workflow → re-activate: `update:workflow --id=<id> --active=true` (poll active=1).
  5. Checkpoint WAL again. 6. Start n8n via start-n8n.ps1; confirm healthz + activation in log.
  (N8N_USER_FOLDER='D:\n8n-native\data' MUST be set for every CLI call or it hits the corrupt default ~/.n8n.)
- Cold DB backup taken pre-apply: data/.n8n/db-backups/database.sqlite.bak-20260718-075352 (57.7MB, quick_check ok).

### APPLIED + VERIFIED
- FIX #2 (Auto Reports): imported, re-activated, n8n re-loaded it (activation logged 02:02Z, no crash).
  Structurally verified (linear chain; both health outputs wired). Live report confirmation due at next
  3-hour trigger. The hourly "Analyze Health hasn't been executed" error can no longer occur.
- FIX #3 (Reaper): imported, re-activated. **VERIFIED END-TO-END on live data**: the 5 orphaned Running
  missions were reaped to Failed at 02:03:33Z on the reaper's first ticks, each with last_error
  "Auto-recovered by reaper: stuck in 'Running' ... >20min (crash/restart orphan)." Running count 5 -> 0.
- Post-restart health: 5678/4040/7477 UP, n8n healthz ok, 6/6 runners, ~1.8GB free RAM.

### DEFERRED / DOCUMENTED (not done — reason)
- execution_manager_001: dead (no trigger, active=true) → recommend deactivate/delete; needs an n8n stop
  (can't run CLI while n8n live) + deletion needs approval. Harmless as-is (never fires).
- 3 Pending Approval incl `rm -rf testfolder` (M-615483): inert (need Telegram approval to arm) →
  recommend rejecting via Telegram. Not auto-touched (queue is the operator's; needs a live DB write).
- Direct DB write to apply workflows was BLOCKED by the safety classifier (correct) → used supported CLI.
- codex runner: still no backend (blocked on operator `codex login`).

---

## v2.1 — Operator Platform build (n8n public API, key-based; NO more CLI/stop cycles)

**Unlock:** operator created an n8n API key (saved to D:\n8n-native\.n8n-api-key, gitignore it; rotate
after session — it was pasted in chat). Public API exposes workflows + data-tables. Editing loop is now
GET → modify JSON → PUT /api/v1/workflows/{id} → operator tests via Telegram. No DB contention, no
crash. This is the standard editing method from here on.

**CORRECTION (2026-07-18 17:45 UTC+6):** an earlier entry here claimed the PUT needs
`?publishIfActive=true`. **That query parameter does not exist** — n8n returns
`HTTP 400 Unknown query parameter 'publishIfActive'`. The openapi spec (openapi.yml, PUT /workflows/{id})
states: *"If the workflow is published, the updated version will be automatically re-published."*
So a plain `PUT` is correct and preserves active=true on its own. Verified: plain PUT returned 200 with
`active: true`.

### Existing issues status
- execution_manager_001: already active=0 at RUNTIME (file said true; runtime is truth). RESOLVED (inert).
  Deletion optional, needs approval.
- Pending-approval cleanup (incl rm -rf testfolder M-615483): still pending; will be handled by the new
  /abort lifecycle command (operator-driven) rather than a direct DB write.

### #1 Telegram Operator Console — IN PROGRESS
- **/runners** (new): real Runner Dashboard from Host Agent /runners (6/6, versions). Replaces the STALE
  /testrunners handler which faked "check locally" and never called /runners. VERIFIED via Telegram by operator.
- **/missions /history /logs** (new): read the missions data table. /missions=active/queued process list;
  /history=terminal missions w/ durations; /logs=recent last_error entries. PUT ok (67 nodes, active).
  Backups: pre-edit live workflow saved (scratchpad wf_main_live.json / wf_main_cur.json) before each PUT.
- Pattern: each command = Switch rule (== $('Mission Builder').command) + handler head that outputs
  {...mission, response} → shared tail (Compute Duration & Status → Update Mission Row → Build Final
  Message → Send). Switch fallback "extra" kept LAST after each add.
- Batch 2a: **/pause + /resume** (whole-queue). Added a `queue_paused` row to the settings data table
  (via API) and a gate in the Queue Processor: Every Minute → Get Pause Flag → Queue Paused? →(false)→
  Get All Missions. **GATE VERIFIED end-to-end by inspecting executions**: paused=true → ticks #1421/1422
  stop at Queue Paused? (never reach Get All Missions); paused=false → #1423/1424 flow normally. wf_main
  71 nodes, wf_qp 17 nodes, both active, healthy. Operator to confirm the Telegram /pause /resume flip.
- Batch 2b: **/retry + /abort** (writes to missions table). Each: Get missions → Prepare (validate target
  from arguments; guard: no-arg usage / not-found / wrong-state) → IF proceed=='yes' → Apply update
  (retry: →Queued, retry_count 0, clear error; abort: →Cancelled) → reply; else → reply straight.
  wf_main 81 nodes, active, healthy. /abort M-615483 will also clear the stale rm -rf Pending Approval
  (resolves that existing-issue operator-side).
- API data-table row ops learned: insert POST /rows, update PATCH /rows/update, upsert POST /rows/upsert;
  filter shape {type:'and',filters:[{columnName,condition:'eq',value}]}, data:{col:val}.
- #1 Telegram Console command set COMPLETE (pending operator Telegram confirmation of writes):
  /runners /missions /history /logs /pause /resume /retry /abort added; all read/write REAL data.
  ALL FOUR write/control commands (/pause /resume /retry /abort) confirmed working via Telegram by operator.

### #2 Generalized Operator Dialog framework — IN PROGRESS (pending Telegram confirm)
- **Discovery:** the callback mechanism was already reusable — Authentication & Basic Parser treats a
  button tap's callback_data EXACTLY like a typed command (command=first token, args=rest), so any button
  whose callback_data is a valid command routes back through the Switch. Buttons render from generic
  b1..b6_text/_data on the item. Only Build Final Message was hardcoded to fetch buttons from
  Resolve Model Action.
- **Generalized Build Final Message** (additive, back-compat): if the flowing item has show_buttons:true,
  use its b1..b6; else fall back to Resolve Model Action (so /model still works). Now ANY handler can
  raise an inline dialog.
- **First consumer /provider** (also fills a missing #1 command): `/provider` shows a 6-button picker
  (Anthropic/OpenAI/OpenRouter/AWS Bedrock/Gemini/Local, current marked ✅); tapping sends
  `/provider set <name>` which routes back and upserts settings.key=provider. Seeded provider=Anthropic.
  wf_main 86 nodes, active, healthy. Operator verifying.
- Known limit: Send Model Picker renders a fixed 6 rows → dialogs currently support exactly ≤6 options
  (empties padded to ' '/ '/help'). Dynamic button count = future enhancement.
- Convention documented for reuse: handler sets show_buttons:true + bN_text/bN_data (bN_data = a command).


### Session restart — 2026-07-18 ~17:35 UTC+6
Machine was rebooted; nothing was running (n8n, ngrok, Host Agent all down). Recovered with the canonical
`D:\n8n-native\start-devos.ps1`. All 7 workflows activated, tunnel live at the reserved ngrok domain,
`/healthz` 200. **Host Agent /runners returned 6/6 UP** — the per-runner probe-timeout fix from earlier
today survives a cold boot (claude_code no longer false-DEADs). Only log errors are the known-benign
MCP-registry Strapi timeout at boot.

### #3 + #4 Provider & Model Registries — DEPLOYED (pending operator Telegram verification)
- Created two Data Tables **via the public API** (no DB writes, no CLI, no restart):
  - `provider_registry` id `eTK9E1lUrjtiS5sn` — provider, status, auth, health, latency_ms, models,
    limits, usage_count, cost_usd, priority, fallback_order, notes, last_checked (6 rows)
  - `model_registry` id `eOBbwXXTVn0hyfuu` — model_id, display_name, provider, context_window, reasoning,
    cost_in, cost_out, availability, health, priority, recommended_use, notes, last_checked (9 rows)
  - Create endpoint: `POST /api/v1/data-tables` body `{name, columns:[{name,type}]}`; types string/number.
- **Seed data honesty rule applied.** Context windows and prices for the 6 OpenRouter models were read
  PROGRAMMATICALLY from the live public catalogue (https://openrouter.ai/api/v1/models) by the seed
  script — not hand-typed. cost_in/cost_out are USD per 1M tokens (pricing.prompt * 1e6).
  The 3 CLI-backed models (claude-code-cli, codex-cli, cline-cli) have NO catalogue, so context/cost are
  stored as 0 **and both the notes column and the /models output state explicitly that 0 means UNKNOWN,
  not zero/free.** Nothing was invented to fill a column.
- Provider status reflects VERIFIED reality, not aspiration:
  Anthropic enabled/configured (claude_code 2.1.214 UP) · OpenRouter enabled/configured (free tier only,
  account has no credit) · **OpenAI disabled/auth:missing — codex-cli 0.144.5 answers --version but has
  no backend session; the `codex login` blocker is now recorded in the registry itself** ·
  AWS Bedrock / Gemini disabled placeholders · Local disabled (cline UP but no local model server).
- **/provider repointed to the registry.** Chain is now
  `Get Current Provider → Get Provider Registry → Resolve Provider Action`. The hardcoded 6-provider
  array is GONE; providers are read from the table, sorted by `priority` (= intended fallback order), and
  a `set` to a non-`enabled` provider is REFUSED with the reason from its notes column.
  **Adding/retiring a provider is now one table row — no workflow change.**
- **New /models command** — `Get Model Registry → Format Models List → Compute Duration & Status`.
  Shows health dot, provider, context, cost, availability, recommended use; `/models <provider>` filters.
- wf_main_v2 `4X4WuF59NTK2rtqd`: 86 → **89 nodes**, 30 Switch rules, 31 outputs, fallback still LAST,
  `active: true`, no post-deploy errors. Pre-edit restore point kept in scratchpad (wf_main_restore_*.json).
- **NOT yet verified end-to-end:** no re-activation line appears in the log after the PUT, so only an
  operator Telegram test proves the new version is the one executing. Test set requested:
  `/models`, `/models openrouter`, `/provider` + tap OpenAI (must refuse) + tap OpenRouter (must succeed).

### #3 + #4 VERIFIED by operator via Telegram (2026-07-18 ~17:55 UTC+6)
Operator confirmed /models, /models <provider> and the /provider registry picker all work
("working, i made mistake in command, later i recovered"). Registries are live and authoritative.

### #5 Runner Dashboard — DEPLOYED (pending operator Telegram verification)

**Problem found first:** the Host Agent had no telemetry to dashboard at all. agent.log was flat text
whose RESULT line recorded only `mission=<id> exit=<code>` — it did not even record WHICH RUNNER ran,
so "how often does claude_code fail?" was unanswerable without joining back to the REQUEST line.

**Host Agent changes** (agent.js, backup agent.js.bak-20260718-175836):
- Per-runner counters: runs, ok, fail, timeouts, total_ms, last_ms, last_exit, last_mission,
  last_run_at, last_ok_at, last_fail_at, last_error, last_probe_ms, last_probe_at, last_available.
- **Persisted to runner-stats.json** — the agent is restarted often (it IS the kill switch), so
  in-memory counters would zero on every restart and the dashboard would look healthy right after an
  incident. Written atomically (tmp + rename) so a crash mid-write cannot corrupt it; a corrupt/missing
  file starts clean rather than crashing the agent (telemetry must never take execution down).
- `/runners` now times each probe individually -> real latency per runner.
- RESULT log line now carries type + duration + KILLED(timeout); /execute response gained
  durationMs and timedOut.
- **New route `GET /stats`** — cheap counter read, spawns nothing (unlike /runners which spawns 6
  processes), so a dashboard can poll it freely.

**Verified on the agent, with evidence:**
- Probe latency spread is real and justifies the per-runner timeouts: git 157ms, codex 109ms,
  node 174ms, powershell 262ms, claude_code 579ms (warm; was ~9s cold), **cline 7095ms**.
- Counters correct: a success run and a deliberate `exit 3` run produced runs=2 ok=1 fail=1
  avg=219ms success_rate=50%.
- **Persistence proven across a restart**: after killing and relaunching the agent, /stats showed
  agent_uptime_ms=16006 (a genuinely new process) while powershell counters still read runs=2 ok=1 fail=1.
- Synthetic test counters were then DELETED (runner-stats.json removed, agent restarted clean) so the
  dashboard shows only real traffic. Current counters legitimately start from zero.

**PROCESS MISTAKE WORTH RECORDING:** the first restart attempt used
`Get-CimInstance Win32_Process | Where CommandLine -match 'host-agent'` — but the agent's command line
is `node agent.js` (the path only appears as its working directory), so the filter matched NOTHING,
the old process was never killed, and the replacement died instantly of EADDRINUSE behind
`-WindowStyle Hidden`. The OLD code kept serving and briefly looked like a successful deploy.
**Caught by probing `GET /stats` and getting the old 404 text back.** Lesson: after restarting the
agent, always prove which build is live by calling a route that only the new build has — never infer
it from "the port is listening". Correct method: resolve the PID from
`Get-NetTCPConnection -LocalPort 7477 -State Listen` and kill that.

**n8n changes** (wf_main_v2 89 -> **91 nodes**, active, healthz ok):
- New chain: `Check Runners -> Check Runner Stats -> Get Missions For Runners -> Format Runners Dashboard`.
  Check Runners keeps BOTH outputs wired so an agent outage still reaches the formatter and is reported
  honestly instead of producing an empty message. Check Runner Stats is onError:continueRegularOutput —
  losing telemetry must not hide liveness.
- Dashboard now shows: availability + version, probe latency, runs/success-rate/avg duration/timeouts,
  last run time + mission, last error, current activity (running missions), queue depth
  (queued/running/awaiting approval), today's mission counts, and capabilities.
- **First use of the UTC+6 display standard**: helper converts stored UTC to
  `HH:MM:SS, Ddd, Dth Mon, YYYY` (Asia/Dhaka) at the display edge only; "today" is bucketed on UTC+6
  day boundaries, not UTC. To be rolled out to the other commands next.

### #5 VERIFIED by operator (/runners working). /testrun was reported FAILED — root-caused and fixed.

`/testrun` was broken in **five independent pre-existing ways** (execution 1507, NodeApiError from the
Host Agent: `Unknown type "undefined"`):

1. **`sendBody` was absent entirely** — n8n sent NO body. The `bodyParameters` block was inert
   decoration. The agent parsed `{}`, saw `type === undefined`, answered 400.
2. **Wrong payload contract** — it sent `{runner, command}`; the agent's contract is
   `{mission_id, type, script}`. It could never have worked even with a body.
3. **No `onError`** — the 400 aborted the chain before the shared tail, orphaning the mission in
   `Running` (M-577128).
4. **The reply text lied** — "Test Run Started … Use /queue to monitor". /testrun runs synchronously
   and never enters the queue.
5. **`Format Test Result` bypassed the shared tail** and fed `Send Reply` directly. Send Reply renders
   `{{ $json.final_message }}`, which ONLY `Build Final Message` sets — so even a fully SUCCESSFUL test
   would have sent a Telegram body of literally `undefined`, and the mission row was never updated.
   This, not the 400, is the real reason the row hung in `Running`.

Fixes: sendBody + correct jsonBody contract, onError:continueErrorOutput with the error output wired to
the formatter, honest reply text, and `Format Test Result -> Compute Duration & Status` (the shared
tail). Verified the tail preserves any non-"Running" status, so a failed test persists as Failed rather
than being flipped to Completed. The formatter now reports exit code, duration, stdout/stderr or the
agent's actual rejection message instead of the old bland "No output".
**VERIFIED by operator via Telegram: /testrun now returns SUCCESS.**

### FIX (pre-existing, found while checking mission rows): Update Mission Row persisted only `status`
Every mission in the table had `duration_ms=null`, `completed_at=null`, `result=''` — including
successful ones — because `Update Mission Row` mapped exactly one column, `status`. The duration was
computed by `Compute Duration & Status` and then thrown away. #7 Mission History is built on precisely
these fields, so this was fixed first: the node now maps status + duration_ms + completed_at + result
(response truncated to 500 chars), with a matching 4-column schema, and `onError:continueRegularOutput`
so a telemetry write can never abort a command that already did its work.
NOTE: rows created BEFORE this fix keep their nulls — history is only complete from 2026-07-18 18:20 UTC+6.

### #6 Mission Templates — DEPLOYED (pending operator Telegram verification)
- New Data Table `mission_templates` id `sZZ2mwrTE3GPnMNu` (12 cols), 6 seeded templates.
- Template `args` follow the Queue Processor's REAL runner-prefix convention, verified by reading
  `Prepare Execution Request`: `git:` / `node:` / `claude:` / `ps:` / bare = powershell. A template that
  ignored this would silently execute as a powershell script.
- Seeded: repo-status (git:status), repo-log, disk-space, host-snapshot, list-projects (all read-only)
  and audit-repo (claude_code). **audit-repo is included deliberately as the powerful case** — its notes
  column records that claude_code runs with `--dangerously-skip-permissions` (D-011) and therefore CAN
  edit files regardless of a prompt asking it not to.
- **SAFETY: templates cannot bypass approval.** `Create Mission From Template` inserts with
  status `Queued`, never `Approved`. Verified from `Pick Next Eligible Mission` that `Queued` still
  passes `Classify Before Execute -> Apply Gate -> Needs Approval?` (the Decision Engine), while
  `Approved` is what bypasses the gate. This is asserted in the build script's validation.
- `/templates` lists (buttons run a template), `/templates <id>` shows detail + a Run button,
  `/templates run <id>` queues it. Usage counters and last_used_at are bumped on each run.
- wf_main_v2 91 -> **97 nodes**, 31 rules, active, healthz ok.

### INCIDENT: duplicate approval prompts + missions re-executing every minute (FOUND & FIXED)

Operator reported: "sometimes it's asking for same approval twice… asking for approval for a mission
which is not enlisted in /missions". Both traced to ONE root cause plus one separate safety hole.

**Evidence:** M-180719 was approved FOUR times (12:31–12:36) and re-executed on every 60s tick.
Executions 1570/1573 both show `Pick Next Eligible Mission -> picked M-180719 (Approved, pre=true)`
followed by a full `Call Host Agent -> Finalize Outcome -> Write Final Outcome -> Notify Outcome`.
The writes were landing correctly (Finalize produced status=Completed, duration=61052) — the row kept
returning to `Approved` because the operator kept tapping fresh prompts.

**ROOT CAUSE (duplicate prompts):** `Mark Processing -> Classify Before Execute` invoked the Decision
Engine on EVERY tick, *including for missions already approved* (`pre_approved === true`). The engine's
Level C branch is `Level C - Pause -> Request Approval`, a **Telegram send** — a side effect that fires
the instant the engine is invoked. `Apply Gate` does honour `pre_approved`, but only AFTER the prompt
has already gone out. Loop: approved mission -> tick -> engine re-prompts -> gate says pre_approved ->
executes -> operator taps the NEW prompt -> status flips back to `Approved` -> picked again next tick
-> **re-runs the command**. Forever.

**FIX (Queue Processor, 17 -> 18 nodes):** new `Pre-Approved?` IF straight after `Mark Processing`.
true -> `Prepare Execution Request` (execute directly, engine never invoked); false -> `Classify Before
Execute` (full gate, unchanged). The build script asserts the gate's block-path and pass-path are both
still intact, so this fix cannot silently weaken the gate.
**VERIFIED:** ticks 1583/1584 now run `... -> Pick Next Eligible Mission` and stop — `Decision Engine
invoked: false`, `Approval prompt path: false`, no mission re-picked, no re-execution.

**"mission not enlisted in /missions"** — M-792673 DID exist; by the time the operator looked it was
already `Completed`, and `/missions` deliberately lists only active statuses
(Processing/Running/Retrying/Pending Approval/Queued). So the ghost prompt was a *stale duplicate* from
the loop above, pointing at a mission that had already finished. Fixed by removing the duplicate at
source, plus the guard below.

**SEPARATE SAFETY HOLE FOUND while fixing it (worse than the noise):** `Resolve Approval` validated only
that the id *looked* like `M-\d+`. It never checked the mission's current status. So tapping ANY old
Approve button still sitting in the chat history flipped a Completed/Failed/Rejected mission back to
`Approved`, and the queue then **re-ran its command**. This chat history contains a live
`rm -rf testfolder` approval prompt (M-615483) — so this was a genuine re-execution hole, not cosmetic.
**FIX (wf_main 97 -> 99 nodes):** `/approve` and `/reject` now read the missions table first
(`Get Missions For Approval`) and only permit the transition OUT OF `Pending Approval`.
`Approval Valid?` routes a refusal to the reply formatter WITHOUT writing anything, and explains that
the mission already finished and what command a re-approval would have re-run.

### Reaper VERIFIED unattended (prediction held)
Earlier I predicted M-577128 (orphaned in `Running` by the /testrun bug) would be reaped at ~12:28:13Z.
It flipped at **12:28:23Z** to `Failed` with `last_error = "Auto-recovered by reaper: stuck in 'Running'
with no completion for >20min (crash/restart orphan)"`. The reaper works without intervention.

### #6 templates VERIFIED executing end-to-end with real output
M-180719 host-snapshot (dur 61052, returned real OS caption/boot time/free RAM), M-792673 disk-space
(dur 61269, real drive table), M-487048 repo-log (dur 844231, real commit hashes). The
Update-Mission-Row fix is confirmed live: duration_ms and result now persist for queue missions too.

### Approval fixes VERIFIED by operator (2026-07-18 ~18:47 UTC+6)
Operator approved M-609658 and rejected M-615483. Evidence of the fix, by contrast:
- **M-609658: ONE /approve (12:46:33) -> ONE execution -> Completed** (dur 540327ms, real directory
  listing in `result`). Before the fix, M-180719 took FOUR approvals and re-executed on every tick.
- **M-615483 (`rm -rf testfolder`) -> Rejected.** The long-standing destructive trap is closed.
- Exactly one /approve and one /reject issued since the fix, each producing exactly one outcome.
- Remaining: M-756795 + M-735427 (both `git:status`, stale from 16-17 Jul) still Pending Approval.
  Their last_error is `Decision Engine returned no verdict - blocked for safety` — the gate FAILING
  CLOSED when the reasoning service was unavailable. Correct behaviour, not a bug. Harmless; the
  operator can /reject them at any time.

### #7 Mission History — DEPLOYED (pending operator Telegram verification)
Single-node change (`Format History`, 99 nodes unchanged) — possible only because the
Update-Mission-Row fix now persists duration_ms/completed_at/result.
- `/history` — last 12 terminal missions with duration + UTC+6 completion time, plus a header line
  giving total count, completed count, success rate and average duration.
- `/history M-123456` — full detail: command+arguments, runner, project, priority, created/started/
  completed (all UTC+6), duration, retries, full output block and error block.
- `/history <text>` — free-text search across mission_id, command, arguments, result, last_error,
  status and project.
- Runner is DERIVED from the argument prefix exactly as `Prepare Execution Request` does it
  (git:/node:/claude:/ps:/bare) rather than guessed — the mission row does not store the runner.
- Rows predating today's persistence fix show "—" for duration and say so explicitly in the detail
  view instead of rendering a misleading 0.

**SCOPE HONESTY:** the v2.1 spec asked history to include "files changed / lessons / risks /
artifacts". Those are NOT implemented and are NOT derivable from what the executor currently records —
the Host Agent returns only exitCode/stdout/stderr, so nothing knows which files a mission touched.
Claiming them would mean inventing data. Capturing them requires the executor to diff the working tree
around a run (a real change to the execution path, not a formatter change). Deferred and recorded.

### #7 VERIFIED (5 /history executions 12:51-12:52, all success, 0 errors)

### #8 Session Memory — DEPLOYED (pending operator Telegram verification)
- New Data Table `mission_memory` id `2lJxAMAGBoU09r2m` (13 cols).
- Queue Processor 18 -> **20 nodes**: `Build Mission Memory` + `Save Mission Memory`.
- **DESIGN DECISION — deterministic, not AI-generated.** The obvious implementation asks the AI
  Reasoning Service to summarise each completed mission. Rejected: this OpenRouter account has NO
  CREDIT and the free tier is rate-limited (~20/min, ~50/day), so an AI-written memory would fail
  unpredictably and leave holes in the record exactly when the system is busiest — and those holes
  would be silent. Everything written is derived from data already in hand (status, duration, retries,
  stdout, stderr, argument prefix), so it cannot fail, cost anything, or be throttled. AI enrichment
  can be layered on later, but must never be the ONLY path to a memory row.
- Captures: summary line, runner (derived from the arg prefix as `Prepare Execution Request` does),
  outcome, duration, retries, first 6 output lines, project, and **lessons** — where lessons are only
  facts observable from the run: required approval, needed N retries, failure reason + a targeted hint
  for timeout / ENOENT / unreachable-agent, "completed but produced NO output", and ">5 minutes,
  consider a scheduled job". No speculation.
- **Wired as a PARALLEL BRANCH off `Write Final Outcome`, not in series.** `Notify Outcome` remains the
  first branch and still reads `$('Finalize Outcome')` directly, so a bug in the memory code can never
  cost the operator their completion message. Both memory nodes are onError:continueRegularOutput.
  The build script asserts Notify stays wired and first, and that the Pre-Approved gate fix survived.
- New `/memory` command (wf_main 99 -> **101 nodes**, 32 rules): list / `<mission_id>` detail /
  `<text>` search, all UTC+6. Empty-state message explains memory is only written for QUEUED missions
  (templates and /build), not direct commands like /status.
- NOTE: memory only exists from now on — nothing is backfilled for the 154 historical missions,
  because their stdout/stderr was never retained.

### #8 Session Memory VERIFIED live
First auto-written entry, with no intervention:
`MEM-985611 | M-868695 | Completed | git | dur 57305 | "git completed in 57.3s — On branch
feat/ai-os-foundation"`, key_output holding the real git status text, lessons correctly EMPTY (nothing
notable happened — the code does not manufacture a lesson to fill the field).

### #9 Project Registry — DEPLOYED (pending operator verification)
- New Data Table `project_registry` id `xrFX9V9BSmdman0I` (12 cols), 9 rows.
- **Seeded from a REAL filesystem + git scan** of the Host Agent allowedRoot (D:\AI\AI-OS\Products),
  not from imagination. file_count is an actual count to depth 3.
  Findings recorded as fact: DevelopmentOS has NO nested .git — it shares the `D:\AI\AI-OS` repo on
  branch `feat/ai-os-foundation` (which is why the git:status template reported that branch).
  TradingOS DOES have its own repo (master, 1279 files, last commit 2026-06-25 f1143c9).
  AI Trading Council (50 files) and LifeOS (26) have no repo of their own.
  **Five directories are genuinely EMPTY** (Automation/Business/Client Projects, Future Products,
  Sandbox) and are recorded as `placeholder` rather than dressed up as active projects.
- `/projects` lists active + placeholder; `/projects <id>` gives detail.
- **Mission counts are JOINED LIVE** from the missions table on the `project` column rather than stored
  as a counter — a stored counter drifts the moment anything writes a mission outside the registry.
  (All 164 existing missions carry project=DevelopmentOS.)

### #10 Cost Dashboard — DEPLOYED (pending operator verification)
- `/cost` reads provider_registry + model_registry + missions. wf_main 101 -> **108 nodes**, 34 rules.
- **THE HONEST DESIGN, deliberately.** It reports *metered* spend only, and every figure traces to a
  registry row — nothing is estimated. Where a provider does not expose per-token billing it says
  "not metered" instead of rendering $0.00, and the dashboard states explicitly:
  **"$0.00 does not mean this was free."** Claude Code is a subscription whose CLI exposes no token or
  cost data; OpenRouter is pinned to free models on an account with no credit. Real subscription cost
  is NOT visible to this system and the dashboard says so rather than implying the factory is free.
- What it CAN report truthfully: compute time actually spent — executed missions and total runtime,
  all-time and today (UTC+6), broken down by runner (derived from the arg prefix).
- Also lists any registered PAID model as "would incur cost if selected" — currently none, so nothing
  selectable can bill the account. Add a paid model to model_registry and it appears automatically.

### ⚠️ SELF-CAUGHT REGRESSION: #7 was silently reverted by a stale-cache deploy
While auditing which formatters still rendered raw UTC, `Format History` came back as the OLD 755-char
version — the #7 upgrade was GONE from the live workflow.

**Cause:** `apply_history.js` modified an in-memory copy of `wf_main_cur.json` and wrote only
`wf_main_put.json`. It never wrote back to `wf_main_cur.json`. The next build
(`build_memory_cmd.js`) then read that STALE `wf_main_cur.json` — which still contained the pre-#7
Format History — and PUT it, overwriting the upgrade.

**Worse, my verification was invalid.** I reported #7 "VERIFIED" because 5 /history executions returned
success. They succeeded because the OLD code still works fine. **Execution success proves the workflow
runs; it does NOT prove the new code is live.** This is the second time today the same class of error
appeared (the other: the Host Agent restart where EADDRINUSE left the old build serving while the port
looked healthy).

**PERMANENT RULE (now standard practice):**
1. ALWAYS re-fetch the workflow from the API immediately before building a change. Never trust a
   `wf_*_cur.json` left over from an earlier step.
2. AFTER every PUT, re-fetch from the SERVER and assert on the CONTENT (a marker string unique to the
   new code) — not on node counts, not on HTTP 200, not on executions succeeding.
Both steps were applied to the deploy below and are the reason it can be reported as verified.

### UTC+6 rollout completed + #7 restored (verified against the server)
Single deploy, 108 nodes unchanged. `Format History` restored to the full search/detail version, and
the shared `dhaka()` helper (canonical `00:00:00, Sat, 12th Aug, 2026`) rolled out to `/time`,
`/missions`, `/logs`, `/queue` alongside the ones that already had it (`/history`, `/memory`,
`/projects`, `/runners`, `/templates`).
- `/time` now renders the operator's exact canonical format instead of "HH:MM:SS | 18th July, 2026".
- `/missions` and `/queue` now show each mission's age ("12m ago") next to its UTC+6 timestamp, so a
  stuck mission is visible at a glance rather than requiring /history.
- `/logs` now timestamps each error.
**Post-deploy server verification:** history search+detail LIVE=true; `function dhaka` present in all
8 formatters. Verified by re-fetching from the API, not from the local build copy.
