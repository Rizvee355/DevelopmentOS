# Development OS — Provider & Execution Profile Management Commands

> Behavior below confirmed 2026-07-23 by reading the **live** `wf_main_v2.json`
> (fetched directly from the running n8n instance, not the on-disk copy —
> the on-disk copy had drifted ~6 days stale and was missing 61 live nodes,
> including the pre-existing `/provider` command described below) and
> `execution/host-agent/agent.js` directly. See `architecture/decision-log.md`
> entries D-014 (superseded) and D-015 for the full story of how this session
> discovered that drift and the resulting `/provider` vs `/profile` split.

## Two separate concepts, two separate command families

This system keeps two provider-related ideas deliberately separate, backed by
two different Data Tables, with **no merging or cascading between them**:

- **`provider_registry`** (id `eTK9E1lUrjtiS5sn`) — vendor-level. One row per
  upstream AI vendor account (Anthropic, OpenRouter, OpenAI, AWS Bedrock,
  Gemini, ...). Columns: `provider, status, auth, health, latency_ms, models,
  limits, usage_count, cost_usd, priority, fallback_order, notes,
  last_checked`. Driven by the **`/provider`** command. Feeds a `settings`
  table key (`provider`) that names the currently "active" vendor for
  whichever feature reads it (not consumed by mission execution routing).
- **`execution_profiles`** (id `ZmRZgKOcHJ7iMyeI`) — launch-profile-level. One
  row per runnable runner+model+auth combination (`claude-pro`,
  `codex-openrouter`, `free-provider`, ...). Columns: see
  Technical Specifications below. Driven by the **`/profile`** command.
  **This is the table "DevOS - Queue Processor" actually reads** for its
  fully dynamic, health/cooldown/time-window-aware mission routing (its
  `Select Execution Profile` node — no hardcoded tiers, already live).

If you're trying to change which vendor account is preferred for a manual
pick, use `/provider`. If you're trying to change how missions actually get
routed to a runner (enable/disable a specific launch profile, reprioritize
it, add a new one), use `/profile`.

---

## `/provider` — vendor-level registry (`provider_registry`)

**Parsing:** the Telegram command parser splits raw input at the first space
only, so `/provider set OpenRouter` parses as `command="/provider"` +
`arguments="set OpenRouter"`. One Switch rule (`command === "/provider"`)
routes everything into the `Resolve Provider Action` code node, which
branches on the first word of `arguments`.

### `/provider` (bare)
Full registry listing sorted by `priority`, with an inline picker (6 buttons,
tap to `/provider set <name>`) for switching the active vendor. Shows
`status`, `auth`, `health`, `limits` per row, and which one is currently
active (read from `settings.provider`).

### `/provider list`
Same registry, plain text, no inline picker — for when you just want to read
it (e.g. from a context where buttons don't render well).

### `/provider set <name>`
Switches the active vendor (writes `settings.provider = <name>`). Refuses if
`<name>` doesn't match any row, or if the matched row's `status !== 'enabled'`
(replies with the row's `auth`/`notes` explaining why, rather than silently
allowing a broken vendor to become "active").

### `/provider health`
Condensed health view: `provider`, `health`, `latency_ms`, `last_checked` per
row — no `status`/`auth`/`limits` clutter.

### `/provider test [name]`
**Real check, honestly scoped.** Calls the Host Agent's `GET /health` — this
proves the shared execution backend (used by every Host-Agent-routed vendor,
e.g. Anthropic via the `claude_code` runner) is actually reachable — and
reports it alongside each targeted row's stored `health`/`auth`/
`last_checked`. It does **not** probe each vendor's own API individually
(OpenAI, AWS Bedrock, Gemini have no live check wired at all); the reply
says so explicitly rather than fabricating a per-vendor result. With no
`name`, checks all rows.

---

## `/profile` — execution-profile CRUD (`execution_profiles`)

**Parsing:** identical mechanism to `/provider` and for the identical
reason — one Switch rule (`command === "/profile"`), an internal
`Parse Profile Command` node reading the subcommand out of `arguments`, then
an internal `Profile Action Switch` routing to the matching handler chain.
Every command is a single line; everything after the subcommand word is
`key=value` pairs (or a bare `provider` value where noted). There is no
multi-turn interactive wizard.

**Profile identity:** rows are identified by their `provider` column value
(e.g. `OpenRouter`, `Ollama (local)`) — `execution_profiles` has **no distinct
unique `name` column**. If a target matches more than one row,
`enable`/`disable`/`remove`/`priority`/`edit` all refuse to guess and reply
with an "ambiguous provider" error stating how many rows matched.

**Backend:** direct n8n Data Table operations against `execution_profiles`
(id `ZmRZgKOcHJ7iMyeI`) — the same pattern already used for missions/ideas/
checkpoints elsewhere in this workflow. **Not** routed through the Host
Agent's HTTP API: `execution/host-agent/agent.js` only implements
`GET /profiles` (read-only, confirmed via grep); no `POST`/`PUT`/`DELETE
/profiles*` endpoints exist despite `execution/host-agent/
host-endpoint-registry.md` speccing them as if built. That registry doc
remains an unbuilt spec for this feature.

### `/profiles` — List All Profiles
Lists every `execution_profiles` row sorted by `priority` ascending, showing
`provider`, `model`, `runner`, `priority`, `enabled`/`disabled`, `health`.

```
/profiles
```

### `/profile add` — Add New Profile
Single line, `key=value` pairs after `add`. Validates that `provider=` and a
`runner=` from the allowed enum (`claude_code, codex, opencode, powershell,
git, node`) are both present before inserting — missing/invalid values are
rejected with a clear error, not silently defaulted. **No `base_url` or
`api_key` column exists** (see Technical Specifications); nothing receives
those fields even if passed.

```
/profile add provider=OpenRouter runner=codex model=gpt-4-turbo priority=25 enabled=true
```

### `/profile edit` — Edit Existing Profile
`/profile edit <target> field=value ...`. Only fields that actually exist on
`execution_profiles` are supported: `runner`, `model`, `priority`, `enabled`,
`notes`. `base_url=`/`api_key=` are accepted but produce a warning that the
schema doesn't support them.

```
/profile edit OpenRouter priority=30 enabled=true
```

### `/profile enable` / `/profile disable`
Sets `enabled=true`/`false` on the matching row.

```
/profile enable OpenRouter
/profile disable OpenRouter
```

### `/profile remove` — Remove Profile
**Soft delete, not a real delete.** Sets `enabled=false` and
`health='deleted'` — the row itself is not removed (no separate `status`
enum column exists; `health` doubles as the deletion marker).

```
/profile remove OpenRouter
```

### `/profile priority` — Update Priority
Updates the `priority` column. **Uniqueness is NOT enforced** — a known,
flagged gap; multiple profiles can share a priority number.

```
/profile priority OpenRouter 15
```

### `/profile test` — Test Profile Connection
**Honest stub.** No per-profile connectivity-test endpoint exists anywhere —
the Host Agent implements only `GET /profiles` (read-only). Replies
explaining this is a placeholder pending that endpoint, rather than faking a
result.

```
/profile test OpenRouter
```

---

## Security & Credential Management

- Neither `provider_registry` nor `execution_profiles` has an `api_key` or
  `base_url` column — there is nothing for either command family to
  encrypt, mask, or rotate at this layer today. Any real per-runner secret
  (Telegram, OpenRouter, Host Agent token, Codex login) continues to live
  where it always has — n8n Credentials / Host Agent config /
  `launch-profiles.json` — untouched by `/provider*`/`/profile*`.
- All CRUD is a direct Data Table write, not an HTTP call, so there's no
  credential transmitted over the wire for either feature either way.
- `health` on both tables is a plain text column, set by the commands above
  (or, for `execution_profiles`, also by "DevOS - Queue Processor" as real
  missions run against a profile). **There is no background/automated
  health-check poller** for either table.

## Validation Rules

**`/provider`:** `set` requires an exact, case-insensitive match on an
existing `provider_registry` row with `status === 'enabled'`.

**`/profile add`:**
1. Required: `provider=` and `runner=` (from the fixed enum).
2. `provider` is not declared unique at the schema level — duplicates are
   allowed to exist as separate rows; targeting commands refuse to guess
   when more than one matches, rather than enforcing uniqueness up front.
3. `runner` must be one of `claude_code, codex, opencode, powershell, git,
   node`; invalid values are rejected.
4. Priority uniqueness is NOT enforced.

## Runner Types (the `runner=` field on `/profile add`/`edit`)
Values of the `execution_profiles.runner` column — distinct from `provider`
(an arbitrary label like `OpenRouter` or `Ollama (local)`):
- **claude_code**: Direct Anthropic/Claude API access
- **codex**: OpenAI/Compatible API access
- **opencode**: OpenCode platform integration
- **powershell**: Local PowerShell execution
- **git**: Git operations
- **node**: Node.js execution

## Fallback / routing behavior
**Automatic mission routing is already live** — this was discovered mid-way
through this session's work, not built by it. "DevOS - Queue Processor"'s
`Select Execution Profile` node reads `execution_profiles` for every
`routing_mode='auto'` mission: filters to `enabled=true`, checks live
per-runner configured-status, skips rows in cooldown (`health='down'` and
`cooldown_until` in the future) or outside their configured time window, and
tries candidates in `priority` order, tracking attempts per mission via
`tried_profiles` so a retry doesn't re-try the same failed profile. `/profile
priority`/`/profile enable`/`/profile disable` directly influence this live
routing (they write the same table); `/provider set` does not (it only
changes `settings.provider`, a separate, manually-read preference).

## Technical Specifications

### `execution_profiles` schema
Confirmed from `execution/host-agent/migrations/M-EXECUTION-MIGRATION-01.js`:
```
tier, runner (enum), provider (string, not unique), model, enabled (boolean),
priority (integer, uniqueness not enforced), health (string, also the
soft-delete marker), notes, timeout_count, success_count, fail_count,
consecutive_failures, avg_latency_ms, avg_runtime_ms, avg_queue_wait_ms,
cost_score, quality_score, speed_score, cooldown_minutes, cooldown_until,
last_attempt_at, last_success_at, last_failure_at, last_timeout_at,
last_latency_ms, endpoint_note, time_window_start, time_window_end
```
No `name`, `base_url`, `api_key`, `provider_id`, `health_status` enum, or
`health_check_count`/`health_success_count` — `health` is a plain string.

### `provider_registry` schema
```
provider, status (enabled/disabled), auth, health, latency_ms, models,
limits, usage_count, cost_usd, priority, fallback_order, notes, last_checked
```

---

**Last Updated:** 2026-07-23
**Version:** v0.4.0
**Status:** Implemented and deployed live (n8n workflow "DevelopmentOS v2 -
Final", versionCounter 148) — `/provider` extended with `list`/`health`/
`test`; `/profile` + `/profiles` added new, both verified live via
GET→PUT→re-fetch against the running n8n instance, not just local JSON.
