<div align="center">

<a href="https://assistant.dev-os.tech/">
  <img src="docs/assets/hero-section.png" alt="DevelopmentOS — Control your Claude, Codex, and Antigravity AI coding agents via Telegram and n8n" width="100%" />
</a>

<br />

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-be123c.svg" alt="License: Apache-2.0" /></a>
  <a href="https://github.com/Rizvee355/DevelopmentOS/releases"><img src="https://img.shields.io/badge/Release-v0.5.1-0ea5e9.svg" alt="Release v0.5.1" /></a>
  <a href="https://github.com/Rizvee355/DevelopmentOS/actions/workflows/ci.yml"><img src="https://github.com/Rizvee355/DevelopmentOS/actions/workflows/ci.yml/badge.svg" alt="CI Validation" /></a>
  <a href="https://github.com/Rizvee355/DevelopmentOS/pkgs/container/developmentos"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Frizvee355%2Fdevelopmentos-2496ED?logo=docker&logoColor=white" alt="GHCR Package" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-18%2B%20%28zero%20deps%29-339933?logo=node.js&logoColor=white" alt="Node.js 18+" /></a>
  <a href="https://assistant.dev-os.tech/"><img src="https://img.shields.io/badge/Showcase-assistant.dev--os.tech-be123c" alt="Official Showcase Website" /></a>
</p>

<p>
  <a href="https://assistant.dev-os.tech/"><strong>Official Showcase Website</strong></a> &nbsp;&bull;&nbsp;
  <a href="#developmentos--product-showcase">4K Showcase Video</a> &nbsp;&bull;&nbsp;
  <a href="docs/SETUP-GUIDE.md">Beginner Setup &amp; Credentials</a> &nbsp;&bull;&nbsp;
  <a href="docs/PROVIDER-MODEL-REGISTRY.md">Provider &amp; Model Registry</a> &nbsp;&bull;&nbsp;
  <a href="docs/ARCHITECTURE.md">Architecture &amp; Extension</a> &nbsp;&bull;&nbsp;
  <a href="#frequently-asked-questions">FAQ</a> &nbsp;&bull;&nbsp;
  <a href="SECURITY.md">Security</a>
</p>

</div>

**DevelopmentOS** is a self-hosted, Apache-2.0 open-source AI coding agent orchestration and development workflow control plane (**[assistant.dev-os.tech](https://assistant.dev-os.tech/)** &middot; `github.com/Rizvee355/DevelopmentOS`) that connects your private Telegram bot and 10 n8n workflows (15 SQLite Data Tables) to a zero-dependency Node.js Host Execution Agent. Control **Claude Code**, **Codex** (OpenRouter `:free`, local Ollama, NVIDIA NIM), **Cline**, **Antigravity (`agy`)**, **Git**, **Node.js**, and **PowerShell** with automatic provider fallback, a fail-closed 3-tier safety approval gate, progress heartbeats, and scoped process cancellation.

---

## DevelopmentOS — Product Showcase

<!-- YOUTUBE_URL_PLACEHOLDER: Once uploaded to YouTube, replace the href below with your public YouTube video URL (e.g., https://www.youtube.com/watch?v=YOUR_VIDEO_ID) -->
<div align="center">

<a href="https://assistant.dev-os.tech/#demo-video" title="Watch the DevelopmentOS 4K UHD Product Showcase (2:07)">
  <img src="docs/assets/video-thumbnail.jpg" alt="DevelopmentOS — Product Showcase: Control Your AI Coders (Claude, Codex, Antigravity) via Telegram and n8n" width="88%" />
</a>

<p>
  <strong>Watch the 4K UHD Product Showcase (2:07)</strong> &mdash;
  <a href="https://assistant.dev-os.tech/#demo-video"><strong>Play on Showcase Website</strong></a> &nbsp;&bull;&nbsp;
  <a href="https://github.com/Rizvee355/DevelopmentOS/releases/download/v0.5.1/DevelopmentOS-Showcase-4K.mp4">Download 4K Master (145.8 MB MP4)</a> &nbsp;&bull;&nbsp;
  <a href="https://assistant.dev-os.tech/#experience">Interactive Telegram Demo</a>
</p>

</div>

---

> **Honest Status (`v0.5.1` — Open-Source Release):** DevelopmentOS is a working, self-hosted control plane built on **n8n workflows** and a **zero-dependency Node.js Host Execution Agent**. It is ready for developers and AI engineers who are comfortable setting up their own n8n instance, Telegram bot, and AI provider accounts. The Host Execution Agent's full PID+creation-time descendant-tree supervision (`Win32_Process`/`taskkill`), `watchdog.ps1`, and `powershell` runner target **Windows hosts**; Linux/macOS supports core Host Agent execution plus POSIX `SIGTERM`/`SIGKILL` cancellation & timeout termination (verified on `ubuntu-latest` CI), without full descendant-tree tracking. `allowedRoot` is a working-directory guard rather than an OS filesystem sandbox. See [Implementation Status](#5-implementation-status) and [Limitations & Roadmap](#18-limitations-and-roadmap) before deploying.

---

## 1. What Is DevelopmentOS?

Most AI tools are chat windows: you type a prompt, read text back, copy code around, switch tools manually, and babysit long-running tasks.

**DevelopmentOS** is a self-hosted control plane that sits between **your Telegram bot**, **n8n automation workflows**, **your AI providers/CLIs**, and **your computer**. You send a task from Telegram — DevelopmentOS queues it, checks safety rules, selects an eligible AI provider/runner, supervises the task in the background with heartbeats and process tracking, asks for human approval or input when needed, and sends the checked result back to you.

---

## 2. Who Is It For?

- **Developers** who want a persistent queue, logs, and history for AI-assisted coding and project maintenance.
- **Vibe coders** who want to kick off builds, audits, and fixes from their phone without babysitting terminals.
- **AI-assisted software builders** coordinating multiple CLI tools (`Claude Code`, `Codex`, `Cline`, `agy`) plus local tools (`git`, `node`, `powershell`) from one place.
- **Developers using free LLM providers** who want to route reasoning or coding tasks through free-tier options (such as OpenRouter `:free` models or local Ollama) with automatic fallback when rate limits hit. *(Provider limits, quotas, and availability are controlled by each provider — DevelopmentOS does not provide unlimited free AI usage.)*
- **People handling multiple development tasks** who need queued execution, scheduling (`/schedule`), progress heartbeats, and scoped cancellation (`/abort`).
- **People who want personal Telegram control** using their own private bot locked to their numeric Telegram user ID.
- **AI engineers** who want an understandable, modular, self-hosted foundation they can inspect and extend.

---

## 3. Why Does It Exist?

Working with AI coding tools quickly turns into manual juggling:
- Different providers use different API keys, endpoints, and CLI flags.
- Free tiers hit rate limits or subscriptions hit session caps mid-task.
- Autonomous coding CLIs can hang, spawn orphaned background processes, or attempt destructive commands if left ungated.
- Switching between laptop and phone loses track of what ran, what failed, and what is waiting.

DevelopmentOS separates **orchestration and state** (n8n workflows + Data Tables) from **host execution** (a small, auditable Node.js Host Execution Agent), giving you one repeatable workflow across tools and providers.

---

## 4. Key Features

1. **AI-Assisted Development Workflow Management** — Queue, schedule, monitor, pause, resume, retry, and cancel development missions from one control plane.
2. **Multiple Task Handling & Serialization** — Serialized mission queue with heavy-worker concurrency control (`maxHeavyConcurrent: 1`), free-RAM guard (`minFreeMbForHeavy`), and light-task (`git:`, `node:`, `ps:`) pass-through while a heavy AI task runs.
3. **Configurable AI Providers & Automatic Fallback** — Register providers, models, and execution profiles in n8n Data Tables and `launch-profiles.json`; automatically hop to the next configured profile when a provider fails or hits cooldown.
4. **Flexible Model Selection** — Switch models via `/model` (with live free-model discovery from OpenRouter's public catalog) or per-profile configuration without editing workflow code.
5. **Free LLM & Local Provider Support** — Supports free-tier OpenRouter models (`:free`) and local offline Ollama (`llama3.2`) out of the box where configured. *(Subject to each provider's limits and terms.)*
6. **Personal Telegram-Based Control** — 36+ Telegram commands, inline-button pickers, one-tap Approve/Reject gates, progress heartbeats every 2–3 minutes, and **Operator Bridge** human-in-the-loop pause/resume (`/reply`).
7. **n8n-Powered Automation** — 10 modular n8n workflows covering command routing, queued execution, 3-tier safety classification, AI reasoning, scheduled jobs, heartbeats, daily session compaction, and engineering reports.
8. **Safety-First Gates & Process Supervision** — Fail-closed 3-tier Decision Engine (Level A auto-run, Level B AI review, Level C human approval with single-use approvals) plus PID + creation-time process-tree supervision and orphan cleanup.
9. **100% Self-Hosted & Extensible** — Zero paid subscriptions required by DevelopmentOS itself; zero external npm dependencies in the Host Agent; bring your own accounts, keys, and models.

---

## 5. Implementation Status

Public documentation strictly reflects what exists in this repository today:

| Status | Components |
|---|---|
| **Implemented & Working** | Host Execution Agent (`agent.js` + `worker-supervisor.js`, 7 runners, Bearer auth, adaptive command timeouts, active mission tracking, graceful cancel, orphan reconciliation, RAM/heavy gate, live exec logs, Operator Bridge); 10 canonical n8n workflows; 36+ Telegram commands & inline pickers; fail-closed Decision Engine (Levels A/B/C with negation-aware screening & single-use approvals); dynamic `execution_profiles` fallback routing; `launch-profiles.json`; setup/bootstrap scripts (`validate-config.js`, `configure-workflows.js`, `bootstrap-n8n.js`); offline & isolated test suite (`npm test`). |
| **Partially Implemented / Needs Configuration** | `/provider test` checks Host Agent `/health` and displays stored registry fields (does not actively probe each vendor API); `/profile test` is an honest stub pending a Host Agent test endpoint; `/cost` tracks compute duration (tokens/USD report `0` = not metered); `codex-nvidia` is a placeholder profile awaiting your API key & model; Host Agent supports POSIX `SIGTERM`/`SIGKILL` cancellation on Linux/macOS, while full PID+creation-time descendant-tree supervision (`Win32_Process`/`taskkill`), `watchdog.ps1`, and the `powershell` runner are Windows-specific; Telegram webhooks require a public HTTPS tunnel (ngrok, Cloudflare Tunnel, or reverse proxy). |
| **Planned / Not Implemented** | OS-level filesystem sandbox / restricted user deny-ACLs (see [Security Policy](SECURITY.md)); per-mission `/runner` CLI override; automated background vendor health poller; Host Agent profile CRUD HTTP API (`POST/PUT/DELETE /profiles`); parallel heavy AI workers; multi-user Telegram RBAC. |

---

## 6. Architecture Overview

```mermaid
flowchart TD
    U["You (Telegram App)"] -->|Commands & button taps| TG["Telegram Bot API"]
    TG -->|HTTPS Webhook via ngrok / Tunnel| N8N["n8n Control Plane (10 Workflows + 15 Data Tables)"]

    subgraph ControlPlane["n8n Control Plane"]
        MAIN["DevelopmentOS v2 - Final\n(Auth Allowlist + 36+ Commands)"]
        DE["Decision Engine\n(Level A / B / C Safety Gate)"]
        AI["AI Reasoning Service\n(OpenRouter LLM)"]
        QP["Queue Processor\n(Profile Selection + Fallback + Reaper)"]
        HB["Mission Heartbeat & Reports"]
        MAIN --> QP
        QP --> DE
        DE --> AI
    end

    N8N -->|HTTP + Bearer Token (127.0.0.1:7477)| HA["Host Execution Agent\n(Node.js, zero deps)"]

    subgraph HostMachine["Your Host Machine"]
        HA --> SUP["Worker Supervisor\n(PID + Creation-Time Ownership)"]
        HA --> LP["launch-profiles.json\n(Env & Codex Profile Expansion)"]
        HA --> RUNNERS["Runners:\nclaude_code · codex · cline · agy\ngit · node · powershell"]
        RUNNERS --> PROJ["Your Project Directories\n(allowedRoot cwd guard)"]
    end

    HA -->|Result, Heartbeat, or Operator Question| N8N
    N8N -->|Reply / Approval Buttons / Progress| U
```

---

## 7. How the System Works

1. **You send a command in Telegram** (for example, `/build ai: add unit tests for auth` or `/build git:status`).
2. **Authentication & Parsing (`wf_main_v2.json`)** verifies your numeric Telegram `user_id` against your allowlist (unauthorized users are dropped silently) and logs a mission row in n8n's `missions` Data Table.
3. **Safety Gate (`wf_decision_engine.json`)** screens both your instruction and output:
   - **Level A**: Routine commands proceed automatically.
   - **Level B**: Errors or complex architecture/refactor tasks consult `DevOS - AI Reasoning Service` (fails closed to pause if unavailable).
   - **Level C**: Destructive commands (`rm -rf`, `git reset --hard`, `.env`, `format C:`, PowerShell destructive aliases) and all `/deploy` commands pause and send you **Approve / Reject** inline buttons in Telegram. Approvals are single-use.
4. **Profile Selection & Execution (`wf_queue_processor.json` -> `agent.js`)** selects the highest-priority enabled, healthy, configured profile from `execution_profiles` + `launch-profiles.json`, enforces heavy-worker and RAM gates, and spawns the runner with `shell: false` and an adaptive per-command timeout.
5. **Supervision & Human-in-the-Loop**: `DevOS - Mission Heartbeat` sends progress updates every 2–3 minutes while a task runs. If an AI runner needs clarification, it emits the **Operator Bridge** marker and pauses; you reply with `/reply <mission_id> <answer>` to resume the exact same session.
6. **Fallback & Completion**: If a provider fails or hits a rate limit, the Queue Processor puts that profile in cooldown and automatically retries on the next eligible profile — or parks the mission in `Waiting` and auto-requeues it once a profile recovers. Full logs are saved under `execution/host-agent/logs/`.

---

## 8. Provider Registry & Model Registry Explained

Two concepts make DevelopmentOS easy to configure once you see how they relate:

> **Provider** = Where the AI service comes from (for example: OpenRouter, Anthropic, Ollama, NVIDIA NIM).
> **Model** = Which specific AI brain you want to use through that service (for example: `nvidia/nemotron-3-ultra-550b-a55b:free` or `llama3.2`).

In DevelopmentOS, configuration is split cleanly across three registries:

| Registry | Where It Lives | Telegram Command | What It Controls |
|---|---|---|---|
| **Provider Registry** | n8n Data Table `provider_registry` | `/provider`, `/provider list`, `/provider set <name>`, `/provider health`, `/provider test` | Vendor-level list of AI services, limits, status, and active preference (`settings.provider`). |
| **Model Registry** | n8n Data Table `model_registry` + live OpenRouter catalog | `/models`, `/model`, `/model <id>` | Available models, context sizes, free/paid tags, and the active model used by `/ask` and the Decision Engine (`settings.model`). |
| **Execution Profiles + Launch Profiles** | n8n Data Table `execution_profiles` + `execution/host-agent/launch-profiles.json` | `/profiles`, `/profile add\|edit\|enable\|disable\|priority\|remove` | Concrete runnable combinations of **Runner + Provider + Auth Env Var + Model** that drive automatic fallback in the Queue Processor. |

For step-by-step instructions on adding providers, configuring API keys, using free/local models, and handling deprecated models, read the full **[Provider & Model Registry Guide](docs/PROVIDER-MODEL-REGISTRY.md)**.

---

## 9. Telegram Control

You control DevelopmentOS through **your own Telegram bot** created with `@BotFather`:

- **Check & Monitor**: `/ping`, `/status`, `/health`, `/queue`, `/missions`, `/history`, `/logs`, `/runners`, `/report`, `/cost`, `/memory`, `/time`, `/settings`
- **Run & Schedule Work**: `/build`, `/create`, `/audit`, `/deploy`, `/direct`, `/ask`, `/templates`, `/schedule`, `/scheduled`, `/postpone`, `/reschedule`, `/unschedule`, `/jobs`
- **Control & Human-in-the-Loop**: `/approve`, `/reject`, `/reply`, `/abort`, `/pause`, `/resume`, `/retry`
- **Providers & Models**: `/provider`, `/model`, `/models`, `/profiles`, `/profile`, `/projects`
- **Notes**: `/idea`, `/ideas`, `/checkpoint`, `/checkpoints`, `/start`, `/help`

Every command is locked to your numeric Telegram user ID (`from.id`, never `@username`). See [`telegram/commands.md`](telegram/commands.md) and [`docs/SETUP-GUIDE.md#2-telegram-bot-setup-10-steps`](docs/SETUP-GUIDE.md#2-telegram-bot-setup-10-steps).

---

## 10. n8n Integration

n8n is the **workflow engine and state store** for DevelopmentOS:
- **10 canonical workflows** live in [`workflows/`](workflows/).
- **15 n8n Data Tables** store missions, settings, provider/model/runner/profile registries, execution logs, session memory, ideas, checkpoints, and schedules — no separate external database server is required.
- You can run n8n **natively via npm** (`npm install -g n8n`, recommended for machines with <= 8 GB RAM) or via the included optional **[`docker-compose.yml`](docker-compose.yml)**.
- Use `node scripts/bootstrap-n8n.js --import` to automatically create all 15 Data Tables, seed starter rows, bind IDs into the workflows, and import them into your own n8n instance.

---

## 11. ngrok Integration (and Alternatives)

Telegram delivers bot messages to n8n via an **HTTPS webhook**. If you run n8n on your personal computer behind a home router, Telegram cannot reach `http://localhost:5678` directly.

- **ngrok** creates a secure HTTPS tunnel from a public URL (`https://<your-domain>.ngrok-free.dev`) to `localhost:5678`.
- **Alternatives**: You can use **Cloudflare Tunnel** (`cloudflared`), **Tailscale Funnel**, or a reverse proxy (Caddy/Nginx) on a VPS instead — ngrok is **not** locked in. Just set `WEBHOOK_URL` in `.env` to whichever HTTPS endpoint forwards to n8n.
- **Local-only / No Telegram**: If you only want to run and test the Host Execution Agent locally over HTTP (`127.0.0.1:7477`), you do **not** need ngrok or Telegram at all.

---

## 12. Installation

### Prerequisites

- **Node.js 18+** (tested on Node 20/24; zero external npm packages required for the Host Agent & scripts)
- **n8n 2.x** (native npm install or Docker via `docker-compose.yml`)
- **Windows** for full Host Execution Agent features (`Win32_Process` descendant-tree supervision, `watchdog.ps1`, `powershell` runner). *(n8n workflows run on any OS; the Host Agent also runs on Linux/macOS with POSIX `SIGTERM`/`SIGKILL` cancellation & timeout termination — see [Linux/macOS adaptation notes](docs/ARCHITECTURE.md#d-adapting-the-host-agent-for-linux--macos).)*
- At least one **AI provider** (e.g., free OpenRouter account, local Ollama, or Claude Code / Codex CLI)
- Your own **Telegram bot** (via `@BotFather`) if using Telegram control

### Option B: Container Package (GitHub Container Registry — GHCR)

DevelopmentOS publishes a verified, non-root OCI container package (`node:22-alpine`) containing the unified `developmentos` CLI, preflight validator, workflow configurator, n8n bootstrapper, and Host Execution Agent:

```bash
# Pull the latest verified package from GHCR
docker pull ghcr.io/rizvee355/developmentos:latest

# Inspect CLI help and validate bundled canonical workflows
docker run --rm ghcr.io/rizvee355/developmentos:latest help
docker run --rm ghcr.io/rizvee355/developmentos:latest validate

# Run the clean-environment test suite inside the container
docker run --rm ghcr.io/rizvee355/developmentos:latest test
```

*(Note: For host-level Windows CLI execution such as `claude_code` or `powershell` against local repositories, run the Host Agent natively with `node bin/developmentos.js agent` or `npm run agent`.)*

### Quick Start (Source Clone)

```bash
# 1. Clone the repository
git clone https://github.com/Rizvee355/DevelopmentOS.git
cd DevelopmentOS

# 2. Create your local config files (both are gitignored)
cp .env.example .env
cp execution/host-agent/config.example.json execution/host-agent/config.json

# 3. Generate a 64-character hex bearer token for the Host Agent
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

4. Paste the generated token into `execution/host-agent/config.json` (`"token"`) and set `"allowedRoot"` to the folder containing your projects (for example, `C:\\Projects`).
5. Fill in `.env` with your own `DEVOS_TELEGRAM_USER_ID`, `WEBHOOK_URL`, `N8N_API_KEY`, and any AI provider API keys (`OPENROUTER_API_KEY`, etc.).
6. Validate your configuration:

```bash
npm run validate
```

7. Start n8n (either natively or with `docker compose up -d`), then bootstrap all 15 Data Tables and import the 10 workflows into your n8n instance:

```bash
# Preview what will be created (no changes made)
node scripts/bootstrap-n8n.js --dry-run

# Create Data Tables, seed starter registries, configure workflows, and import them
node scripts/bootstrap-n8n.js --import
```

*(Prefer manual import? Run `npm run configure` to write ready-to-import files to `workflows/configured/` without calling the n8n API.)*

8. In the **n8n UI**, create your three credentials (`Telegram account`, `OpenRouter account`, and `Host Agent Token` as HTTP Header Auth with Header Name `Authorization` and Value `Bearer <your-token>`), bind them in the imported workflows, and activate all workflows (except `DevOS - Setup Utilities`, which is manual).

---

## 13. Beginner-Friendly Setup

If you are setting up Telegram bots, API keys, n8n, or ngrok for the first time, follow the step-by-step **[Beginner Credential & Setup Guide](docs/SETUP-GUIDE.md)**. It explains every account, credential, and environment variable in plain English with zero assumptions.

---

## 14. Running the Application

1. **Start the Host Execution Agent** (in its own terminal):
   ```bash
   npm run agent
   ```
   Verify it is listening (replace `<YOUR_TOKEN>` with your token from `config.json`):
   ```powershell
   Invoke-RestMethod http://127.0.0.1:7477/health -Headers @{ Authorization = "Bearer <YOUR_TOKEN>" }
   ```
2. **Start n8n** (native `n8n start` with `.env` loaded, or `docker compose up -d`).
3. **Start your HTTPS tunnel** (e.g., `ngrok http 5678` or `cloudflared tunnel`) if using Telegram webhooks.
4. **Test from Telegram**: Send `/ping`, then `/health`, then `/build git:status`.

---

## 15. Example Workflows

```text
# Verify connectivity & host health
/ping
/health
/runners

# Run a safe local command inside your allowedRoot
/build git:status

# Run an AI coding mission with automatic provider fallback
/build ai: inspect package.json and summarize the scripts

# Ask a quick question via OpenRouter (uses your active /model)
/ask Explain the difference between git rebase and git merge

# Switch models or inspect free OpenRouter models
/models
/model

# Inspect and adjust execution profile fallback priority
/profiles
/profile priority OpenRouter 2

# Schedule a task for later
/schedule 2h /build git:status

# Answer a paused mission (Operator Bridge) or cancel a running mission
/reply M-482910 Use PostgreSQL for the migration
/abort M-482910
```

---

## 16. Customization & Extension

DevelopmentOS is designed to be modified without reverse-engineering:
- Add a new AI provider or model without editing code via n8n Data Tables or `execution/host-agent/launch-profiles.json`.
- Add new command timeout tiers by editing `timeoutPolicy.byCommand` in `execution/host-agent/config.json`.
- Add new CLI runners in `RUNNERS` / `PROBES` inside `execution/host-agent/agent.js`.
- Add new Telegram commands in `workflows/wf_main_v2.json`.

See the complete **[Architecture & Extension Guide](docs/ARCHITECTURE.md)**.

---

## 17. Security & Privacy

- **Fail-closed defaults**: The Host Agent refuses to start without a real bearer token; unconfigured workflow templates reject all Telegram users (`allowedIds = []`); the Decision Engine fails closed if unavailable.
- **No secrets in git**: `.env`, `execution/host-agent/config.json`, `workflows/configured/`, and n8n credential exports are gitignored.
- **Important caveat**: `allowedRoot` restricts only the spawned working directory (`cwd`) — it is **not** a filesystem sandbox. Read [`SECURITY.md`](SECURITY.md) before enabling autonomous coding runners (`claude_code`, `cline`, `agy`) on a machine containing sensitive personal keys.

---

## 18. Limitations and Roadmap

**Current limitations:**
- Host Agent (`agent.js` + `worker-supervisor.js`) includes POSIX `SIGTERM`/`SIGKILL` fallback for `POST /cancel` and timeouts on Linux/macOS, but full PID+creation-time descendant-tree supervision (`Win32_Process`/`taskkill`), `watchdog.ps1`, and the `powershell` runner remain Windows-specific.
- `allowedRoot` is a `cwd` check, not an OS sandbox (only `codex` runs inside `--sandbox workspace-write`).
- `/provider test` and `/profile test` do not yet perform live per-vendor API probes.
- `/cost` tracks compute duration only (`$0.00` means not metered).
- Telegram inline button menus cap at 6 buttons per prompt (n8n fixedCollection limit).
- Heavy AI workers run 1 at a time by design (`maxHeavyConcurrent: 1`) to protect 8 GB laptops from RAM exhaustion.

**Roadmap / Community Extension Ideas:**
- Cross-platform POSIX process supervisor for Linux/macOS Host Agents.
- OS-level restricted user / container sandbox isolation guide.
- Live per-provider health probe endpoint on the Host Agent (`POST /profiles/:name/test`).
- Per-mission `/runner` override and token/cost metering for API-backed runners.

---

## How DevelopmentOS Compares

| Capability | DevelopmentOS (Self-Hosted) | Raw Claude Code / Codex CLI | DIY n8n / `n8n-claw` Templates | `n8n-io/nod` / Cloud Agents (OpenHands) |
|---|---|---|---|---|
| **Control Interface** | Private Telegram bot (36+ commands + inline buttons) + HTTP API | Local terminal only | Telegram/chat -> ad-hoc LLM prompts | Local desktop UI or cloud web UI |
| **Multi-Provider Fallback** | Automatic cooldown-aware fallback across `claude_code`, OpenRouter `:free`, and local Ollama | Manual switching between CLIs/keys | Usually pinned to 1 API provider | Varies; often single provider or paid cloud |
| **Pre-Execution Safety Gate** | Fail-closed 3-tier Decision Engine (Level A/B/C) + single-use Telegram Approve/Reject | Interactive terminal prompts only (breaks headless runs) | Typically none or prompt-only | Sandbox containers or human PR review |
| **Human-in-the-Loop Pause** | Operator Bridge pauses cleanly and resumes exact session via `/reply` | Blocks stdin when headless | Stateless follow-up messages | Web chat session |
| **Low-RAM Serialization** | Built-in heavy concurrency = 1 + free-RAM guard + light-task pass-through | No queue or RAM gate | No host process supervisor | Heavy Docker/cloud footprint |
| **Infrastructure & Cost** | Apache-2.0, zero external DB (n8n SQLite), zero npm deps in Host Agent | Per-CLI subscription/API | Often requires Supabase/Postgres | Cloud billing or high local RAM |

---

## Frequently Asked Questions

### What is DevelopmentOS?
DevelopmentOS is a self-hosted, Apache-2.0 open-source control plane that coordinates AI coding CLIs (Claude Code, Codex, Cline, Antigravity) and local tools (Git, Node.js, PowerShell) from your own Telegram bot using n8n workflows and a zero-dependency Node.js Host Execution Agent. It is not a commercial SaaS product and is unrelated to `dev-os.app`.

### Can I run DevelopmentOS with free LLM providers?
Yes. DevelopmentOS supports free-tier OpenRouter models (`:free`) for `/ask`, Level B safety reasoning, and Codex coding profiles, as well as local offline Ollama (`llama3.2`) with zero API keys. Free-tier rate limits, model availability, and quotas are controlled by each provider, so DevelopmentOS uses automatic cooldowns and fallback profiles when limits are hit.

### How does DevelopmentOS keep autonomous coding agents safe?
Every incoming Telegram command is restricted to your numeric Telegram user ID (`from.id`). Queued tasks pass through a fail-closed 3-tier Decision Engine before execution: destructive shell/git patterns (including `rm -rf`, `git:reset --hard`, `.env`) and all `/deploy` commands pause and send single-use Approve/Reject buttons in Telegram. All runners spawn with `shell: false`, and the Host Agent requires a 64-hex Bearer token on `127.0.0.1:7477`. Note that `allowedRoot` restricts `cwd` only and is not an OS filesystem sandbox (see [`SECURITY.md`](SECURITY.md)).

### Does DevelopmentOS require ngrok or Docker?
Neither is mandatory. Telegram webhooks require a public HTTPS endpoint forwarding to n8n — you can use ngrok, Cloudflare Tunnel (`cloudflared`), Tailscale Funnel, or a VPS reverse proxy. n8n can run natively via `npm install -g n8n` (recommended for <= 8 GB RAM) or via the included [`docker-compose.yml`](docker-compose.yml).

### Does DevelopmentOS work on Linux and macOS?
The n8n control plane runs on any OS. As of `v0.5.1`, the Host Execution Agent also runs on Linux/macOS with POSIX `SIGTERM`/`SIGKILL` cancellation and timeout support (verified on `ubuntu-latest` CI and inside the `ghcr.io/rizvee355/developmentos` container). Full PID+creation-time descendant-tree supervision (`Win32_Process`), `watchdog.ps1`, and the `powershell` runner remain Windows-specific.

### How is DevelopmentOS licensed and packaged?
DevelopmentOS is licensed under the permissive **Apache License 2.0** (`LICENSE`), distributed via GitHub source (`npm run agent` / `node bin/developmentos.js`) and as an OCI container package at `ghcr.io/rizvee355/developmentos`.

---

## 19. Contributing

Contributions are welcome! Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) and run `npm test` before submitting a pull request.

---

## 20. License

DevelopmentOS is licensed under the **[Apache License 2.0](LICENSE)** — a permissive open-source license that allows personal, academic, and commercial self-hosted use, modification, and redistribution with attribution and an explicit patent grant.

---

## 21. Showcase Website

Explore the interactive, view-only product showcase (mission trace, command explorer, and architecture overview):

**[https://assistant.dev-os.tech/](https://assistant.dev-os.tech/)**

---

## 22. Support & Issue Reporting

- **Bug reports & feature requests**: [GitHub Issues](https://github.com/Rizvee355/DevelopmentOS/issues) (never paste API keys, tokens, or personal IDs into issues).
- **Security vulnerabilities**: See [`SECURITY.md`](SECURITY.md) for private disclosure instructions.
