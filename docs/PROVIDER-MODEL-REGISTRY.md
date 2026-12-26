# Provider Registry, Model Registry & Execution Profiles

This guide explains how DevelopmentOS organizes AI services, AI models, and automatic fallback — in plain English first, followed by exact commands and configuration files.

---

## The Simple Mental Model

> **Provider** = **Where** the AI service comes from (for example: OpenRouter, Anthropic, Ollama, NVIDIA NIM).
> **Model** = **Which AI brain** you want to use through that service (for example: `nvidia/nemotron-3-ultra-550b-a55b:free` or `llama3.2`).
> **Launch Profile / Execution Profile** = **A complete runnable recipe** tying together a CLI runner (`claude_code`, `codex`), a provider, an authentication variable name, and a model so DevelopmentOS can run and fail over automatically.

Think of it like streaming music:
- **Provider** = the platform (OpenRouter, Anthropic, local Ollama)
- **Model** = the specific track/artist (`nemotron-3-ultra`, `llama3.2`)
- **Execution Profile** = your prioritized playlist of working setups so if #1 hits a rate limit, DevelopmentOS automatically tries #2.

---

## 1. Provider Registry (`provider_registry`)

The **Provider Registry** is the vendor-level list of AI services that DevelopmentOS knows about. It lives in the n8n Data Table `provider_registry`.

### What each row stores
`provider`, `status` (`enabled` / `disabled`), `auth`, `health`, `latency_ms`, `models`, `limits`, `usage_count`, `cost_usd`, `priority`, `fallback_order`, `notes`, `last_checked`.

### Telegram Commands

| Command | What It Does |
|---|---|
| `/provider` | Lists all registered providers sorted by priority and displays up to 6 inline buttons to switch the active vendor preference (`settings.provider`). |
| `/provider list` | Plain-text listing without inline buttons. |
| `/provider set <name>` | Sets the active vendor preference (`settings.provider`). Refuses disabled or nonexistent providers. |
| `/provider health` | Shows condensed health, latency, and `last_checked` columns. |
| `/provider test [name]` | Checks live Host Agent reachability (`GET /health`) and displays each provider's stored registry fields. **Honest scope:** does not yet actively probe individual external vendor APIs (Anthropic/OpenAI/Gemini/Bedrock); stored `health`/`last_checked` fields are not auto-refreshed by a background poller. |

### How to add a provider
1. **In n8n UI**: Open the `provider_registry` Data Table and add one row (no workflow code edits required).
2. **Or via n8n Public API**: `POST /api/v1/data-tables/<provider_registry_id>/rows` with `{ "data": [{ "provider": "Groq", "status": "enabled", "auth": "api_key", "priority": 4, ... }] }`.
3. **Configure credentials**: Store actual API keys ONLY in n8n Credentials (for n8n LLM nodes like `/ask`) or in your shell environment / `.env` (for Host Agent Launch Profiles) — **never** put API keys inside the `provider_registry` Data Table.

---

## 2. Model Registry (`model_registry`) & `/model`

The **Model Registry** tells DevelopmentOS which models are available, their context windows, whether they are free or paid, and which model `/ask` and the Decision Engine should use.

### How model selection actually works in code
In `workflows/wf_ai_reasoning_service.json` (`AI Config`), the active model resolves in this exact order:
1. Explicit caller override (`model` input to sub-workflow)
2. Saved value in n8n Data Table `settings` (`key = "model"`, updated by `/model <id>`)
3. Built-in fallback default (`nvidia/nemotron-3-ultra-550b-a55b:free`)

### Telegram Commands

| Command | What It Does |
|---|---|
| `/models` | Lists rows from the `model_registry` Data Table (context window, free/paid cost, health). |
| `/models <provider>` | Filters `model_registry` to one provider (e.g., `/models OpenRouter`). |
| `/model` | Fetches the live public OpenRouter model catalog (`https://openrouter.ai/api/v1/models` — no key needed for listing), filters to **free, text-output chat models** (`output_modalities` text-only), and displays inline buttons to switch models. |
| `/model <model_id>` | Saves `<model_id>` into `settings.model` immediately for `/ask` and Level B Decision Engine reasoning. |

### Handling unavailable or deprecated models
Free models on OpenRouter rotate over time or hit temporary rate limits (`429`). If `/ask` reports an error:
1. Run `/model` in Telegram to view currently live free text models fetched directly from OpenRouter.
2. Tap a replacement button (or type `/model <new-model-id>`).
3. Update the row in `model_registry` (or `execution/host-agent/launch-profiles.json` for Codex profiles) if a model is permanently retired.

---

## 3. Execution Profiles & Launch Profiles (How Automatic Fallback Works)

For **coding missions** (`/build ai:...`, `/build claude:...`, `/build codex:...`), the Queue Processor (`wf_queue_processor.json`) uses **two paired registries**:

1. **`execution_profiles` (n8n Data Table)** — Controls priority order, enabled/disabled state, health (`ok` / `down` / `recovering`), cooldown timers (`cooldown_minutes`, `cooldown_until`), and optional time windows (`time_window_start` / `time_window_end`).
2. **`execution/host-agent/launch-profiles.json` (on your host)** — Tells the Host Agent *how* to launch each tier: which runner (`claude_code` or `codex`), which environment variable holds the API key (`env_key`), which model ID to use, and (for Codex) which native `--profile` TOML file to pass.

### Included Launch Profiles

| Profile Name | Runner | Provider | Auth Source | Status |
|---|---|---|---|---|
| `claude-pro` | `claude_code` | Anthropic | Interactive `claude` CLI login | Verified |
| `openrouter` / `codex-openrouter` | `codex` | OpenRouter | `OPENROUTER_API_KEY` env var + `$CODEX_HOME/devos-codex-openrouter.config.toml` | Verified |
| `free-provider` / `codex-ollama` | `codex` | Ollama (local) | None (local `http://127.0.0.1:11434`, model `llama3.2`) | Verified |
| `codex-nvidia` | `codex` | NVIDIA NIM | `NVIDIA_API_KEY` env var + `$CODEX_HOME/devos-codex-nvidia.config.toml` | Placeholder |

### Telegram Commands for Execution Profiles

| Command | Example | What It Does |
|---|---|---|
| `/profiles` | `/profiles` | Lists all `execution_profiles` rows sorted by priority. |
| `/profile add` | `/profile add provider=OpenRouter runner=codex model=nvidia/nemotron-3-super-120b-a12b:free priority=5 enabled=true` | Adds a new execution profile row (validates `provider=` and allowed `runner=` enum). |
| `/profile edit` | `/profile edit OpenRouter priority=3 enabled=true` | Updates `runner`, `model`, `priority`, `enabled`, or `notes`. |
| `/profile enable` / `disable` | `/profile disable OpenRouter` | Enables or disables a profile in live routing. |
| `/profile priority` | `/profile priority OpenRouter 2` | Changes fallback priority order (lower number = tried first). |
| `/profile remove` | `/profile remove OpenRouter` | Soft-deletes (`enabled=false`, `health='deleted'`). |
| `/profile test` | `/profile test OpenRouter` | Disclosed stub (Host Agent currently exposes read-only `GET /profiles`, not a per-profile probe endpoint). |

### How Automatic Fallback Flows
When you submit `/build ai: fix the login bug`:
1. `Select Execution Profile` reads all `execution_profiles` rows and calls Host Agent `GET /profiles` to verify live `configured` status (confirming required env vars exist).
2. It filters out disabled profiles, unconfigured profiles, profiles in cooldown, profiles outside their time window, and profiles already tried for this mission.
3. It picks the lowest priority number (honoring `last_profile` or `preferred_profile` affinity when eligible).
4. If the attempt fails, `Finalize Outcome` records the profile in `tried_profiles`, puts the failing profile into cooldown (`Update Execution Profile Health`), and automatically re-queues the mission to try the next eligible profile.
5. If every profile is exhausted, the mission parks in `Waiting` — and `Reap Stale Missions` automatically re-queues it once any profile's cooldown expires.

---

## 4. Using Only Free & Local Providers (Starter Recipe)

Want to run DevelopmentOS with **zero paid subscriptions**?

1. **Create a free OpenRouter account** and get an API key at https://openrouter.ai/keys.
2. **Add `OpenRouter account` in n8n UI** so `/ask` and the Decision Engine use free `:free` models (default: `nvidia/nemotron-3-ultra-550b-a55b:free`).
3. **Install Ollama** (https://ollama.com/download) and pull a tool-calling model:
   ```bash
   ollama pull llama3.2
   ollama serve
   ```
4. **Create Codex native profile files** in `~/.codex/` (see `ARCHITECTURE-Launch-Profiles.md` §3):
   - `~/.codex/devos-codex-openrouter.config.toml` pointing to OpenRouter (`env_key = "OPENROUTER_API_KEY"`, `wire_api = "responses"`)
   - `~/.codex/devos-codex-ollama.config.toml` pointing to `http://127.0.0.1:11434/v1/` (`model = "llama3.2"`, `wire_api = "responses"`)
5. **Disable `claude-pro`** via `/profile disable Anthropic` so DevelopmentOS routes directly to `openrouter` first and falls back to `free-provider` (local Ollama) when OpenRouter rate-limits.

> **Tip:** Codex requires models that support **tool calling**. Verify any free or local model supports tools before assigning it to a Codex launch profile.
