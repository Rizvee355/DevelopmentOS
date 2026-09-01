# Codex Login Guide

**Status:** codex is installed and responds, but has **no backend session** — it cannot execute missions.
**Registry state:** `runner_registry.codex` = `status: disabled`, `health: down`, `available: false`.

---

## Why this matters

Two independent reasons codex is worth having working:

1. **Fallback tier.** The routing design (see `Future-Backlog.md` §1.2) uses codex as the tier below
   Claude. Without a session there is no fallback — a Claude failure means the mission stops.
2. **It has the only real sandbox in the system.** `codex exec --sandbox workspace-write` is genuine
   enforcement done by Codex itself: it may write inside its working root and is blocked from the rest
   of the disk. Every other runner is bounded only by `allowedRoot`, which validates the `cwd` and is
   **not a filesystem sandbox**. Codex is currently the safest place to run an autonomous edit.

---

## Current state (verified 2026-07-18)

```
codex --version   ->  codex-cli 0.144.5      (binary present, on PATH)
GET /runners      ->  codex: available=true  (ONLY proves --version answers)
actual execution  ->  fails: no backend session
```

**Important:** the Host Agent's `available: true` for codex is misleading by design — the probe only
runs `--version`. A runner answering its version flag does **not** mean it can do work. This is why
`runner_registry` records codex as `disabled/down` regardless of the probe result.

---

## How to log in

Run this **yourself, in an interactive terminal** — it needs a browser/device flow and cannot be
driven by the Host Agent (which runs non-interactive with `shell: false`).

In Claude Code you can run it inline by prefixing with `!`:

```
! codex login
```

Or in any normal terminal:

```powershell
codex login
```

Follow the device/browser prompt to completion.

---

## Verify it actually worked

Do **not** trust `codex --version` — that already passes. Test a real execution:

```powershell
cd "D:\AI\AI-OS\Products\Sandbox"
codex exec --sandbox workspace-write --skip-git-repo-check "print hello"
```

A working session returns model output. A missing session returns an auth error.

---

## After a successful login — update the registry

Codex stays marked `disabled` until the registry is corrected. Update the row so `/settings`,
`/runners` and any future routing reflect reality:

```powershell
$key = Get-Content 'D:\n8n-native\.n8n-api-key'
$body = @'
{
  "filter": {"type":"and","filters":[{"columnName":"runner_id","condition":"eq","value":"codex"}]},
  "data": {"status":"enabled","health":"ok","available":"true","last_error":"","notes":"Logged in. Has the only real filesystem sandbox (--sandbox workspace-write)."}
}
'@
Invoke-RestMethod -Method Patch -Uri 'http://127.0.0.1:5678/api/v1/data-tables/TmNylt2qBFQ9hOTY/rows/update' `
  -Headers @{ 'X-N8N-API-KEY' = $key; 'Content-Type' = 'application/json' } -Body $body
```

Then confirm in Telegram with `/runners` and `/settings`.

Also update `provider_registry` for **OpenAI**, which is currently `disabled / auth: missing` with the
note "codex-cli answers --version but has NO backend login":

```powershell
$body = @'
{
  "filter": {"type":"and","filters":[{"columnName":"provider","condition":"eq","value":"OpenAI"}]},
  "data": {"status":"enabled","auth":"configured","health":"ok","notes":"codex-cli logged in."}
}
'@
Invoke-RestMethod -Method Patch -Uri 'http://127.0.0.1:5678/api/v1/data-tables/eTK9E1lUrjtiS5sn/rows/update' `
  -Headers @{ 'X-N8N-API-KEY' = $key; 'Content-Type' = 'application/json' } -Body $body
```

---

## Then run a real mission through it

Codex is reached by mission arguments, and **there is currently no `codex:` prefix** — the Queue
Processor's `Prepare Execution Request` maps `git:` / `node:` / `claude:` / `ps:` and defaults to
powershell. Adding a `codex:` prefix is a **one-line change to that node**, but it is a routing change
and therefore deferred under the feature freeze (`Future-Backlog.md` §1.3).

Until that prefix exists, codex can be exercised directly against the Host Agent:

```powershell
$t = (Get-Content 'D:\AI\AI-OS\Products\n8n Projects\DevelopmentOS\execution\host-agent\config.json' | ConvertFrom-Json).token
$b = @{ mission_id='CODEX-TEST'; type='codex'; prompt='print hello'; cwd='Sandbox' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:7477/execute' `
  -Headers @{ Authorization = "Bearer $t"; 'Content-Type'='application/json' } -Body $b
```

A success here proves the runner end-to-end and will register in `/stats` and `/runners`.

---

## Security note before you enable it

Codex runs with `--sandbox workspace-write`, which is **deliberately more restrictive** than the other
AI runners. Do **not** "simplify" it to `--dangerously-bypass-approvals-and-sandbox` for parity with
`claude_code` (decision D-011). Doing so would remove the only genuine filesystem boundary in the
system — not merely reduce it to parity with the others.
