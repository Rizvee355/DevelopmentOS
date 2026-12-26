# Architecture & Developer Extension Guide

This document maps every component of DevelopmentOS so an AI engineer or developer can understand, customize, and extend it without reverse-engineering the codebase.

---

## 1. Repository Map

```text
DevelopmentOS/
├── README.md                              # Project overview & quick start
├── .env.example                           # Environment variable template
├── docker-compose.yml                     # Optional Docker Compose for n8n
├── package.json                           # Convenience npm scripts (zero runtime deps)
├── LICENSE                                # Apache-2.0
├── SECURITY.md                            # Security model & honest boundaries
├── CONTRIBUTING.md                        # Contribution workflow
│
├── execution/
│   ├── README.md                          # Execution layer notes
│   └── host-agent/
│       ├── agent.js                       # HTTP server (127.0.0.1:7477), runners, timeouts, Operator Bridge
│       ├── worker-supervisor.js           # PID + creation-time ownership, graceful stop, orphan reconciliation
│       ├── config.example.json            # Sanitized Host Agent configuration template
│       ├── launch-profiles.json           # Runner -> Provider -> Auth -> Model registry
│       ├── watchdog.ps1                   # Windows crash-recovery watchdog (uses $PSScriptRoot)
│       ├── test_exec_log_name.js          # Exec-log filename safety regression tests (27 checks)
│       └── test_worker_supervisor.js      # Live isolated supervisor lifecycle tests
│
├── workflows/                             # 10 sanitized canonical n8n workflows
│   ├── wf_main_v2.json                    # Telegram trigger, auth allowlist, 36+ command router (179 nodes)
│   ├── wf_queue_processor.json            # Mission executor, profile routing, fallback, reaper (40 nodes)
│   ├── wf_decision_engine.json            # Fail-closed Level A / B / C safety gate (11 nodes)
│   ├── wf_ai_reasoning_service.json       # OpenRouter LLM reasoning sub-workflow (6 nodes)
│   ├── wf_mission_heartbeat.json          # Polls /missions/active, sends Telegram progress updates (7 nodes)
│   ├── wf_job_scheduler.json              # Periodic job trigger (6 nodes)
│   ├── wf_auto_reports.json               # 3-hour engineering status reports (11 nodes)
│   ├── wf_daily_compaction.json           # Daily idle Claude session /compact automation (9 nodes)
│   ├── wf_error_handler.json              # Global n8n error notification handler (3 nodes)
│   └── wf_setup_utilities.json            # Manual Data Table creation utility (3 nodes)
│
├── scripts/
│   ├── validate-config.js                 # Preflight config & workflow validator (`npm run validate`)
│   ├── configure-workflows.js             # Generates per-user configured workflows (`npm run configure`)
│   └── bootstrap-n8n.js                   # Creates 15 Data Tables, seeds rows, imports workflows (`npm run bootstrap`)
│
├── tests/
│   └── run-all.js                         # Clean-environment unit + isolated integration suite (`npm test`)
│
├── telegram/
│   ├── commands.md                        # Detailed `/provider` & `/profile` command behavior
│   ├── command-schema.json                # ParsedCommand JSON schema
│   └── allowed-users.example.json         # Reference allowlist template
│
├── registry/                              # Reference SQL schema for `missions`
├── planner/                               # Reference SQL schema for `ideas`
├── checkpoints/                           # Reference SQL schema for `checkpoints`
├── migrations/                            # Workflow patch scripts & offline migration tests
└── docs/
    ├── SETUP-GUIDE.md                     # Beginner credential & installation walkthrough
    ├── PROVIDER-MODEL-REGISTRY.md         # Provider, Model & Execution Profile guide
    └── ARCHITECTURE.md                    # This document
```

---

## 2. Component Responsibilities & Communication

| Component | Runtime | Communicates With | Responsibility |
|---|---|---|---|
| **Main Workflow (`wf_main_v2.json`)** | n8n | Telegram API, Data Tables, Host Agent, Decision Engine, AI Reasoning | Authenticates numeric Telegram `user_id`, parses typed messages & inline button `callback_query` taps, routes 36+ commands, enqueues work into `missions`, handles `/approve`, `/reject`, `/reply`, `/abort`, `/schedule`. |
| **Queue Processor (`wf_queue_processor.json`)** | n8n (every 1 min) | Data Tables, Decision Engine, Host Agent (`GET /profiles`, `POST /execute`), Telegram API | Picks next eligible `Queued`/`Approved` mission (respecting heavy-worker serialization), invokes Decision Engine, selects highest-priority eligible execution profile, calls Host Agent, handles retries/fallback/Operator Bridge/reaping, writes `execution_logs` & `mission_memory`. |
| **Decision Engine (`wf_decision_engine.json`)** | n8n sub-workflow | AI Reasoning Service, `missions` table, Telegram API | Screens instruction (`command` + `arguments`) and output into Level A (auto-continue), Level B (AI reasoning review, fail-closed), or Level C (pause & send HTML-escaped Telegram Approve/Reject buttons). |
| **AI Reasoning Service (`wf_ai_reasoning_service.json`)** | n8n sub-workflow | `settings` table, OpenRouter API | Single central LLM reasoning endpoint for `/ask` and Level B decisions. Resolves model: caller override -> `settings.model` -> default free OpenRouter model. |
| **Mission Heartbeat (`wf_mission_heartbeat.json`)** | n8n (every 1 min) | Host Agent (`GET /missions/active`), `missions` table, Telegram API | Sends progress heartbeats every 2–3 minutes with elapsed time, timeout budget, provider/model, and last stdout/stderr line. Stops automatically when the mission finishes. |
| **Host Execution Agent (`execution/host-agent/agent.js`)** | Native Node.js (`127.0.0.1:7477`) | Local OS processes, `config.json`, `launch-profiles.json`, `worker-supervisor.js` | Bearer-authenticated HTTP bridge. Enforces `allowedRoot` cwd guard, heavy-worker & RAM gates, adaptive timeouts, live per-mission log streaming, Operator Bridge sentinel parsing, and graceful cancellation. |
| **Worker Supervisor (`worker-supervisor.js`)** | Native Node.js module | `execution/host-agent/state/` | Tracks spawned PIDs + exact OS creation timestamps to prevent PID-reuse bugs, captures descendant trees, reaps leftover grandchildren, and reconciles orphaned workers on agent restart. |

---

## 3. Host Execution Agent HTTP API

All routes require `Authorization: Bearer <token>` (from `execution/host-agent/config.json`).

| Method & Route | Purpose |
|---|---|
| `GET /health` | Agent status, uptime, `allowedRoot`, free/total RAM (MB), and ~120 ms CPU sample. |
| `GET /runners` | Live probes all 7 runners (`powershell`, `node`, `git`, `claude_code`, `cline`, `codex`, `agy`) with per-runner timeouts. |
| `GET /stats` | Cheap read of persistent per-runner execution counters (`runner-stats.json`) without spawning processes. |
| `GET /profiles` | Re-reads `launch-profiles.json` and reports live `configured` status (never returns secret values). |
| `GET /missions/active` | Lists currently in-flight missions (PID, command, profile, elapsedMs, timeoutMs, lastLine). |
| `GET /missions/result?mission_id=<id>` | Retrieves persisted outcome of a finished or orphaned mission from `state/results/`. |
| `POST /execute` | Runs a mission by `type` or `profile`. Returns exitCode, stdout/stderr, `waitingForOperator`, `sessionId`, `execId`, `logFile`, `timedOut`, `cancelled`. Returns `409` on duplicate mission, heavy busy, or low RAM. |
| `POST /cancel` | Gracefully stops an in-flight mission's owned process tree (`{ "mission_id": "..." }`). |

---

## 4. Practical Extension Guides

### A. Add a New AI Provider or Launch Profile (No Code Changes)
1. Edit `execution/host-agent/launch-profiles.json` and add a new key under `profiles`:
   - Set `runner` (`"codex"` or `"claude_code"`).
   - Reference your API key by **variable name only** (`"authentication": { "mode": "api_key", "source": "environment", "env_key": "MY_API_KEY" }`).
   - For Codex, create `~/.codex/<codex_profile>.config.toml` declaring `[model_providers.*]` with `wire_api = "responses"` and `env_key = "MY_API_KEY"`.
   - For Claude Code, add `"env": { "ANTHROPIC_BASE_URL": "...", "ANTHROPIC_API_KEY": "${MY_API_KEY}" }`.
2. Add a matching row to n8n's `execution_profiles` Data Table (or via `/profile add`) with the `tier` matching the launch profile name.
3. No restart is required — `agent.js` reloads `launch-profiles.json` on every `/profiles` and `/execute` call.

### B. Add a New CLI Runner to `agent.js`
1. Open `execution/host-agent/agent.js`.
2. Add a builder function to `RUNNERS` returning `[executable, argsArray]` (keep `shell: false` — never pass raw user strings to a shell).
3. Add a lightweight version probe to `PROBES` and (if slow to cold-start) a timeout entry in `PROBE_TIMEOUT_BY_TYPE`.
4. If the runner is resource-heavy, add its name to `heavyTypes` in `config.json`.
5. Add a unit test in `tests/run-all.js` and run `npm test`.

### C. Add a New Telegram Command to `workflows/wf_main_v2.json`
1. Add a new rule to the main `Switch` node matching `command === "/yourcmd"`.
   - **Critical n8n Switch rule**: `fallbackOutput: "extra"` (`Unknown Command`) MUST remain the **last** output array entry in `connections.Switch.main`. Pop the fallback output, push your new branch, then push the fallback back.
2. Wire your handler's Code node into the shared reply tail (`Compute Duration & Status` -> `Update Mission Row` -> `Build Final Message` -> `Send Reply`) returning `{ ...mission, response: "..." }`.
3. **n8n expression gotcha**: Never reference `.arguments` inside inline `={{ }}` expressions (n8n's sandbox blocks the reserved JS `arguments` keyword). Copy `mission.arguments` to another key inside a Code node first.
4. **Telegram formatting gotcha**: If a reply embeds untrusted user text or stdout, set `additionalFields.parse_mode: "HTML"` and escape `&`, `<`, `>`.

### D. Adapting the Host Agent for Linux / macOS
The n8n control plane is already OS-agnostic, and `worker-supervisor.js` (`stopTree()`) already includes a POSIX `SIGTERM` -> `SIGKILL` fallback for `POST /cancel` and timeout termination on Linux/macOS (verified in GitHub Actions `ubuntu-latest` CI). The remaining Windows-specific pieces are:
1. **`execution/host-agent/worker-supervisor.js`**:
   - `snapshot()`: uses PowerShell `Win32_Process` CIM queries for full PID+creation-time ownership and grandchild/orphan tree tracking. Replace with `ps -eo pid=,ppid=,comm=,lstart=` parsing and POSIX process-group kills (`process.kill(-pid, ...)`) if you need full descendant-tree supervision on Linux/macOS.
2. **`execution/host-agent/agent.js`**:
   - `killTree(child)`: emergency fallback still invokes `taskkill` (falling back to `child.kill()` on non-Windows); switch `spawn` to `detached: true` + `process.kill(-child.pid, 'SIGKILL')` for full process-group cleanup.
   - `RUNNERS.powershell`: Windows PowerShell runner; add a `bash`/`sh` runner only if explicitly desired (prefer structured commands with `shell: false`).
3. **`execution/host-agent/watchdog.ps1`**:
   - Windows Scheduled Task crash-recovery helper; on Linux/macOS use `systemd` or `launchd` instead.

### E. Hardening Execution with OS-Level Isolation
Because `allowedRoot` restricts only `cwd` (not absolute paths), the recommended production hardening path is:
1. Create a dedicated low-privilege OS user (e.g., `devos-runner`).
2. Grant read/write permissions only to your designated project workspace directory.
3. Apply explicit deny-ACLs on `~/.ssh`, `~/.aws`, `~/.kube`, browser profiles, and your n8n data directory.
4. Run `node execution/host-agent/agent.js` under that restricted user account.
