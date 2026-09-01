# DevelopmentOS — Future Backlog (post-v2.1)

**Created:** 18th July 2026 · **Status:** DEFERRED — none of this is implemented
**Policy:** v2.1 is feature-frozen. Everything below is recorded so it is not lost, and
explicitly **not built**. Do not implement any of it without lifting the freeze.

---

## How to read this

Items are grouped by whether they are **blocked on missing infrastructure** (the architecture
exists, the behaviour cannot be built yet) or **genuinely new scope** (would expand v2.1).

The routing items in §1 are a special case: the **architecture, registries, configuration and
logging schema for them were built during the v2.1 completion phase**. Only the provider-specific
*behaviour* is deferred, because it depends on backends that do not exist on this machine.

---

## 1. AI Runner & Provider Routing — BEHAVIOUR ONLY

**What already exists (built, do not rebuild):**
- `provider_registry` — status, auth, health, latency, limits, priority, **fallback_order**
- `model_registry` — provider, context window, cost in/out, availability, health, priority
- `runner_registry` — runner, type, status, health, capabilities, priority, **fallback_order**
- `settings` table as central configuration (`provider`, `model`, `queue_paused`)
- `/settings` central operator dashboard, `/provider`, `/model` switching
- **Mission logging schema**: `mission_memory` carries `provider`, `model`, `selection_reason`,
  `fallback_events`, `tokens_in`, `tokens_out`, `cost_usd`
- The executor already writes `runner` and an honest `selection_reason`
  ("static config — automatic routing not implemented")

### 1.1 Time-window provider switching (Pro ↔ API)
| Field | Value |
|---|---|
| **Priority** | High (first thing to build when unblocked) |
| **Reason** | Use the Claude Pro subscription quota 05:00–14:00 UTC+6 before spending API credit |
| **Expected value** | Direct cost saving; no operator action needed to switch by time of day |
| **Dependencies** | **A Claude Pro backend wired into the `claude_code` runner**, and a **CodeMeF (Anthropic-compatible) API endpoint + credential**. Neither exists on this machine today. |
| **Complexity** | Medium — the registry/config/logging scaffolding is already in place; this is a selector function plus a credential switch |
| **Design note** | Keep **Claude Code as the runner in both windows**; only the provider/auth backend changes. Environment, MCP servers, skills and prompts stay identical — this is the simpler and more reliable split. |

### 1.2 Automatic fallback chain
| Field | Value |
|---|---|
| **Priority** | High |
| **Reason** | A mission must never be silently abandoned when a provider fails |
| **Expected value** | Resilience; unattended overnight operation |
| **Dependencies** | 1.1, plus `codex login` for the codex tier |
| **Complexity** | Medium |
| **Intended order** | 1. Claude Code → Claude Pro (05:00–14:00 UTC+6) → 2. Claude Code → CodeMeF API (Opus 4.8) → 3. Claude Code → CodeMeF API (Sonnet) → 4. Codex (configured cloud provider) → 5. **Mission enters `Waiting`, operator notified with the failure reason** |
| **Note** | `fallback_order` columns already exist in both `provider_registry` and `runner_registry` to drive this. A `Waiting` status would need adding to the mission lifecycle — today the terminal states are Completed/Failed/Rejected/Cancelled. |

### 1.3 `/runner` operator override
| Field | Value |
|---|---|
| **Priority** | Medium |
| **Reason** | Spec calls for `/provider`, `/model`, `/runner` overrides. The first two exist; `/runner` does not. |
| **Expected value** | Manual pinning of a runner for one mission |
| **Dependencies** | Per-mission override scope (today `/provider` and `/model` set global config, not per-mission) |
| **Complexity** | Medium — needs a per-mission override field, not just a settings row |

### 1.4 Token & cost capture
| Field | Value |
|---|---|
| **Priority** | Medium |
| **Reason** | `/cost` can only report compute time; no configured backend exposes token usage |
| **Expected value** | Real spend visibility instead of "not metered" |
| **Dependencies** | An API-based provider that returns usage (CodeMeF or OpenRouter with credit). The Claude Code CLI does not expose tokens. |
| **Complexity** | Low once a metering provider exists — the columns are already there |

---

## 2. Blocked on operator action (not development work)

### 2.1 Codex — RESOLVED 2026-07-19 (superseded)
**Codex now executes.** The original diagnosis ("no backend session") was WRONG: `auth.json` was
valid all along (`auth_mode: chatgpt`). The real cause was `~/.codex/config.toml` pinning
`model = 'gemma4'` + a dead local Ollama endpoint, which bypassed the login entirely.
`OPENAI_API_BASE` / `OPENAI_API_KEY` / `CODEX_MODEL` are **not read by codex** at all.
Verified end-to-end via the `codex-ollama` launch profile (exit 0). See
`CODEX-DIAGNOSIS-2026-07-19.md` and `ARCHITECTURE-Launch-Profiles.md`.
Codex still holds the **only genuine filesystem sandbox** (`--sandbox workspace-write`).

**Remaining, genuinely blocked:** the ChatGPT account rejects every codex model slug
("not supported when using Codex with a ChatGPT account") — a plan entitlement limit, not a config
error. To use Codex against a remote provider, supply a CodeMeF / OpenRouter / NVIDIA key; the
profiles are already written and refuse to launch with the exact missing variable named.

### 2.2 OpenRouter credit
Account has no credit; free tier is ~20 req/min, ~50 req/day. When the reasoning service is
unavailable the Decision Engine **fails closed** — correct, but Level B/C missions then stall in
`Pending Approval` for an infrastructure reason rather than a judgement.

---

## 3. Security hardening (highest real-world value)

### 3.1 Restricted user + deny-ACLs for the Host Agent
| Field | Value |
|---|---|
| **Priority** | **Highest of anything in this file** |
| **Reason** | `allowedRoot` validates only the `cwd` passed to `spawn`. It is **not a sandbox** — a mission can reach any absolute path (proven: a mission with cwd inside allowedRoot read `C:\Users\HP\.ssh`). Combined with decision **D-011** (`claude_code --dangerously-skip-permissions`, `cline --auto-approve`), an approved mission has full machine access. |
| **Expected value** | Turns "approved mission" from "full machine access" into a bounded blast radius |
| **Dependencies** | Operator approval to change how the agent runs; a dedicated Windows user |
| **Complexity** | Medium — create restricted user, deny-ACL `~/.ssh`, `~/.aws`, `~/.claude`, n8n data dir, run agent as that user, re-verify all 6 runners |
| **Why deferred** | Changes how the agent is launched and could break every runner if done carelessly. Needs a deliberate session, not a freeze-phase drive-by. |

---

## 4. Genuinely new scope — do not build

Recorded only so they are not re-proposed as if new.

| Item | Priority | Reason deferred | Complexity |
|---|---|---|---|
| Multi-agent collaboration | Low | Expands the execution model; v2.1 is single-mission-at-a-time by design | High |
| Autonomous planning / self-directed missions | Low | Removes the human gate that is currently the main safety control | High |
| Cross-agent shared memory | Low | Explicitly excluded from v2.1 scope | High |
| Advanced routing heuristics (load/cost-aware) | Low | §1 must exist and be trusted first | Medium |
| New AI providers beyond the registry | Low | Registry already makes adding one a single row — no code work pending | Low |
| New execution engines | Low | Host Agent is sufficient; a second engine reintroduces the duplication just removed | High |
| Parallel mission execution | Low | Queue is deliberately serial; concurrency needs new locking and a rewritten reaper | High |
| Dynamic inline-button count | Low | Telegram `inlineKeyboard` is a fixedCollection — button count is static at 6 | Medium |
| Files-changed / artifacts in Mission History | Medium | Executor records only exitCode/stdout/stderr. Needs a working-tree diff around each run. **Do not fabricate these fields.** | Medium |
| Backfill history for pre-2026-07-18 missions | Never | The data was never captured. Inventing it would corrupt the record. | — |

---

## 5. Known limitations accepted at freeze

These are **not bugs** and are not scheduled for fixing:

- **Dialogs cap at 6 buttons** — Telegram fixedCollection limit.
- **Memory/duration history starts 2026-07-18** — 150+ earlier missions have null durations and no
  memory rows. Not backfilled by design.
- **Session memory covers queued missions only** (`/build`, `/templates`), not direct commands like
  `/status`, which never enter the queue. The `/memory` empty-state says so.
- **`/missions` shows itself as Running** while executing — every command is a mission; cosmetic.
- **Cost is compute-time only** — `/cost` states explicitly that `$0.00` means "not metered", not "free".
- ~~Runner probes are occasionally slow~~ — **FIXED 2026-07-19.** The `cline` flakiness was an
  open-stdin bug in the probe spawn, not inherent slowness. Now stable at ~2.35s.
