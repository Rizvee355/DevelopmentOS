# DevelopmentOS — System State & Recovery Runbook

**Last updated:** 2026-07-18
**Purpose:** everything needed to run, diagnose and recover this system without re-investigating.
**No secrets are stored in this file** — only where they live.

---

## 0-A. v2.1 FEATURE FREEZE — 2026-07-18 (read this first)

**DevelopmentOS v2.1 is feature-complete. Development stops here; future work is maintenance.**

- **34 Telegram command routes**, all documented in `/help`. `/settings` is the central dashboard.
- **8 registries/tables**: missions, settings, provider_registry, model_registry, **runner_registry**,
  mission_templates, mission_memory, project_registry (+ ideas, checkpoints, scheduled_jobs).
- **Main workflow 114 nodes; Queue Processor 21 nodes.** *(Stale — see §0-A-3: 168 / 33 as of
  2026-07-25. Always re-fetch live counts; do not trust this number.)*
- **Routing ARCHITECTURE is built; routing BEHAVIOUR is not.** *(Stale — see §0-A-3: automatic
  provider fallback is real and live-verified as of D-018, 2026-07-25.)* Registries, central config
  and the full mission logging schema (`provider`, `model`, `selection_reason`, `fallback_events`,
  `tokens_in/out`, `cost_usd`) exist and are populated honestly.
- **Deploy method is the public API**, not the CLI. See §0-B.
- Backlog: `Future-Backlog.md`. Codex: `Codex-Login-Guide.md`. Verification: `REPORT-2026-07-18.md`.

### Two verification rules learned the hard way (do not skip)
1. **Re-fetch the workflow from the API immediately before building a change.** A build script that
   edits a stale local `wf_*_cur.json` and PUTs it will silently revert whatever was deployed in
   between. This happened and reverted a completed feature.
2. **After every deploy, re-fetch from the SERVER and assert on a marker string unique to the new
   code.** Never conclude "it's live" from HTTP 200, node counts, or executions succeeding —
   executions succeed happily on the OLD code.

The same class of error applies to the Host Agent: after restarting it, prove which build is live by
calling a route only the new build has. A replacement that dies of `EADDRINUSE` leaves the old process
serving while the port still looks healthy.

---

## 0-A-2. RELIABILITY MISSION — 2026-07-23 (read this too)

Adaptive per-command timeouts, Mission Heartbeats, and persistent execution
logging — built immediately after investigating and fixing the M-907183
incident (Telegram approval buttons silently failing to send; see
`architecture/decision-log.md` D-013 for the full decision record and
`DEVELOPMENTOS-RELIABILITY-REPORT.md` for the complete report).

- **Timeout is no longer one flat 900000ms for every AI runner.** It's now
  keyed by the Telegram command that created the mission —
  `execution/host-agent/config.json`'s new `timeoutPolicy` block
  (`/direct`=5min, `/review`=10, `/fix`=15, `/build`=45, `/refactor`=45,
  `/research`=60, everything else=15 default). Single source of truth; add a
  tier by editing only that JSON. `Call Host Agent`'s own client-side HTTP
  timeout was *also* raised (920000ms → 4200000ms) — it's a second,
  independent timeout on the n8n side that would otherwise silently sever
  any mission over ~15.3 minutes regardless of the new policy.
- **New workflow `DevOS - Mission Heartbeat`** (id `K8dzifQAnRp1Eyls`,
  active) polls the Host Agent's new `GET /missions/active` every minute and
  sends a Telegram progress update every ~2-3 minutes for any mission still
  `Processing` — stops automatically the moment a mission leaves that state,
  no extra bookkeeping. New `missions.last_heartbeat_at` column.
- **New `execution_logs` Data Table** (id `0tWiWVnOQ1Ppi7gw`) plus real
  per-execution log files under `execution/host-agent/logs/` (live-appended
  while the process runs) — see §4 for schema.
- **Host Agent gained an `ACTIVE` in-flight-mission registry** backing both
  the heartbeat endpoint and a new `POST /cancel` (kills a mission's
  process tree on demand — the same `killTree()` the timeout path already
  used, just triggered manually). No Telegram `/abort` command calls it yet
  — that's a distinct, not-yet-requested feature; the primitive is real and
  wired for when it is.

---

## 0-A-3. v0.4 — AUTOMATIC FALLBACK, APPROVAL/SCHEDULER FIXES, STABILIZATION — 2026-07-25 (read this too — §0-A/§0-A-2's routing and node-count claims below are superseded by this)

**Automatic provider fallback is now real, not aspirational.** §0-A's claim
that "the fallback chain [is] deliberately not implemented" is **no longer
true** as of D-018. The v0.3 execution-profile routing engine
(`execution_profiles`, `Select Execution Profile`/`Finalize Outcome` in the
Queue Processor) was already fully built and already worked — the actual
gap was that `Mission Builder` only ever granted `routing_mode='auto'`
(the flag that engages it) to the `ai:` text-prefix convenience, so an
ordinary `/build claude:`/`/build codex:` mission — the normal way
missions are submitted — never touched it and just retried the same
provider on failure, which is what produced the M-365147 incident. Fixed:
`claude:`/`codex:` now also get `routing_mode='auto'` plus a
`preferred_profile` pin so day-one behavior (which provider runs first)
is unchanged; only failure behavior changed (falls back instead of dying).
`git:`/`node:`/`ps:`/bare stay `manual` — no provider concept applies to
local runners. Live-verified against a **real, unforced** Claude Pro
session-limit failure that automatically recovered on `codemef-opus48`.
Decision record: `architecture/decision-log.md` D-018.

**Node counts are now 168 (Main) / 33 (Queue Processor) / 11 (Decision
Engine)** — §0-A's "114 / 21" and the 2026-07-23 reliability mission's
figures are both stale. Always re-fetch and count live; do not trust any
number in this file over the live API (§0-B rule 2 still applies).

**Also fixed this pass** (all live-tested, decision-log D-019 through
D-024 have full evidence — this is a summary, not the record):
- **Approval false positives** (D-019): `Classify Output` (Decision
  Engine) was matching bare English words (`format`, `restart`) in
  natural-language `claude:`/`codex:` mission text, not just literal
  shell syntax — "new **format**" and "Do NOT **Restart**" both
  incorrectly forced Level C approval. Narrowed `format` to require a
  real drive/disk target, added negation-awareness. Approval Rules 1/2/3
  themselves are untouched.
- **Telegram approval buttons** (D-021): buttons already worked
  (approve/reject, idempotent); added message-edit-on-resolution (buttons
  now visibly disable after use) and `rejection_reason` capture (two new
  `missions` columns: `approval_message_id`, `rejection_reason`).
- **`/schedule` time parser** (D-020): added decimal-hour support
  (`1.5h`/`1.8h`/`2.25h`/`3.5h`/`0.5h`, rounded to exact minutes).
  `90m`/`120m`/`56m`/`23m` already worked.
- **`/profile <action> <nonexistent-name>` silent failure** (D-022): a
  zero-item Data Table lookup made n8n skip the entire downstream chain —
  including reply-sending and mission-finalizing — silently. Fixed with
  `alwaysOutputData:true` + a placeholder-aware row filter. Covers
  `priority`/`edit`/`enable`/`disable`/`remove`.
- **`/scheduled` list overflow** (D-022): truncates the pending list to a
  safe character budget instead of erroring with Telegram's `400 message
  is too long` past ~20 rows. Small lists unaffected.
- **Command-handler orphans** (D-023): `Reap Stale Missions` now uses a
  2-minute recovery window for missions that never entered the queue
  (`queued_at` null — `/profile`, `/provider`, `/help`, ...), instead of
  the 20-minute window sized for genuine in-flight AI executions. The
  20-minute path and all real-execution recovery/fail logic are
  unchanged.
- **`provider_registry` health never refreshes** (D-024) — investigated,
  **not a bug**. No code path anywhere writes `provider_registry.health`/
  `last_checked`; `/provider test` explicitly reads and displays the
  stale stored value rather than probing and saving a fresh one (its own
  reply says `"no automated per-vendor check wired yet"`). This is a
  disclosed, incomplete stub — same category as `/profile test` — not a
  broken scheduled job. `execution_profiles.health` (the v0.3 fallback
  system) is unrelated and does update live off real mission attempts;
  do not confuse the two tables.

Full reports: `OPERATIONAL-AUDIT-REPORT-2026-07-25.md` (findings) and
decision-log D-018–D-024 (fixes, each with live-test evidence).

---

## 0-B. Workflow deploy procedure — PUBLIC API (supersedes the CLI procedure in §0-C)

```
GET  /api/v1/workflows/{id}        # re-fetch FIRST, always
     modify JSON locally
PUT  /api/v1/workflows/{id}        # active workflows auto-republish
GET  /api/v1/workflows/{id}        # verify CONTENT, not status code
```
Key: `D:\n8n-native\.n8n-api-key` (header `X-N8N-API-KEY`). Zero downtime, no DB contention,
no stop/start cycle. **`?publishIfActive=true` does not exist** — it returns
`400 Unknown query parameter`. A published workflow re-publishes automatically on update.

**KEY ROTATED 2026-07-19.** The original key was exposed in a chat transcript and has been
**revoked** (confirmed: it now returns `401`). A replacement was issued and written to the same file;
verified working. Two things to know:
- **The running system does NOT depend on this key.** n8n executes active workflows from its own
  database, so Telegram keeps working even with no valid key. The key is for *management* only —
  deploying workflow changes, reading/writing data tables via the API.
- **If API calls suddenly return `401`, the key was rotated or expired — not the system breaking.**
  Issue a new one in the n8n UI (Settings → API) and overwrite the file (no trailing newline).
  Never paste it into a chat or terminal transcript; write it straight to the file.

Data-table row ops: insert `POST /rows` (**body `data` must be an ARRAY**), update **PATCH**
`/rows/update`, upsert `POST /rows/upsert`, delete `DELETE /rows/delete`.
Filter shape: `{type:'and',filters:[{columnName,condition:'eq',value}]}`.
Create a table: `POST /data-tables {name, columns:[{name,type}]}` (string/number/boolean/date).
Add a column: `POST /data-tables/{id}/columns {name,type}`.

**Switch nodes:** `fallbackOutput:"extra"` is always the LAST output. When adding a rule, pop the
fallback connection, push the new route, then push the fallback back — otherwise `Unknown Command`
stops being last and routing breaks.

---

## 0-C. 2026-07-18 stabilization changes

- **Runner probe timeout fixed** (agent.js): claude_code was falsely reported DEAD because
  `claude --version` cold-starts in ~9s vs a flat 10s probe. Now per-runner (native 10s;
  claude_code/cline/codex 30s). `/runners` = 6/6.
- **Orphaned-mission reaper** added to the Queue Processor: any mission stuck in `Running`/`Processing`
  with no update for >20 min is auto-recovered to `Failed`. Fixes "missions disappear after a crash".
  Verified live (recovered 5 stranded missions).
- **Auto Reports fixed**: was throwing `Node 'Analyze Health' hasn't been executed` every 3h (parallel
  diamond merge). Now linear; both host-agent health outputs (ok + error) wired so a report is still
  sent when the agent is down.
- **Tunnel config isolated** → `D:\n8n-native\tunnel.config.ps1` is the SINGLE source of truth for the
  public URL. Cloudflare migration = edit that one file. start-n8n/ngrok/devos now source it.
- **DO NOT run the n8n CLI (import/update/execute:workflow) while n8n is running** — the second SQLite
  connection starves n8n's single-writer pool and **crashes n8n**. Safe procedure below.

### Safe workflow-apply procedure (n8n 2.30 runs from `workflow_entity`; publish tables unused)
1. Stop ONLY n8n (keep ngrok + agent). Confirm no n8n node process.
2. Checkpoint WAL + cold DB backup (`data/.n8n/db-backups/`).
3. `N8N_USER_FOLDER='D:\n8n-native\data' node <n8n> import:workflow --input=<file>` — run in BACKGROUND;
   poll the DB read-only for the committed change (the CLI does a ~30s DB init and may not self-exit).
4. import DEACTIVATES the workflow → `update:workflow --id=<id> --active=true` (poll for active=1).
5. Checkpoint WAL again → start n8n via `start-n8n.ps1` → confirm healthz + activation in log.
   `N8N_USER_FOLDER` MUST be set on every CLI call or it hits the corrupt default `~/.n8n`.

---

## 1. START / STOP  (startup is MANUAL by choice)

```powershell
& 'D:\n8n-native\start-devos.ps1'    # Host Agent + ngrok + n8n, hidden, skips what's already up
& 'D:\n8n-native\stop-devos.ps1'     # stops all + CHECKPOINTS THE WAL
```

**Always stop with `stop-devos.ps1`. Do not just kill the processes.**
A hard kill leaves a ~4 MB SQLite WAL. On next start n8n must replay it, which takes
longer than its own database ping timeout → it crashes → the WAL survives → it
**crash-loops forever**. This happened on 2026-07-17 and required manual repair.
`stop-devos.ps1` checkpoints the WAL and prevents it.

n8n needs **~60–90 s after start** before Telegram works (workflow activation).
`/healthz` returns 200 *long before* workflows are active — that is not "ready".

**Auto-start (changed 2026-09-26, operator-approved):** scheduled tasks `DevOS-n8n` / `DevOS-ngrok`
are **Enabled** (logon trigger for LOVE\HP, existing configuration unchanged). At login they run
`run-n8n-hidden.vbs` / `run-ngrok-hidden.vbs` -> `start-n8n.ps1` / `start-ngrok.ps1` (both refuse a second
instance). The Host Agent still has no task of its own: once n8n is listening, `DevOS-HostAgent-Watchdog`
(every 5 min) relaunches it, so the full stack is up ~5–10 min after login. Verified 2026-09-26 23:37–23:48Z
via Start-ScheduledTask after a controlled stop; re-triggering all three tasks created no duplicates.
Disable again (one name per call): `Disable-ScheduledTask -TaskName DevOS-n8n; Disable-ScheduledTask -TaskName DevOS-ngrok`.

---

## 2. CANONICAL LAYOUT — the single most important section

| Thing | Path / value |
|---|---|
| **Canonical database** | `D:\n8n-native\data\.n8n\database.sqlite` |
| **Encryption key** | `D:\n8n-native\data\.n8n\config` — **must always travel with the DB** |
| **n8n user folder** | `D:\n8n-native\data` (n8n appends `.n8n`) |
| **n8n version** | 2.30.4, npm global at `D:\NodeJS\npm-global` |
| **Logs** | `D:\n8n-native\logs\n8n.log` — **timestamps are UTC** (local = UTC+6) |
| **ngrok** | `D:\NodeJS\ngrok\ngrok.exe`, token in `%LOCALAPPDATA%\ngrok\ngrok.yml` |
| **Public URL** | `https://lint-recovery-daringly.ngrok-free.dev` (reserved, stable) |
| **Host Agent** | `DevelopmentOS\execution\host-agent\agent.js`, port 7477, token in its `config.json` |
| **Python** | `D:\Python\python.exe` (has sqlite3 built in; no sqlite3.exe on this box) |

**THE RULE: never run a bare `n8n start`.** With no `N8N_USER_FOLDER` it falls back to
`C:\Users\HP\.n8n` — see §3. Always launch via `start-devos.ps1` / `start-n8n.ps1`,
which pin the path and refuse to start without the DB + key.

### Ports
| Port | Component |
|---|---|
| 5678 | n8n |
| 5679 | n8n task broker |
| 4040 | ngrok inspector (`http://127.0.0.1:4040`) |
| 7477 | Host Agent |

---

## 3. THE 2026-07-16 INCIDENT — root cause (do not undo this)

`SQLITE_CORRUPT: database disk image is malformed`

**Cause:** no `N8N_USER_FOLDER` was set, so `n8n start` silently used its default
`C:\Users\HP\.n8n`, which contained:
1. a **physically corrupt** database — corruption is in the main file itself, proven by
   checking a pristine copy **with the WAL withheld** (101 B-tree errors). NOT runtime, NOT WAL.
2. a hand-written `config` whose encryption key matched **none** of its own credentials.

Every execution errored (25 consecutive). After recovery, the same workflows at the same
execution IDs all succeeded.

**`C:\Users\HP\.n8n.corrupt-2026-07-16` — DO NOT DELETE.**
Corrupt and superseded, **but its `config` holds the only key that can decrypt**
`migration-exports\*.jsonl` (CryptoJS `Salted__` blobs = the v1 archive).

**Third lineage:** the old Docker `n8n_data` volume — 207 migrations (older schema),
different IDs, 68 v1-era missions (13–14 Jul) vs native's (15 Jul+). Disjoint dates =
**archive, not lost work**. Do not merge (cross-schema import into the only clean DB).

---

## 4. WHAT EXISTS

### Workflows
| ID | Name | Active |
|---|---|---|
| `4X4WuF59NTK2rtqd` | DevelopmentOS v2 - Final (Telegram entrypoint, **168 nodes** as of 2026-07-25, 36 routes) | ✅ |
| `aiReasoningSvc001` | DevOS - AI Reasoning Service (sub-workflow) | ✅ |
| `decision_engine_001` | DevOS - Decision Engine | ✅ |
| `5tciQaZn57gBfGzT` | DevOS - Queue Processor (**33 nodes** as of 2026-07-25 — THE EXECUTOR) | ✅ |
| `GyKBCiJ55I5WRCv3` | DevOS - Job Scheduler | ✅ |
| `46XH9LVBikCVx8Pf` | DevOS - Error Handler | ✅ |
| `auto_reports_001` | DevOS - Automatic Engineering Reports | ✅ |
| `K8dzifQAnRp1Eyls` | DevOS - Mission Heartbeat (2026-07-23, 7 nodes) | ✅ |
| `devos_setup_001` | DevOS - Setup Utilities (creates Data Tables) | ❌ (on demand) |

**9 workflows total, 8 active.** `execution_manager_001` was **DELETED 2026-07-19** — it had no
trigger (could never fire), was referenced by zero active workflows, and was fully superseded by the
Queue Processor. Its definition is archived at
`archive\wf_execution_manager_ARCHIVED-20260718.json` if the logic is ever needed.
**Do not recreate it.** The Queue Processor is the one and only executor.

**Sub-workflows must be ACTIVE to be callable** — otherwise the caller dies with
`"Workflow is not active and cannot be executed"`.

### Data Tables (13 — all created; none missing)
| ID | Name | Purpose |
|---|---|---|
| `2EOhTup2Imyr7hp3` | missions | mission lifecycle + results (gained `last_heartbeat_at` 2026-07-23) |
| `3laanh1PVOWeCkbz` | **settings** | **central configuration** — `provider`, `model`, `queue_paused` |
| `eTK9E1lUrjtiS5sn` | **provider_registry** | status, auth, health, latency, limits, priority, fallback_order |
| `eOBbwXXTVn0hyfuu` | **model_registry** | provider, context window, cost in/out, availability, priority |
| `TmNylt2qBFQ9hOTY` | **runner_registry** | runner, type, status, health, capabilities, priority, fallback_order |
| `sZZ2mwrTE3GPnMNu` | **mission_templates** | reusable missions (`/templates`) |
| `2lJxAMAGBoU09r2m` | **mission_memory** | session memory + **routing logging schema** |
| `xrFX9V9BSmdman0I` | **project_registry** | real filesystem/git scan of allowedRoot |
| `ZmRZgKOcHJ7iMyeI` | **execution_profiles** | v0.3 provider-routing tiers (2026-07-21) |
| `0tWiWVnOQ1Ppi7gw` | **execution_logs** | per-execution record (2026-07-23) — mission_id, exec_id, command, type, profile, provider, model, cwd, started_at, finished_at, duration_ms, exit_code, timed_out, cancelled, log_file, stdout_tail, stderr_tail. Full stdout/stderr live in the paired file under `execution/host-agent/logs/`, not in this row. |
| `PQFt4UYuFbrXZamf` | ideas | `/idea` `/ideas` |
| `K053JYvfVxSc4Sh4` | checkpoints | `/checkpoint` `/checkpoints` |
| `wAN4Ngzg8RXb9ABM` | scheduled_jobs | `/jobs` |

`runner_availability`, `engineering_reports` were only ever needed by the obsolete
`execution_manager_001` and are **not required** — `runner_registry` + the Host Agent's `/stats`
supersede the first, and mission rows + `mission_memory` supersede the second.
`execution_logs` (above) is a **new, unrelated** table built 2026-07-23 for the Reliability
Mission — despite the similar name it has nothing to do with the old `execution_manager_001`.

**Registries are config, not code.** Adding a provider, model, runner or project is **one table row —
no workflow change.**

### Routing logging schema (`mission_memory`)
Written automatically when a queued mission reaches a terminal state:
`runner` · `provider` · `model` · `selection_reason` · `fallback_events` · `tokens_in` ·
`tokens_out` · `cost_usd` · `duration_ms` · `retries` · `summary` · `key_output` · `lessons`

Today `selection_reason` records the truth — *"static config — operator-set via /provider and /model;
automatic routing not implemented"* for AI runners, and *"n/a — local runner (git), no AI provider
involved"* for local ones. `provider`/`model` are read live from the `settings` table at execution
time, and are **empty for local runners** rather than filled with a misleading value.
`tokens_*`/`cost_usd` are `0` meaning **UNKNOWN / NOT METERED**, never "free".

### Credentials (values only in the DB, encrypted)
| ID | Name | Used by |
|---|---|---|
| `z3sPuhr2cXvsENuN` | Telegram account | trigger, replies, approval buttons |
| `ZyPqmPRreRRK1MFR` | OpenRouter account | AI Reasoning Service |
| `4rKTLCnetXR2Pgbk` | Host Agent Token | Host Agent HTTP calls |
| `ubopMKJcm2d4rLjW` | OpenAI account | **unused** — `/ask` now uses OpenRouter |

### Telegram
- **webhookId:** `ba4b7afc-784d-48ff-8c26-d4c960edd62a` (was `d5c7bbda-…` — see §6)
- Trigger `updates`: `["message", "callback_query"]`
- Authorised user ID: `1980231019` (hardcoded in `Authentication & Basic Parser`)
- **36 command routes** (34 + `/profiles`/`/profile` added 2026-07-23; all documented in
  `/help`; `Unknown Command` is the Switch fallback — confirmed already unwired/orphaned in
  the live workflow even before this change, not a regression):

| Group | Commands |
|---|---|
| Status & monitoring | `/status` `/health` `/queue` `/missions` `/history` `/logs` `/runners` `/report` `/cost` `/memory` `/time` |
| Running work | `/templates` `/testrun` `/testrunners` `/ask` `/build` (+ `/create` `/deploy` `/audit` queue missions) |
| Queue control | `/pause` `/resume` `/approve` `/reject` `/retry` `/abort` |
| Configuration | **`/settings`** `/provider` `/profiles` `/profile` `/model` `/models` `/projects` `/jobs` |
| Notes | `/idea` `/ideas` `/checkpoint` `/checkpoints` |
| Basics | `/start` `/ping` `/help` |

**`/provider` vs `/profile` (2026-07-23, `wf_main_v2.json`) — two tables, two commands, kept
deliberately separate.** `/provider` (pre-existing, NOT built this session) is vendor-level
against `provider_registry` (id `eTK9E1lUrjtiS5sn`): bare listing + inline picker, `set
<name>`, and newly-added `list`/`health`/`test` subcommands (`test` does a real Host Agent
`GET /health` reachability check plus reports stored per-vendor fields — it does not probe
each vendor's API individually, and **nothing ever writes those stored fields back** — see
D-024: `provider_registry.health`/`last_checked` have no refresh mechanism anywhere in the
codebase, confirmed by code review, not a bug — a disclosed incomplete stub, same as `/profile
test`). `/profile` (new this session) is launch-profile-level
against `execution_profiles` (id `ZmRZgKOcHJ7iMyeI` — the same table "DevOS - Queue
Processor" already reads for its live, fully dynamic mission routing): `/profiles` to list,
`/profile add|edit|remove|enable|disable|priority|test`, all collapsed into a SINGLE Switch
rule matching `command === "/profile"` (an internal `Parse Profile Command` node reads the
subcommand, an internal `Profile Action Switch` routes to the handler) — because
`Authentication & Basic Parser` splits raw text at the first space only, so a two-word match
like `command === "/profile add"` can never fire on this parser. All `/profile` CRUD is a
**direct n8n Data Table operation** (same pattern as missions/ideas/checkpoints) — **not**
calls to the Host Agent's HTTP API, which only implements `GET /profiles` (read-only; no CRUD
endpoints exist despite `host-endpoint-registry.md` speccing them). `/profile test` is an
**honest stub** (no per-profile connectivity-test endpoint exists anywhere to call). Known
gaps, not bugs: `provider` is not a unique name on `execution_profiles` (ambiguous matches are
rejected with a count, not guessed) and `priority` uniqueness is not enforced. This session
initially built the `/profile` functionality under the `/provider` command name against
`execution_profiles`, not realizing the live workflow already had a working `/provider`
against `provider_registry` (the on-disk `wf_main_v2.json` had drifted ~6 days stale and was
missing 61 live nodes) — caught before deployment and corrected to the split described here.
Deployed live via GET→PUT→re-fetch verification (versionCounter 147→148, 135 nodes, zero
broken connection refs, zero JS syntax errors). Full behavior: `telegram/commands.md`;
decision record: `architecture/decision-log.md` D-015 (D-014 marked superseded, never
deployed).

**`/settings` is the central operator dashboard** — deliberately **read-only**. It shows active
provider/model/queue state, registry counts and the routing mode, with inline buttons that route to
the existing `/provider` `/model` `/pause` `/resume` `/runners` `/health` `/cost` commands. It does
**not** re-implement any setter, by design (avoids duplicate implementations).

**Inline-button dialogs are generic:** any handler can raise one by setting `show_buttons:true` plus
`b1..b6_text`/`b1..b6_data` on its output item, where each `bN_data` is a command string. A tap
arrives as `callback_data` and is parsed exactly like a typed command, so it routes back through the
Switch with no new routing. Limit is **6 buttons** — Telegram's `inlineKeyboard` is a fixedCollection,
so the button count is static.

### AI model
- Configured in **one place**: `MODEL` const in `AI Config` (AI Reasoning Service),
  overridden by the `settings` table row `model`, overridden by a caller's `model` input.
- Current: `nvidia/nemotron-3-ultra-550b-a55b:free`
- **The OpenRouter account has NO credit** — paid models will 402.
- Catalogue is public, no key needed: `https://openrouter.ai/api/v1/models`

### Codex — installed, sandboxed, but NO WORKING BACKEND (2026-07-17)
`codex-cli 0.142.5` at `C:\Users\HP\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe`.
Runner added and probing green — but **it cannot currently do any work**:

`~/.codex/config.toml` sets `model = 'gemma4'`, `model_provider = 'ollama-launch-codex-app'`
(→ `http://127.0.0.1:11434`). Ollama is not running, and **`gemma4` does not exist** in the
local catalogue (`OLLAMA_MODELS=D:\AI\AI-OS\Models\Ollama` holds `qwen3.6`, `gpt-oss:20b`,
`gemma3`, `llama3.2`, `minimax-m3:cloud`). This config has probably never worked.

**A local model is not viable on this host:** 7.75 GB total RAM (~1.8 GB free), Intel UHD
integrated graphics, 2 GB VRAM. `qwen3.6` (22 GB) and `gpt-oss:20b` (12.8 GB) exceed total RAM;
`gemma3` (3.1 GB) would swap hard and risks reproducing the memory-pressure failure that once
paged ngrok to a 0 MB working set and silently killed Telegram — except mid-mission.

Fix requires `codex login` (interactive, needs a browser) **plus** overriding the provider/model,
either per-invocation in the runner (`-c model_provider=openai -m <model>`, leaves the user's
interactive Codex config alone — preferred) or globally in `config.toml`.

Until then: **do not route anything to `codex`.** A time-window fallback to a broken runner is
worse than no fallback — it fails silently at the exact moment it is depended upon.

Also in `config.toml`: `[windows] sandbox = 'elevated'` and `trust_level = 'trusted'` for
`c:\users\hp` — both unreviewed, both interact badly with the credential exposure above.

### Host Agent runners (`GET /runners` → 6/6 as of D-06, 2026-09-02)
`powershell`, `node`, `git`, `claude_code`, `cline`, `codex`
(`opencode` removed 2026-09-02 with the OpenCode retirement.)
Endpoints: `GET /health`, `GET /runners`, `GET /stats`, `GET /profiles`, `POST /execute`,
**`GET /missions/active`, `POST /cancel`** (both new 2026-07-23) — all Bearer-token auth.

**Timeout is policy-based, not a flat per-type constant (2026-07-23).** `resolveTimeoutMs(command,
type, explicitMs)` in `agent.js` resolves, in order: an explicit per-request override → 
`config.json`'s `timeoutPolicy.byCommand[command]` → the legacy `timeoutMsByType[type]` (kept only
as a fallback for a caller not yet sending `command`) → `timeoutPolicy.defaultMinutes` → the
absolute floor `timeoutMs`. Add a new tier by editing `timeoutPolicy` — nothing else needs to
change. **`GET /missions/active`** returns everything currently in-flight (mission_id, command,
type, profile, provider, model, elapsedMs, timeoutMs, lastLine, lastLineAgeMs) — backs Mission
Heartbeats. **`POST /cancel {mission_id}`** kills that mission's process tree on demand via the
same `killTree()` the timeout path already used.

**`/stats` = accumulated per-runner telemetry**, persisted to `execution\host-agent\runner-stats.json`
(atomic tmp+rename) so counters survive the frequent agent restarts. Tracks runs, ok, fail, timeouts,
avg duration, last run/error/mission, probe latency. It spawns nothing, so it is cheap to poll —
unlike `/runners`, which spawns 6 processes.

**LAUNCH PROFILES (2026-07-19).** `POST /execute` accepts an optional `profile` naming an entry
in `execution\host-agent\launch-profiles.json`. The profile supplies provider, authentication,
model, environment and (for codex) the native `--profile` file — the caller no longer assembles
provider details. `GET /profiles` lists them with live `configured` status and never returns a
secret. **Omitting `profile` preserves the previous behaviour exactly.**
Full design: `ARCHITECTURE-Launch-Profiles.md`. Root-cause investigation: `CODEX-DIAGNOSIS-2026-07-19.md`.

⚠ **`OPENAI_API_BASE` / `OPENAI_API_KEY` / `CODEX_MODEL` DO NOTHING for codex.** They are
OpenAI-SDK conventions; codex reads `~/.codex/config.toml` and only consults an env var when a
provider block declares `env_key`. Setting them produces **no error**, which is exactly how the
misconfiguration survived. Use a launch profile.

⚠ **stdin must be closed for spawned runners.** `codex exec` reads stdin even when given a prompt
argument, so an open pipe made it hang until the 900s timeout (observed: `exit=null ms=900056
KILLED(timeout)`, while the same command from a shell took ~30s). The agent now spawns with
`stdio: ['ignore','pipe','pipe']`; after the fix the same call returned **exit 0 in 200s**.

**Per-runner probe timeouts** (native 10s; `claude_code`/`cline`/`codex` 30s). Without these,
`claude_code` cold-starting at ~9s tipped over a flat 10s window and was falsely reported DEAD.
**`cline` flakiness FIXED 2026-07-19.** It used to cold-start ~7s and intermittently hit the full 30s
probe timeout. Root cause was the same open-stdin bug as codex: probes spawned with an stdin pipe
nothing closed. With `stdio:['ignore','pipe','pipe']` cline probes stably at **~2.35s** (3 consecutive
runs: 2359/2445/2333ms, 6/6 each time).

**Runner is selected by the mission argument PREFIX** in `Prepare Execution Request`:
`git:` → git · `node:` → node · `claude:` → claude_code · `ps:` → powershell · **bare → powershell**.
There is **no `codex:` prefix** — codex is currently reachable only by calling `/execute` directly.
Adding one is a one-line change, deferred under the freeze (`Future-Backlog.md` §1.3).

⚠ **`available: true` only means the CLI answered `--version`.** It does **not** mean the runner can
do work — codex answers its version flag but has no backend session. `runner_registry` records the
real usability state independently of the probe.

---

## 5. BACKUPS

| Path | What |
|---|---|
| `backups\n8n-native_2026-07-16_pre-recovery\` | DB + WAL + SHM + config, **before any change** |
| `backups\n8n-native_2026-07-16_pre-import\` | after recovery, before workflow imports |
| `workflows\_pre-wiring-backup_2026-07-16\` | workflow JSON before each edit |
| `C:\Users\HP\.n8n.corrupt-2026-07-16\` | quarantined corrupt DB + **v1 archive key** |
| `data\.n8n\db-backups\database.sqlite.bak-20260718-234108-PRE-FREEZE` | **108 MB — pre-feature-freeze cold backup, verified** |
| `archive\wf_execution_manager_ARCHIVED-20260718.json` | obsolete workflow definition, kept before removal |

**Pre-freeze backup verified 2026-07-18 23:41 UTC+6:** `quick_check: ok`, `integrity_check: ok`,
**0 foreign-key violations**, 9 workflows (7 active), 4 credentials, 11 data tables. Taken cold via
`stop-devos.ps1` (WAL checkpointed 6.2 MB → 0) and the stack restarted cleanly afterwards.

**How to take a cold backup safely:** `stop-devos.ps1` → copy `database.sqlite` → `start-devos.ps1`.
Never copy it hot; and never open a backup in place with a tool that can write — SQLite will create
`-wal`/`-shm` sidecars next to it on open.

**Restore a database:** stop everything, copy `database.sqlite` + `-wal` + `-shm` + `config`
back into `D:\n8n-native\data\.n8n\`, start. **The `config` must match the DB** or every
credential fails to decrypt.

**Workflows are file-backed** in `workflows\*.json` — the source of truth. Re-import with
`n8n import:workflow --input=<file>` (then re-activate, see §6).

---

## 6. GOTCHAS THAT WILL WASTE HOURS

**Deploy order that works** (anything else crashes n8n):
1. stop n8n
2. `import:workflow` / `update:workflow`
3. **wait ~15 s**
4. reap the CLI processes (below)
5. confirm `node` process count is **0**
6. start n8n
7. poll **only** the log file + `/healthz` — **never the database**
8. once "Editor is now accessible" appears (check its UTC timestamp), then query the DB

**The n8n CLI never exits** — `import:workflow` / `update:workflow` / `export:workflow`
report success then hang holding **~2 GB each**. Two of them took this 7.75 GB box to
0.44 GB free, paged out ngrok, and silently killed Telegram. Reap them:
```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'import:workflow|update:workflow|export:workflow' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```
Match on **CommandLine** — never kill `n8n start` (the live server) or `task-runner`.

**`SQLITE_BUSY` on startup = something else holds the DB.** n8n runs
`PRAGMA journal_mode=WAL` at boot, needing an **EXCLUSIVE** lock — so *any* other open
connection (even a read-only `mode=ro` query, even a lingering CLI) makes it fail 3× and
exit. **This is not corruption** (integrity stayed `ok` through three such crashes).

**`import:workflow` DEACTIVATES the workflow it imports.** Always follow with
`update:workflow --id=<id> --active=true` for **every workflow in the call graph**, then restart.

**Changing the Telegram trigger's `updates` does nothing by itself.** n8n's `checkExists`
sees the webhook URL already matches and **skips `setWebhook`**, so `allowed_updates` stays
stale and button taps produce **no execution at all** (Telegram just spins). Deactivating
while n8n is stopped doesn't help either — nothing is running to call `deleteWebhook`.
**Fix: change the trigger node's `webhookId` to a fresh GUID** → new URL → forces re-registration.

**The Data Table module only loads in the server.** `n8n execute` does **not** init it
(`start`/`worker`/`webhook` do) — so Data Table nodes fail from the CLI with *"the module is
disabled"*. Create tables by running `DevOS - Setup Utilities` from the **n8n UI**.

**`n8n execute --id=<id>` while the server runs** needs free ports:
`$env:N8N_RUNNERS_BROKER_PORT='5699'; $env:N8N_PORT='5688'`.
n8n 2.x `execute` supports **only** `--id` and `--rawOutput` — no `--file`, no input injection.

**Node-type schemas are cached on disk** — read them instead of guessing when hand-writing
workflow JSON: `D:\n8n-native\data\.cache\n8n\public\types\nodes.json`

**`spawn(shell:false)` cannot run npm shims.** `claude` / `cline` on PATH are `.ps1`/`.cmd`
shims → ENOENT. Point at real targets (already done in the Host Agent's `config.json`):
`claude` → `…\@anthropic-ai\claude-code\bin\claude.exe`; `cline` → `node.exe` + `…\cline\bin\cline`.
**Keep `shell:false`** — it is what blocks injection.

**OpenRouter modality:** `google/lyria-*` (music) reports `output_modalities:["text","audio"]`
— it *does* output text, so `.includes('text')` wrongly passes it. Require **text-only**:
`outs.length === 1 && outs[0] === 'text'`.

**RAM is the top stability risk.** 7.75 GB total, swap on a 5400 rpm HDD. n8n needs ~400 MB;
Chrome routinely takes 3.5 GB. Low RAM pages out ngrok → Telegram goes silent with no error.

---

## 7. DIAGNOSTICS

```powershell
# is it up?
Get-NetTCPConnection -State Listen -LocalPort 5678,4040,7477 -ErrorAction SilentlyContinue

# health
Invoke-WebRequest http://localhost:5678/healthz -UseBasicParsing
Invoke-WebRequest https://lint-recovery-daringly.ngrok-free.dev/healthz -UseBasicParsing -Headers @{'ngrok-skip-browser-warning'='1'}

# host agent (token from execution\host-agent\config.json)
$tok = (Get-Content 'D:\AI\AI-OS\Products\n8n Projects\DevelopmentOS\execution\host-agent\config.json' -Raw | ConvertFrom-Json).token
Invoke-RestMethod http://127.0.0.1:7477/runners -Headers @{Authorization="Bearer $tok"}

# recent n8n log (UTC timestamps!)
Get-Content 'D:\n8n-native\logs\n8n.log' -Tail 20 | % { ($_|ConvertFrom-Json).message }

# ngrok: did Telegram actually deliver?
Invoke-RestMethod 'http://127.0.0.1:4040/api/requests/http?limit=10'
```

**Database integrity (only when n8n is STOPPED):**
```powershell
D:\Python\python.exe -c "import sqlite3;c=sqlite3.connect('file:D:/n8n-native/data/.n8n/database.sqlite?mode=ro',uri=True);print([r[0] for r in c.execute('PRAGMA quick_check;')])"
```

**Auditing a suspect database — never open it in place.** SQLite recovers and checkpoints the
WAL on open, mutating it. Hash the originals, copy the `database.sqlite` + `-wal` + `-shm`
**triplet**, analyse the copy, re-hash to prove nothing changed.

**Reading executions:** `execution_data.data` is a compacted pool of index-referenced strings —
node errors can arrive as normal items carrying an `error` field, so a workflow shows
`status=success` while the user sees a failure. **Read the raw blob, not the friendly message.**

---

## 8. OPEN WORK & RISKS

### ⚠ THE QUEUE PROCESSOR IS THE EXECUTOR — corrected 2026-07-17

An earlier version of this file said *"Execution Manager not wired → nothing executes →
missions queue and fail harmlessly."* **That was false and dangerous.** Anyone reading it
would badly misjudge this system's blast radius.

`execution_manager_001` is indeed `active=0` and disconnected — but it is **not** the
executor. **`5tciQaZn57gBfGzT` (DevOS - Queue Processor) is**, it is **active**, and it
fires **every 60 seconds**. Proven end-to-end 2026-07-17: `/build git:status` ran a real
`git status` on this host and returned real output to Telegram.

Live path:
```
Every Minute -> Get All Missions -> Pick Next Eligible Mission (Queued|Approved)
  -> Mark Processing -> Classify Before Execute (executeWorkflow decision_engine_001)
  -> Apply Gate -> Needs Approval?
       TRUE  -> Mark Pending Approval          [terminal; DE already sent the buttons]
       FALSE -> Prepare Execution Request -> Call Host Agent  [REAL EXECUTION]
  -> Finalize Outcome -> Write Final Outcome -> Notify Outcome
```

**The Host Agent (port 7477) is the kill switch.** Stop it and nothing can execute,
whatever the queue decides — `Call Host Agent` gets `ECONNREFUSED` and the mission fails.
This is the fastest way to make the system safe:
```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'agent\.js' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

**`Apply Gate` fails closed.** If the Decision Engine returns no usable verdict — node
error, sub-workflow inactive, anything — the mission is blocked, never waved through.
This was proven by two real bugs on 2026-07-17 (below), not by simulation.

**Human approval is single-use.** An approved mission that fails is marked `Failed`, not
retried. See "Approval retry loop" below.

`execution_manager_001` is now **redundant**. Decide: finish and switch to it, or delete it.
Until then it is dead weight that has already caused one dangerous misreading of this file.
Its three data tables (`runner_availability`, `execution_logs`, `engineering_reports`) are
only needed if it is finished.

### Approval retry loop — FIXED 2026-07-17
**Was:** `Finalize Outcome` sent any failed mission back to `Queued`. For an *approved*
mission that meant re-gating, so the human was re-prompted to approve the **same
destructive command** on every retry — approval fatigue, which is how a dangerous command
eventually gets waved through without being read.

**Near-miss that exposed it:** an approved `rm -rf testfolder` sat retrying against a
downed Host Agent. It was saved *only* by exhausting `max_retries` before the agent was
restarted. Neither the gate nor `allowedRoot` stopped it — timing did.

**Now:** approval authorises exactly ONE execution attempt. `m.pre_approved === true` +
failure → `Failed` immediately, with a notification saying the approval was consumed.
Unapproved (Level A) missions retry as before — that is what let `git:status` succeed on
its third retry once the agent came up.

### D-011 — REAFFIRMED 2026-07-17, with the guard made real
Per `architecture/decision-log.md`, on the user's explicit instruction, `claude_code` runs
`--dangerously-skip-permissions` and `cline` runs `--auto-approve true`: any mission reaching
those runners does **real file edits and shell commands with no per-action prompt**.
Guards: Telegram auth (one user), `spawn(shell:false)` (blocks shell injection), per-runner
timeouts, **a working Level C approval gate (below)**, and — for `codex` only — Codex's own
`--sandbox workspace-write`.

> **⚠ `allowedRoot` IS NOT A SANDBOX.** Proven 2026-07-17: a `powershell` mission with cwd
> inside `allowedRoot` ran `Test-Path C:\Users\HP\.ssh` and got `True`. `allowedRoot` only
> validates the **cwd** handed to `spawn`; it has never constrained which paths a runner can
> touch, because runners take absolute paths. Every earlier claim in this file and in
> conversation that `allowedRoot` "sandboxes" execution was **wrong**. Do not rely on it.
>
> Consequence: `C:\Users\HP\.ssh`, `.aws`, `.kube`, `.docker\config.json`, `.codex\auth.json`,
> `.claude\.credentials.json` and `AppData\Roaming\Microsoft\Crypto` are all reachable **today**
> by any `powershell` / `node` / `claude_code` mission. The only real boundaries are the Level C
> gate (which screens the *instruction*, not what an autonomous agent does afterward) and, for
> `codex`, Codex's own sandbox.
>
> A path deny-list in `agent.js` would NOT fix this — it checks cwd, and the runner does not
> reach the filesystem through cwd. It would be security theatre. Real options: run the Host
> Agent as a restricted Windows user with deny-ACLs (covers every runner), or keep each AI
> runner inside its own enforced sandbox. **Approved 2026-07-17, not yet built.**

Re-confirmed by the user on 2026-07-17 **after** being told the runners had never actually
worked (ENOENT on every call until the config was fixed) — i.e. D-011 was approved for a system
that could not act on it, and was knowingly reaffirmed once it could. Decision:
**keep autonomy for routine missions, gate the dangerous ones.**

### Level C gap — FIXED 2026-07-17
**Was:** `Classify Output` pattern-matched ONLY `output`. A destructive **instruction** whose
output looked benign (`/build rm -rf D:\AI` → "done") classified as **Level A and would have run
unattended**. The guard existed on paper only.

**Now:** it screens the INSTRUCTION (`command` + `arguments`) *before* the output, and `/deploy`
is gated unconditionally. Sub-workflow contract is `mission_id, output, command, arguments` —
**callers MUST pass command + arguments or the gate is blind again.**
Patterns cover: `rm -rf`, `del /s`, `format`, delete/remove/drop/truncate, deploy-to-production,
`push --force`, `--force`, shutdown/restart/reboot, `sudo`, grant-admin, `chmod 777`, `reg delete`,
`rmdir`, `.env`/credential/secret/token/api-key, `git reset --hard`, `git clean -f`.
Verified by a 12-case test of the real node code (`scratchpad/.../test_classify.js`): 12/12 pass,
including the exact previously-vulnerable case. Benign commands still auto-run; failures still
route to Level B AI reasoning.

### ⚠ `/ask` is not trustworthy for facts
Audited answers: a shipping figure off by **>10×** with a **fabricated citation**, and a
confidently-stated live exchange rate the model cannot know. Arithmetic was correct.
Inherent to a free model with no tools. **Do not wire `/ask` into any decision path.**

### Status at v2.1 freeze (2026-07-18) — what in §8 is now CLOSED

| Item | State |
|---|---|
| Missions stuck in `Running` after a crash | **FIXED** — 20-min orphan reaper; verified firing unattended (6 recovered historically) |
| Approval retry loop | **FIXED** — approval is single-use; an approved mission that fails becomes `Failed` |
| Duplicate approval prompts / mission re-execution | **FIXED** — `Pre-Approved?` branch stops the Decision Engine (and its Telegram side effect) being re-invoked for already-approved missions |
| Stale Approve buttons re-arming finished missions | **FIXED** — `/approve` `/reject` only permit the transition **out of** `Pending Approval` |
| Mission durations/results never persisted | **FIXED** — `Update Mission Row` now writes status + duration_ms + completed_at + result |
| Telegram failure destroying the mission record | **FIXED** — memory branch runs BEFORE notify, and `Notify Outcome` is `continueRegularOutput` so it can never abort the run |
| Pending-approval backlog | **CLEARED** — 0 pending; queue fully terminal |
| `execution_manager_001` | **ARCHIVED**, awaiting operator deletion (see §4) |

### Still open at freeze (accepted, documented)
- **`allowedRoot` is NOT a sandbox** — highest remaining risk. It validates only the `cwd` passed to
  `spawn`; a mission can reach any absolute path. Combined with D-011 autonomy, an approved mission
  has full machine access. Mitigation (restricted user + deny-ACLs) is `Future-Backlog.md` §3.1 and
  needs operator approval.
- **`codex` has no backend session** — see `Codex-Login-Guide.md`.
- **OpenRouter has no credit** — when the reasoning service is unavailable the Decision Engine fails
  **closed**. Correct, but Level B/C missions then stall in `Pending Approval` for an infrastructure
  reason rather than a judgement.
- **n8n API key should be rotated** — it was pasted into a chat transcript.

### Smaller
- Webhook 404s return full stack traces with local file paths to any public caller.
- Webhook 404s return full stack traces with local file paths to any public caller.
- `WEBHOOK_URL` is deprecated → `N8N_WEBHOOK_URL`.
- ngrok free tier: ~20 req/min. OpenRouter free tier: ~20 req/min, ~50/day without credit.
- Cloudflare Tunnel: **do not migrate** unless a domain is owned — `trycloudflare` random URLs
  would break Telegram's webhook on every restart (a downgrade from the stable reserved domain).
