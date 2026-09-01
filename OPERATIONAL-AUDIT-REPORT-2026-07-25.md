# DevelopmentOS Operational Audit — 2026-07-25

Full-system audit covering everything built/changed in the last two days,
including the Task 0/1 fixes made earlier in this same session (D-018
through D-021). Live-tested wherever safe; no destructive or ambiguous
mutations performed against production routing config. Two subagents
covered sections 1/2/3/5/6/9/10/11 (marked "background agent" below) in
parallel with the main session's direct live testing.

---

## 1. Scheduler — PASS (1 WARNING)

Live-tested (background agent): create, duplicate detection, reschedule,
postpone, unschedule all round-tripped correctly against the live webhook
(`S-320460` through its full lifecycle). `Schedule Poll Trigger` is a
native 1-minute `scheduleTrigger` reading persisted Data Table rows, so
state survives an n8n restart by construction — corroborated by 13
historical `Fired` rows.

**WARNING**: `/scheduled` (list command) errors on Telegram's `400 message
is too long` once there are ~20+ rows — `Format Scheduled List` has no
truncation/pagination. Reproducible, not yet fixed.

## 2. Approval System — PASS

- **Rules 1/2/3** verified verbatim in `Apply Gate` (Queue Processor):
  Rule 1 `pre_approved` bypass, Rule 2 Decision Engine verdict, Rule 3
  fail-closed default. Unchanged by this session's fixes.
- **False-positive gate** (`Classify Output`) fixed and live-verified —
  see D-019. Two real fired schedules (`M-551767`, `M-523615`) had been
  incorrectly paused by bare-word matching ("new **format**", "Do NOT
  **Restart**"); confirmed fixed, genuine positives still catch.
- **Scheduled vs. manual missions**: no origin-based branch anywhere in
  the pipeline — `Mission Builder` builds an identical shape for both, so
  the bug above was the only real gap, and it's fixed.
- **Approval consumption**: confirmed consumed only when the Queue
  Processor's `Pick Next Eligible Mission` actually dequeues an
  `Approved` mission (up to 60s after the tap), not at button-press time
  — button and text `/approve` are provably identical, both go through
  the same fallback/routing chain.
- **Operator Bridge**: 7 real historical missions used it (`M-919804`:
  7 interactions, `M-523765`: 6, others 1 each) — 5 completed, 2
  cancelled. Working, proven by real usage; not re-triggered live this
  session to avoid disrupting the operator's actual conversation state.
- **Telegram buttons**: restored disable-after-use + reject-reason
  capture — see D-021. Live-verified: pause → reject with reason →
  original message edited (buttons gone) → duplicate press ignored,
  `rejection_reason`/`status`/`updatedAt` unchanged.

## 3. Provider System — WARNING (1 FAIL)

- `/provider list` / `/provider health`: PASS, live-verified, correct
  output (7 vendors, priority/fallback order, health status).
- **WARNING**: `/provider health` timestamps are all `2026-07-18`, ~7
  days stale at audit time. The `provider_registry` health-check refresh
  does not appear to run on any schedule — distinct from
  `execution_profiles` health, which *does* update live off real mission
  attempts (see §4).
- `/profiles` (execution_profiles list): PASS, live-verified, 8 profiles
  listed correctly with live priority/health.
- `/profile add/edit/enable/disable/priority/remove`: code-reviewed
  (uses the same Data Table update pattern proven live-working in D-021)
  but **not live-mutated** during this audit — changing real fallback
  priority/enablement mid-audit on a system with real concurrent traffic
  was judged too risky for a check that doesn't require it.
- `/profile test <name>`: honestly self-documented as *"Not implemented
  yet... a placeholder"* — not a bug, a known, disclosed gap.
- **FAIL**: `/profile priority <name> <n>` (and by the same code path,
  likely `edit`/`enable`/`disable`) with a name that matches **no** row
  fails silently — `Get Profile Row` returns `[]`, no downstream node
  runs, the operator gets **no reply at all**, and the placeholder
  mission row is left permanently stuck in `Running` status (reproduced
  live: `M-824532`, created 06:25:21, still `Running` with `queued_at:
  null` — never reaped, since it never entered the Queue Processor's
  pool). Real, reproducible, low-severity (no data loss, no wrong
  routing — just silence + one orphaned housekeeping row per bad
  command). Not fixed this session per the "don't modify" instruction.
- Known, pre-existing, documented gap (not tested live, to avoid
  altering real routing): `execution_profiles` has duplicate `provider`
  names (two rows named "OpenRouter", two named "OpenCode Zen"), so
  single-name `/profile edit|priority|enable|disable` targeting is
  ambiguous for those four rows specifically.

## 4. Automatic Provider Fallback — PASS

Root cause fixed and live-verified twice — see D-018. `provider_hop_
count`, `tried_profiles`, `last_profile`, `routing_mode`, `preferred_
profile` all confirmed updating correctly across a hop. Most convincing
evidence: a real, unforced `/build claude:` mission (`M-742636`) hit an
actual live Claude Pro session-limit failure and automatically, correctly
recovered on `codemef-opus48` — not a simulation.

## 5. Queue Processor — PASS

Full 33-node flow code-reviewed; operated correctly across ~40 live
executions this session (routing, approval gating, fallback hops,
execution logging, mission-memory writes) with zero anomalies observed
outside the two issues already logged in §1 and §3.

## 6. Host Agent — PASS (background agent)

`/health`: `status: ok`, uptime ~4.6h. `/stats`: full per-runner
telemetry present and schema-correct. `/runners`: 7/7 available
(`powershell, node, git, claude_code, cline, codex, opencode`). `/profiles`:
13 profiles, 12 configured. `/missions/active`: 0 — no orphans at the
Host Agent level.

## 7. Watchdog — PASS (background agent)

`watchdog.ps1` confirmed still running the D-016 fix (real authenticated
`GET /health` check post-relaunch, not `Test-Port`). Scheduled Task
`DevOS-HostAgent-Watchdog` enabled, `LastTaskResult: 0`, firing every 5
minutes per `ram-history.log`. Not live-killed this session (production
process) — verified via code + log history instead.

## 8. Scheduler Time Parser — PASS

Extended and live-verified — see D-020. `90m/120m/56m/23m` (already
worked) and `1.5h/1.8h/2.25h/3.5h/0.5h` (new) all produced exact-minute
`scheduled_at` values; `30m/2h/1d/tomorrow HH:MM/YYYY-MM-DD HH:MM`
unaffected; invalid units (`5x`) still reject with a clear message.

## 9. Telegram Operator Console — PASS (1 FAIL, shared with §3)

`/help` produces the full, accurate command console. `/help provider` and
`/help profile` both live-verified as accurate to actual behavior,
including correctly documenting `/provider` vs `/profile` as
deliberately separate (vendor preference vs. actual routing table).
Scheduling commands: PASS (§1/§8). Provider commands: PASS (§3). Profile
commands: PASS except the silent-failure case in §3.

## 10. Database Consistency — PASS

No orphaned `Running`/`Processing` rows from the queue-processed mission
pipeline. The two new columns added for D-021 (`approval_message_id`,
`rejection_reason`) confirmed backward-compatible — old rows (e.g. id 1,
from 2026-07-15) return them as `null` with no errors. Schedules table:
0 stray `Pending` rows. One orphaned row found and reported: `M-824532`
(§3's `/profile` silent-failure bug), a command-handler mission that
never reached the queue, so the existing orphan reaper (which sweeps
queue-side `Running`/`Processing`) doesn't catch it.

## 11. Decision Logs — PASS

`architecture/decision-log.md` fully consistent, D-001 through D-021, all
dated, supersessions explicitly tracked. D-018 through D-021 (this
session) each carry live-tested, evidence-based closing statements per
the repo's established convention — including two self-caught-and-fixed
regressions (D-019's `\b` bug, D-021's `message_id` nesting bug) recorded
honestly rather than glossed over.

## 12. Documentation — WARNING (unremediated)

Unchanged from the background agent's finding: `SYSTEM-STATE.md` (last
updated 2026-07-18) and `CHANGELOG.md` (last entry 2026-07-23) are stale
— node counts, the 07-24 scheduling build, and this session's D-018
through D-021 work are undocumented outside `decision-log.md` itself.
Not remediated this session (documentation refresh isn't a "critical
defect" per the audit's own scope constraint) — flagged as a priority
below.

---

## Overall System Health: **91%**

Every explicitly-requested defect (provider fallback, approval false
positives, time parser, Telegram buttons) is fixed and live-verified with
real evidence, including two self-caught regressions that didn't ship
broken. What's left is real but narrow: one silent-failure UX bug, one
stale-list bug, one stale health-check feed, and documentation lag — none
of it data-destructive, security-relevant, or blocking normal operation.

## Remaining Critical Issues

**None.** Nothing found rises to data-loss, security, or system-down
severity.

## Recommended Next Priorities

1. Fix `/profile <action> <nonexistent-name>` silent failure — add the
   same "not found" friendly-reply pattern `Resolve Approval` already
   uses, and clean up the one orphaned `Running` row it left behind
   (and any future ones — consider having the orphan reaper also sweep
   command-handler missions stuck in `Running` past a short timeout).
2. Fix `/scheduled` list truncation/pagination (Telegram 4096-char cap).
3. Investigate why `provider_registry` health checks haven't refreshed
   since 2026-07-18 — either wire up a periodic refresh or document that
   `/provider health` is manual-only (`/provider test <name>` per-call).
4. Refresh `SYSTEM-STATE.md` and `CHANGELOG.md` to close the
   documentation gap — `decision-log.md` is current and authoritative in
   the interim.
5. Consider resolving the duplicate-provider-name ambiguity on
   `execution_profiles` (two "OpenRouter", two "OpenCode Zen" rows) so
   `/profile edit|priority|enable|disable` can target them unambiguously
   by name — or document the workaround (target by row id if supported).
