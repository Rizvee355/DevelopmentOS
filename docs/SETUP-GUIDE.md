# Beginner-Friendly Setup & Credential Guide

This guide walks you through setting up **your own** DevelopmentOS instance from scratch. You will create your own accounts, keys, and bot — you never need access to the author's credentials or infrastructure.

Every credential is explained separately in plain English.

---

## Table of Contents

1. [AI Provider API Keys](#1-ai-provider-api-keys)
2. [Telegram Bot Setup (10 Steps)](#2-telegram-bot-setup-10-steps)
3. [n8n Control Plane Setup](#3-n8n-control-plane-setup)
4. [ngrok & Public Webhooks (and Alternatives)](#4-ngrok--public-webhooks-and-alternatives)
5. [Host Execution Agent Setup](#5-host-execution-agent-setup)
6. [Configuration Reference Table](#6-configuration-reference-table)

---

## 1. AI Provider API Keys

### What is an API key?
An **API key** is a private password that lets DevelopmentOS send prompts to an AI company's servers on your behalf. Never share it, never commit it to Git, and never paste it into public GitHub issues.

### Free Tier vs. Paid Usage
DevelopmentOS works with both **free-tier** and **paid** providers:
- **Free options**: OpenRouter offers `:free` models (rate-limited by OpenRouter, e.g., requests per minute/day), and **Ollama** runs completely free on your own computer with no API key (requires enough RAM for a local model such as `llama3.2`).
- **Paid / subscription options**: Anthropic (`Claude Code` CLI via Pro/API login), OpenRouter paid credits, OpenAI / Codex API, or NVIDIA NIM.

> **Note:** Free-tier limits, model availability, and pricing are controlled entirely by each AI provider — DevelopmentOS does not guarantee unlimited free AI usage.

### Where to obtain keys & how to configure them

| Provider | Official Link | Free Tier? | Where It Goes in DevelopmentOS |
|---|---|---|---|
| **OpenRouter** *(recommended starter)* | https://openrouter.ai/keys | Yes (`:free` models, rate-limited) | 1) n8n UI -> Credentials -> **OpenRouter API** (`OpenRouter account`) for `/ask` & Decision Engine.<br>2) `OPENROUTER_API_KEY` in `.env` / shell env for the `openrouter` / `codex-openrouter` Launch Profile. |
| **Anthropic (Claude Code CLI)** | https://docs.anthropic.com/en/docs/claude-code | Paid subscription or API credits | Log in interactively via `claude` CLI (`claude-pro` profile inherits your CLI login — no key pasted into JSON). |
| **Ollama (Local / Offline)** | https://ollama.com/download | 100% free (local hardware) | No API key needed. Install Ollama, run `ollama pull llama3.2`, start `ollama serve`. Used by `free-provider` / `codex-ollama`. |
| **NVIDIA NIM** *(optional)* | https://build.nvidia.com/ | Free trial credits / API | Set `NVIDIA_API_KEY` in `.env` / shell env and update the model ID in `execution/host-agent/launch-profiles.json` (`codex-nvidia`). |

### How to verify connectivity
1. **Host Agent profiles**: Start the Host Agent (`npm run agent`) and call `GET /profiles` with your bearer token. Each profile reports `"configured": true` when its required environment variable is present (secrets are never returned).
2. **OpenRouter in n8n**: After importing workflows and binding `OpenRouter account`, send `/ask Reply with OK` in Telegram.

---

## 2. Telegram Bot Setup (10 Steps)

Follow these exact steps to create **your own** private Telegram bot:

1. **Open Telegram** (mobile or desktop app).
2. **Search for `@BotFather`** (look for the official blue verified checkmark — do not use unofficial bots).
3. **Create a new bot**: Send `/newbot`, choose a display name (e.g., `My DevelopmentOS`), and choose a username ending in `bot` (e.g., `my_devos_bot`).
4. **Copy the Bot Token**: BotFather will reply with a token that looks like `123456789:ABCdef...`. Keep it secret — anyone with this token can control your bot.
5. **Find your numeric Telegram User ID**:
   - Telegram authorization in DevelopmentOS uses your **numeric user ID** (`from.id`), never your `@username` (usernames can change).
   - Search for `@userinfobot` (or `@RawDataBot`) on Telegram and send `/start`.
   - Copy the numeric `Id` (for example, `123456789`).
6. **Add your User ID to `.env`**:
   ```bash
   cp .env.example .env
   ```
   Set `DEVOS_TELEGRAM_USER_ID=123456789` inside `.env`.
7. **Configure the bot token in n8n**:
   - Open your n8n UI (`http://localhost:5678`).
   - Go to **Credentials -> Add Credential -> Telegram API**.
   - Name it `Telegram account`, paste your BotFather token into **Access Token**, and save.
8. **Configure the webhook URL**:
   - Make sure `WEBHOOK_URL` in your n8n environment points to your public HTTPS URL (see [Section 4](#4-ngrok--public-webhooks-and-alternatives)).
   - Run `node scripts/bootstrap-n8n.js --import` (or `npm run configure` + manual import). This automatically inserts your numeric user ID into `Authentication & Basic Parser` and generates a fresh `webhookId` UUID so Telegram registers the webhook cleanly.
9. **Activate workflows & send a test message**:
   - In n8n UI, bind `Telegram account` to all Telegram nodes and activate `DevelopmentOS v2 - Final` (plus the other active sub-workflows).
   - Open your bot in Telegram and send `/ping`. You should receive an immediate acknowledgement.
10. **Verify access restriction**:
    - Only the numeric user ID(s) in `Authentication & Basic Parser` (`allowedIds`) are accepted. Messages from any other Telegram account are silently dropped and never create a mission.

---

## 3. n8n Control Plane Setup

### What n8n does (and whether it is required)
- **n8n** runs the 10 workflows (Telegram routing, Queue Processor, Decision Engine, AI Reasoning, Heartbeats, Job Scheduler, Reports) and hosts all **15 Data Tables** inside its built-in SQLite database.
- **Required for**: Telegram control, mission queuing, automatic fallback, safety approvals, and scheduled jobs.
- **Optional if**: You only want to use the **Host Execution Agent** (`execution/host-agent/agent.js`) directly over HTTP from your own scripts.

### Option A: Native npm install (recommended on machines with <= 8 GB RAM)
```bash
npm install -g n8n
```
Start n8n with your `.env` values exported (`N8N_USER_FOLDER`, `N8N_PORT=5678`, `WEBHOOK_URL=https://...`, `GENERIC_TIMEZONE=UTC`):
```powershell
$env:N8N_USER_FOLDER = "$PWD\n8n-data"
$env:N8N_PORT = "5678"
$env:WEBHOOK_URL = "https://your-subdomain.ngrok-free.dev/"
$env:N8N_BLOCK_ENV_ACCESS_IN_NODE = "false"
n8n start
```

### Option B: Docker Compose (optional)
```bash
cp .env.example .env
# Edit .env: set WEBHOOK_URL, DEVOS_TELEGRAM_USER_ID, and DEVOS_HOST_AGENT_URL=http://host.docker.internal:7477
docker compose up -d
```

### Bootstrap Data Tables & Import Workflows
1. Open `http://localhost:5678` and complete first-time n8n owner setup.
2. In n8n UI, go to **Settings -> n8n API -> Create an API key**, and paste it into `N8N_API_KEY` in `.env`.
3. Run the automated bootstrapper:
   ```bash
   node scripts/bootstrap-n8n.js --dry-run   # preview first
   node scripts/bootstrap-n8n.js --import    # creates 15 tables, seeds starter rows, configures & imports 10 workflows
   ```
4. In n8n UI, create the three credentials (`Telegram account`, `OpenRouter account`, and `Host Agent Token`), bind them to the imported workflows, and **publish/activate** all workflows except `DevOS - Setup Utilities`.

> **Important n8n rule:** Sub-workflows (`DevOS - Decision Engine`, `DevOS - AI Reasoning Service`) **must be active** to be callable by `DevelopmentOS v2 - Final` and `DevOS - Queue Processor`.

---

## 4. ngrok & Public Webhooks (and Alternatives)

### Why a public HTTPS URL is needed
n8n's `Telegram Trigger` node uses **webhooks** (Telegram pushes incoming messages directly to n8n over HTTPS). Telegram requires a valid HTTPS certificate and cannot connect to `http://localhost:5678` directly.

### Setting up ngrok
1. Create a free account at https://dashboard.ngrok.com/signup.
2. Install ngrok (https://ngrok.com/download).
3. Copy your authtoken from https://dashboard.ngrok.com/get-started/your-authtoken and register it once:
   ```bash
   ngrok config add-authtoken <YOUR_NGROK_AUTHTOKEN>
   ```
4. *(Recommended)* Claim your free static domain in the ngrok dashboard (**Domains -> New Domain**) so your webhook URL stays the same across restarts.
5. Start the tunnel:
   ```bash
   ngrok http --url=<your-static-domain>.ngrok-free.dev 5678
   ```
6. Set `WEBHOOK_URL=https://<your-static-domain>.ngrok-free.dev/` in `.env` and restart n8n.

### Updating webhook URLs
If your public URL ever changes:
1. Update `WEBHOOK_URL` and restart n8n.
2. Toggle `DevelopmentOS v2 - Final` inactive -> active in n8n UI (or re-run `npm run configure` for a fresh `webhookId` UUID) so n8n calls Telegram's `setWebhook` with the new URL.

### Alternatives to ngrok
You do **not** have to use ngrok. Any HTTPS tunnel or reverse proxy works:
- **Cloudflare Tunnel (`cloudflared`)** — free, stable custom domain, no warning banner.
- **Tailscale Funnel** — simple HTTPS forwarding for personal machines.
- **VPS / Reverse Proxy (Caddy or Nginx)** — standard Let's Encrypt HTTPS termination.

---

## 5. Host Execution Agent Setup

The Host Execution Agent (`execution/host-agent/agent.js`) runs natively on your host machine so n8n can safely invoke local tools (`git`, `node`, `powershell`) and AI CLIs (`claude_code`, `codex`, `cline`, `agy`).

1. Copy the config template:
   ```bash
   cp execution/host-agent/config.example.json execution/host-agent/config.json
   ```
2. Generate a strong 64-character hex bearer token:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. Edit `execution/host-agent/config.json`:
   - Set `"token"` to the generated 64-hex string (the agent refuses to start if left as placeholder).
   - Set `"allowedRoot"` to the parent folder of your development projects.
   - Set paths for any AI CLIs you installed (`claudeCli`, `codexEntry`/`codexCli`, `clineEntry`, `agyCli`). Leave unused CLIs blank or default.
4. Create the matching n8n credential:
   - n8n UI -> **Credentials -> Add Credential -> Header Auth** (`httpHeaderAuth`)
   - **Name**: `Host Agent Token`
   - **Header Name**: `Authorization`
   - **Header Value**: `Bearer <exact token from config.json>` *(include the `Bearer ` prefix!)*
5. Validate & start:
   ```bash
   npm run validate
   npm run agent
   ```

---

## 6. Configuration Reference Table

Every variable below is read directly by the actual source code or setup scripts in this repository.

### Environment Variables (`.env.example`)

| Variable | Purpose | Required? | Where to Obtain / Default |
|---|---|---|---|
| `DEVOS_TELEGRAM_USER_ID` | Numeric Telegram user ID authorized to control the bot | Yes (if Telegram enabled) | Message `@userinfobot` on Telegram |
| `N8N_USER_FOLDER` | Directory for n8n's SQLite DB & encryption config | Recommended (native n8n) | Any local folder, e.g. `./n8n-data` |
| `N8N_HOST` | Hostname n8n binds to | Optional | Default: `localhost` |
| `N8N_PORT` | Local HTTP port for n8n | Optional | Default: `5678` |
| `N8N_PROTOCOL` | Local n8n protocol | Optional | Default: `http` |
| `N8N_SECURE_COOKIE` | Set `false` for local HTTP n8n access | Optional | Default: `false` |
| `GENERIC_TIMEZONE` | Timezone for scheduled workflows | Optional | Default: `UTC` (e.g., `America/New_York`) |
| `N8N_BASE_URL` | n8n URL used by `bootstrap-n8n.js` & verification scripts | Required for bootstrap | Default: `http://127.0.0.1:5678` |
| `N8N_API_KEY` | n8n Public API key for `bootstrap-n8n.js` / `verify_*.js` | Required for bootstrap | n8n UI -> Settings -> n8n API |
| `WEBHOOK_URL` | Public HTTPS URL forwarding to n8n for Telegram webhooks | Yes (if Telegram enabled) | ngrok / Cloudflare Tunnel / reverse proxy |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE` | Allows `$env` reads inside n8n Code nodes | Optional | `false` (not needed if using `configure-workflows.js`) |
| `DEVOS_HOST_AGENT_URL` | URL n8n uses to reach the Host Agent | Optional | `http://127.0.0.1:7477` (native) or `http://host.docker.internal:7477` (Docker) |
| `HOST_AGENT_CONFIG` | Custom path to Host Agent `config.json` (useful for tests) | Optional | Default: `execution/host-agent/config.json` |
| `HOST_AGENT_PORT` | Overrides `port` from `config.json` | Optional | Default: `7477` |
| `HOST_AGENT_STATE_DIR` | Directory for worker supervisor state & results | Optional | Default: `execution/host-agent/state` |
| `HOST_AGENT_MIN_FREE_MB` | Overrides minimum free RAM (MB) to launch heavy workers | Optional | Default: `800` |
| `DEVOS_AGY_CLI` | Path override for the optional `agy` CLI runner | Optional | Default: `%LOCALAPPDATA%\agy\bin\agy.exe` or `agy` |
| `OPENROUTER_API_KEY` | API key for OpenRouter Launch Profiles (`openrouter`, `codex-openrouter`) | If using OpenRouter CLI profile | https://openrouter.ai/keys |
| `NVIDIA_API_KEY` | API key for NVIDIA NIM Launch Profile (`codex-nvidia`) | Optional | https://build.nvidia.com/ |
| `NGROK_AUTHTOKEN` | ngrok authentication token (if not saved via `ngrok config`) | Only if using ngrok | https://dashboard.ngrok.com/get-started/your-authtoken |

### Host Agent Configuration (`execution/host-agent/config.example.json`)

| Key | Purpose | Required? | Default / Example |
|---|---|---|---|
| `port` | Port the Host Agent listens on | Yes | `7477` |
| `bindHost` | Interface to bind to (keep `127.0.0.1`!) | Yes | `"127.0.0.1"` |
| `token` | 64-char hex bearer secret authorizing `/execute` & all routes | **Mandatory (fail-closed)** | Generate via Node `crypto.randomBytes(32).toString('hex')` |
| `allowedRoot` | Base directory restricting `cwd` for normal executions | **Mandatory** | `"C:\\path\\to\\your\\projects"` |
| `timeoutPolicy` | Per-command timeout minutes (`defaultMinutes`, `byCommand`) | Recommended | `/direct`: 5, `/review`: 10, `/fix`: 15, `/build`: 45, `/research`: 60 |
| `timeoutMs` / `timeoutMsByType` | Fallback timeouts when no command tier is provided | Optional | `120000` / `900000` |
| `maxHeavyConcurrent` | Max concurrent heavy AI workers | Optional | `1` |
| `minFreeMbForHeavy` | Minimum free RAM (MB) before launching a heavy worker | Optional | `800` |
| `stopGraceMs` | Graceful termination wait before forced process-tree kill | Optional | `8000` |
| `claudeCli` / `codexCli` / `codexEntry` / `clineEntry` / `agyCli` | Executable or Node JS entry paths for installed AI CLIs | Only for runners you use | See `execution/host-agent/config.example.json` |
