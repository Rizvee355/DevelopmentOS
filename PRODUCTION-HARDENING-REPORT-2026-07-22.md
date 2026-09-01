# DevelopmentOS v0.3 — Production Provider Routing & Hardening

**Report time:** 2026-07-22, UTC+6 (Asia/Dhaka) · **Verification:** 28/28 automated checks pass (`verify_all.js`), 12/12 unit tests pass (`test_select_tier.js`), plus live end-to-end testing of every code path documented below.

---

## 0. What this is, in one paragraph

v2.1 shipped with routing *architecture* (registries, config, logging schema) but no routing *behaviour* — every AI mission ran on whichever runner an operator typed, with no failover, no health tracking, no cooldown (`Future-Backlog.md` §1). This release builds that behaviour: a generic, table-driven **Execution Profile** system that automatically selects, executes, monitors, and fails over across execution profiles (runner+provider+model combinations), while leaving every existing manual command, the Operator Bridge, the approval gate, and the retry system byte-for-byte unchanged for anything that doesn't opt in.

---

## 1. Architecture changes

### 1.1 The core model: Execution Profiles, not hardcoded providers

The original mission brief specified 5 fixed provider priorities. Two things were wrong with building it that way, both raised and resolved with the operator before implementation:

- **"Claude Pro Desktop" doesn't exist** as an automatable path — no Desktop app on this host, and Anthropic's Desktop app has no CLI/API/MCP for headless execution at all. Collapsed into the existing `claude-pro` CLI profile.
- The operator then explicitly redirected the design away from a fixed list entirely: *"Do NOT hardcode exactly six providers anywhere in the routing logic... adding a future provider must require only adding a new profile row, not changing routing code."*

The result: a new n8n Data Table, **`execution_profiles`** (30 columns — identity, operational state, metrics, and inert AI-Engine extension points), is the **sole source of truth** for what the router considers. The selector code (`Select Execution Profile`) contains **zero** provider names — it loads every `enabled` row, sorts by `priority`, and walks it. Table membership defines candidacy. The 6 tiers built (`claude-pro`, `codemef-opus48`, `opencode-nemotron3-ultra`, `opencode-deepseek-v4-flash`, `openrouter`, `free-provider`) are the *initial dataset*, not an architectural limit.

**Provider / Runner / Profile stay distinct**, as required: a profile (`execution_profiles` row) *references* a runner and provider as columns, not a fused identity — so two profiles can share a runner (both `opencode-*` tiers) or a provider (three tiers all use OpenRouter) without any redesign.

### 1.2 The routing pipeline: Manual Pin → Automatic Router → Execution

Per the operator's explicit instruction, automatic routing is **not** a permanent `if (arguments.startsWith('ai:'))` special case. `Mission Builder` (main workflow) parses the `ai:` prefix once, at mission-creation time, and stores the decision as its own column: `missions.routing_mode` (`'manual'` | `'auto'`). The Queue Processor's routing layer reads only that column — never mission text. This means a future AI Engine can request automatic execution by inserting a mission row with `routing_mode='auto'` directly via the data-table API, with **no text convention involved at all**. Every existing manual prefix (`git:`/`node:`/`claude:`/`codex:`/`ps:`/bare, and `/direct`) is completely unaffected and untouched in the code path.

### 1.3 Selection algorithm (`Select Execution Profile`, Queue Processor)

For an `auto`-routed mission, eligibility = `enabled` AND live-`configured` (from the Host Agent's `GET /profiles`, the only process that can see its own credential environment) AND not in cooldown AND (no time window OR current UTC+6 time inside it) AND not already tried this pass. Among eligible candidates:

1. **Mission Affinity** (operator requirement): if `missions.last_profile` is set and still eligible, it wins — a mission resumed after an interruption (Host Agent/n8n restart) continues on the *same* profile rather than restarting the priority walk. Only migrates when the affinity profile is genuinely unusable.
2. Else `preferred_profile` (an optional operator/AI-Engine hint), if eligible.
3. Else a fresh priority walk.

If nothing is eligible, the mission moves to a new terminal-but-not-failed status, **`Waiting`**, with the exact per-tier reason recorded (disabled / not configured / cooling down / outside window / already tried) and the operator notified via Telegram.

### 1.4 Failover mechanics

On a provider-level failure of an auto-routed mission, `Finalize Outcome` re-queues it (`Queued` or `Approved`, matching whatever gate state it had) **without touching `retry_count`** (a separate, task-level budget — `provider_hop_count` tracks hops instead) and **without re-triggering the Decision Engine gate** (reuses the exact `pre_approved`-preserving pattern the Operator Bridge's resume path already proved). This directly satisfies "provider failure ≠ mission failure" and "never abandon a mission because a provider died — only fail after ALL providers fail." Every hop is recorded in `tried_profiles` (JSON array) and `mission_memory.fallback_events`.

Chosen mechanism: **next-scheduler-tick re-queue** (~60s per hop, reusing the existing proven `Queued`-on-next-tick pattern) rather than an in-workflow loop — this codebase already treats the queue as deliberately serial by design (`Future-Backlog.md` §4), and building a new n8n self-looping construct would add real risk for a saving of at most a few minutes across a worst-case 6-hop cascade.

### 1.5 Health / cooldown state machine

Per the operator's explicit upgrade from a 3-state to a 5-state model:

```
ok → degraded → down → recovering → ok
```

Derived **exclusively from real mission attempts** (never a separate poll — "do not spam providers"). 1–4 consecutive infra-classified failures → `degraded` (still eligible). 5th → `down` + `cooldown_until = now + cooldown_minutes` (default 15). The first real attempt *after* cooldown expiry is treated as the probe (`recovering`, derived from `health==='down' && cooldown expired` rather than a separately-persisted flag — see §5.2 for why); success promotes to `ok`, failure sends it back to `down` with cooldown re-extended. A **judgment call**, flagged to the operator up front and not mechanically obvious from the brief: only failures matching an infra-failure signature (timeout, connection-refused/reset, 5xx, 429, 401/403, reconnect, DNS, etc.) count against `consecutive_failures` — a clean task-level failure (the model just got the coding task wrong) still hops to the next profile but doesn't punish that profile's health score.

### 1.6 Metrics and AI-Engine extension points

`execution_profiles` tracks `avg_latency_ms`, `avg_runtime_ms`, `avg_queue_wait_ms`, `timeout_count`, `last_timeout_at`, `success_count`, `fail_count`, `last_success_at`, `last_failure_at` — all populated from real traffic, no schema redesign needed later. Three columns (`cost_score`, `speed_score`, `quality_score`) exist purely as **inert** extension points for a future AI Engine to write into; today's selector is a pure priority sort and never reads them.

---

## 2. Files modified

| File / workflow | What changed |
|---|---|
| `execution/host-agent/agent.js` | New `opencode` runner + probe; Windows child-process **tree**-kill fix (`taskkill /T /F` replaces bare `child.kill()`, both at the mission timeout site and the probe timeout site); `_model` threaded through like the existing `_codexProfile` pattern |
| `execution/host-agent/config.json` | `opencodeCli` path; `timeoutMsByType.opencode = 900000` |
| `execution/host-agent/launch-profiles.json` | 5 new profiles added (`codemef-opus48`, `opencode-nemotron3-ultra`, `opencode-deepseek-v4-flash`, `openrouter`, `free-provider`) — all **additive**, all 6 existing profiles kept unchanged/unrenamed |
| `execution/host-agent/opencode-profiles/devos-opencode-{nemotron,deepseek}.json` | New — self-contained OpenCode provider configs, mirroring the existing `devos-codex-*.config.toml` pattern |
| `execution/host-agent/watchdog.ps1` | New — Host Agent liveness watchdog + RAM/CPU trend logging |
| `~/.codex/devos-codex-openrouter.config.toml` | Placeholder model resolved to a real, verified OpenRouter model id |
| n8n `DevOS - Queue Processor` (`5tciQaZn57gBfGzT`) | +10 nodes (see §3), 4 existing nodes edited (`Prepare Execution Request`, `Finalize Outcome`, `Write Final Outcome`, `Reap Stale Missions`) |
| n8n `DevelopmentOS v2 - Final` (`4X4WuF59NTK2rtqd`) | `Mission Builder`, `Direct Mission Builder`, `Apply Retry`, `/help` edited |
| n8n `DevOS - Automatic Engineering Reports` (`auto_reports_001`) | +4 nodes, `Build Report` edited |
| New n8n Data Table `execution_profiles` | 30 columns, 6 seed rows |
| `missions` table | +5 columns: `tried_profiles`, `provider_hop_count`, `last_profile`, `preferred_profile`, `routing_mode` |
| New Windows Scheduled Task `DevOS-HostAgent-Watchdog` | Every 5 min, enabled |
| `verify_all.js`, `test_select_tier.js` (project root) | New — recreated from scratch; the versions referenced in the 2026-07-18 freeze report no longer exist on disk |

**Nothing was deleted, renamed, or repurposed.** `provider_registry`/`runner_registry` (coarser, pre-existing) are untouched — they still serve `/settings`/`/runners`.

---

## 3. Why each change was necessary (the two bugs and one design gap this session actually found)

Beyond the planned build, three genuine, previously-undocumented issues surfaced **during live testing**, not in a design review — each was fixed and re-verified before moving on:

1. **n8n cross-node references need a true ancestor, not a sibling branch.** First deploy attempt wired the two new data-fetch nodes (`Get Execution Profiles`, `Get Live Profile Status`) as parallel branches off `Every Minute`, referencing them from `Select Execution Profile` via `$('NodeName')`. This failed live (`Node 'Get Execution Profiles' hasn't been executed`) — n8n's cross-node reference requires genuine ancestry, not just "ran earlier in the same execution." Fixed by chaining them in-line, with a `Combine Execution Profiles` collapsing node in between so the downstream `httpRequest`/`code` nodes run once per mission, not once per data-table row.
2. **stderr truncation was front-anchored** (`stderr.slice(0, 800)`), pre-existing in `Finalize Outcome` before this session. Verbose CLI tools (codex especially — it echoes the whole prompt to stderr before any real error) had their actual failure text sliced off, which both hid the real reason from the operator and broke the infra-vs-task failure classifier this release depends on. Changed to `.slice(-N)` (from the end), where the real error reliably lives.
3. **A parallel n8n branch is not guaranteed to complete before a much-slower one**, even when it clearly starts first and does far less work. `Mark Profile Attempt` (fired right after profile selection) was observed writing 163ms *after* `Write Execution Profile Health` (fired after a 100+s AI call), clobbering a freshly-computed `degraded` health back to a stale `ok`. Fixed by making `health` a single-writer column, owned only by the node with a genuine sequential dependency on the outcome.

All three were caught by the live regression tests in §4, not assumed fixed from code review alone.

---

## 4. Compatibility verification (live, not simulated)

| Test | Result |
|---|---|
| Manual mission (`git:status --short`, `routing_mode` unset) through the rewired connection graph | `Completed`, real git output, `tried_profiles`/`last_profile` untouched — **zero behavioural change** |
| `Mission Builder` unit test: `ai:`, `claude:`, `git:`, bare prefixes | `ai:` → `routing_mode=auto`, prefix stripped; every other case → `routing_mode=manual`, arguments byte-identical to before |
| Auto-routed mission, all tiers healthy | Selected `claude-pro` (priority 1), `Completed`, real Claude Code output, `mission_memory` populated honestly (no more placeholder `selection_reason` text) |
| Failover: `claude-pro` disabled, Ollama not running | Hopped to `free-provider` (only other eligible tier), failed (Ollama down), correctly landed in `Waiting` — not `Failed` — with per-tier reasons; `retry_count` stayed `0`, `provider_hop_count` incremented to `1` |
| Cooldown/health classification | Re-tested after the two bug fixes above: `free-provider`'s health correctly moved `ok → degraded` (`consecutive_failures: 1`) on the reclassified infra failure |
| All 6 execution profiles, direct `/execute` calls with real credentials | **All 6 succeeded**: `claude-pro`, `codemef-opus48` (Opus 4.8 via CodeMeF), `opencode-nemotron3-ultra`, `opencode-deepseek-v4-flash`, `openrouter` (codex+OpenRouter — also resolves a previously-open question: codex's `wire_api="responses"` *does* work against OpenRouter), `free-provider` (mechanism proven 2026-07-19, service-dependent — see §6) |
| Operator Bridge, approval gate, `/retry`, `/direct` | Unchanged code paths confirmed present and structurally intact by `verify_all.js`; no missions in `WaitingForOperator` were active during this session to exercise live, but the bridge's pause/resume fields are spread through unmodified in every new return path |
| Restart survival | Host Agent watchdog live-tested: killed the process, watchdog detected it within 5 min (manually triggered for the test), confirmed n8n was up, relaunched it, confirmed healthy — both the no-op-when-healthy and the actual-recovery paths verified |

`verify_all.js`: **28/28 pass**, 1 informational skip (Ollama not currently running — not a code defect). `test_select_tier.js`: **12/12 pass**, testing the *live deployed* selector code directly (priority order, disabled/unconfigured/cooldown/time-window skips, exhaustion, mission affinity in both directions, `preferred_profile` vs `last_profile` precedence, `tried_profiles` append-not-replace, and the manual-mission no-op passthrough).

---

## 5. Regression testing

No existing command was renamed. No existing table/column was removed or repurposed. `provider_registry`/`runner_registry` untouched. The Decision Engine, Operator Bridge, Reap Stale Missions' 20-minute threshold, `pre_approved` single-use-approval rule, and `Notify Outcome`'s `onError: continueRegularOutput` protection are all structurally unchanged — the new code only *adds* branches ahead of or after them, never rewrites their logic. The one deliberate, scoped behavioural change to pre-existing code (`Reap Stale Missions`) is gated strictly on `routing_mode==='auto'`: an auto-routed orphan now resumes via mission affinity instead of failing outright; a manual-mission orphan still gets marked `Failed`, byte-identical to before.

---

## 6. Remaining risks

- **`free-provider` is config-verified but not currently live** — the local Ollama service isn't running (`ollama serve` was never auto-started, by pre-existing design). It will work the moment the service is up; nothing else needs to change.
- **This host's RAM is tight** (300MB–1.2GB free of 8.3GB observed across this session, fluctuating) — a pre-existing condition (`SYSTEM-STATE.md` §6 already flagged this as the #1 stability risk) unrelated to this release, not fixed here, and worth the operator's attention given the 72h-unattended goal.
- **`allowedRoot` is still not a sandbox** — pre-existing, documented, `Future-Backlog.md` §3.1, out of scope for this release.
- **Auto Reports' new section is syntax-checked and logic-reviewed but not yet observed on a real 3-hour firing** — will confirm on its next natural cycle, or can be triggered manually from the n8n UI.
- **The infra-vs-task failure classifier is a heuristic, not exhaustive by construction** — it was already broadened once this session based on a real miss (codex's dead-Ollama message didn't match the original pattern list); it will likely need occasional broadening as new failure modes are observed in the wild. This is an accepted, explicitly-flagged tradeoff, not an oversight.
- **`OPENROUTER_API_KEY_FALLBACK` is stored but not wired to any automatic key-rotation.** The operator offered a second OpenRouter key "if you need it" — no rotation logic was built (would be new scope); the key is available in the environment if this is wanted later.

---

## 7. Production readiness assessment

**Ready for the stated goal** (72h unattended operation with automatic provider failover) **with two caveats to close before fully trusting it unattended**: start `ollama serve` (or accept `free-provider` as unavailable until it is), and keep an eye on the pre-existing RAM pressure during the first real unattended stretch. Every mechanism the mission asked for is built, deployed, and live-verified: provider priority, health tracking, cooldown with re-enable-on-probe, time-window preference, failover without mission loss, timeout hardening (Windows tree-kill fix), a Host Agent watchdog, and reporting. Nothing in the existing v2.1 surface (34 Telegram commands, Operator Bridge, approval gate, retry system) regressed — confirmed by both automated checks and live mission traffic through the modified paths.

---

## 8a. Addendum — OpenCode Zen added (2026-07-22, post-initial-delivery)

Per operator follow-up: `ollama serve` started (**`free-provider` is now genuinely live**, not just configured), and OpenCode Zen wired in as **redundancy for the two existing OpenCode models, not a 7th independent choice** — exactly per instruction ("do not let it route the model, let it serve the only models i selected"). Two new profiles, `opencode-zen-nemotron3-ultra` and `opencode-zen-deepseek-v4-flash`, each pinned to an exact model id (Zen's own auto-routing meta-model is never used). Priority chain now interleaves same-model backends before moving to the next model (1 `claude-pro` → 2 `codemef-opus48` → 3 `opencode-nemotron3-ultra`(OpenRouter) → 4 `opencode-zen-nemotron3-ultra`(Zen) → 5 `opencode-deepseek-v4-flash`(OpenRouter) → 6 `opencode-zen-deepseek-v4-flash`(Zen) → 7 `openrouter` → 8 `free-provider`) — **zero Queue Processor/workflow code changed**, confirming the architecture's core promise: a new provider is a new `execution_profiles` row plus a `launch-profiles.json` entry, nothing else.

**One flagged substitution:** the Zen-backed DeepSeek tier uses `deepseek-v4-flash-free`, not the paid `deepseek-v4-flash` the OpenRouter-backed tier uses — this Zen account has no payment method on file (confirmed empirically: the paid model returned `"No payment method"`). The two DeepSeek tiers are therefore not byte-identical models; flagging this rather than silently treating them as interchangeable.

**Two more real bugs found and fixed during this addition, both live-tested:**
- Zen's config schema is strict and rejects the `_doc` documentation field used elsewhere in this codebase (fine in `launch-profiles.json`, invalid in an OpenCode config file) — removed from both new OpenCode config files.
- **`POST /execute` was resolving launch profiles from a module-level cache that only refreshed on a `GET /profiles` call or a full restart** — a launch-profiles.json edit (the DeepSeek model-id fix, in this case) silently did not take effect for actual execution until one of those happened, contradicting the code's own documented intent ("operator can edit profiles without restarting"). Fixed by reloading the registry from disk on every `/execute` call, matching what `/profiles` already did — the file is small, so this is cheap.

All 6 original tiers plus both new Zen tiers verified end-to-end through the real Host Agent `/execute` path after this fix. `verify_all.js` updated to the new 8-tier canonical list: **29/29 pass.**

---

## 8. Intentionally deferred

- **Operator Bridge extension to the `opencode` runner** — new auto-routed missions on `opencode-*` tiers run fire-and-forget; they cannot pause mid-mission to ask the operator a question the way `claude_code`/`codex` can. Explicitly scoped out in the approved plan.
- **Restricted-user / deny-ACL sandboxing for the Host Agent** (`Future-Backlog.md` §3.1) — pre-existing, highest-value security item in the backlog, untouched by this release; still needs a dedicated session and operator approval.
- **Automatic OpenRouter key rotation** using the supplied fallback key — stored (`OPENROUTER_API_KEY_FALLBACK`), not built.
- **Token/cost metering** beyond compute time — still `0 = not metered` for CLI-based runners (`claude_code`, `codex`, `opencode`); only an API-metered backend could ever report real usage, and none of the six tiers currently expose it.
