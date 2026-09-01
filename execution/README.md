# Execution Engine (Layer 4)

## Why this exists

The n8n container runs Alpine Linux with no access to this Windows host's
real filesystem, and has no PowerShell, no `claude` CLI, no Cline. Real
execution against your actual project files has to happen on the host, not
inside the container. `host-agent/` is that bridge: n8n calls it over HTTP
(`http://host.docker.internal:7477/execute`), it runs the real command on
the host, and returns the result.

**Note on Cline:** Cline is a VS Code GUI extension with no headless/CLI
mode as far as could be determined — it cannot be invoked programmatically
by a workflow engine. It's listed here as a known gap, not implemented.
Claude Code *does* have a scriptable CLI (`claude -p "<prompt>"`), so that's
what's wired up instead.

## Security model

- Bearer token required on every request — value lives only in
  `host-agent/config.json` (`token` field), never duplicated elsewhere.
  Treat that file as a secret; don't commit/share it.
- Only 4 whitelisted execution types (no arbitrary shell string ever runs
  as-is): `powershell`, `node`, `git`, `claude_code`.
- `spawn(..., { shell: false })` — no shell metacharacter injection.
- `cwd` is restricted to stay inside `allowedRoot` (currently
  `D:\AI\AI-OS\Products` — **decide if this should be wider or narrower**;
  it gates what the execution engine can ever touch).
- Bound to `127.0.0.1` only (reachable from the container via Docker
  Desktop's `host.docker.internal`, not exposed to the LAN).
- Every request logged to `host-agent/agent.log`.
- Runs killed after `timeoutMs` (default 120s).

## One-time setup (manual, in this order)

1. **Start the agent**: `node "D:\AI\AI-OS\Products\n8n Projects\DevelopmentOS\execution\host-agent\agent.js"`
   (Runs in the foreground for now — no autostart/Windows service yet, that's
   a deliberate follow-up once you've confirmed this works at all. Leave the
   terminal window open, or use `start /B` to background it.)
2. **Create an n8n credential**: n8n UI → Credentials → New → "HTTP Header
   Auth". Name: `Host Agent Token`. Header Name: `Authorization`. Header
   Value: `Bearer <the token from host-agent/config.json>` (open that file
   to copy the current value — if you ever rotate it, update both places).
3. **Bind the credential**: open `DevOS - Queue Processor` → `Call Host
   Agent` node → Authentication is already set to Generic Credential Type /
   HTTP Header Auth → pick `Host Agent Token` from the dropdown → save.
4. Test per `telegram/commands.md`'s execution convention.

## Execution convention (how `/build` etc. map to a runner)

The `arguments` after a queueable command pick the runner by prefix:

| Prefix | Runner | Example |
|---|---|---|
| `git:` | `git <rest>` | `/build git:status` |
| `node:` | `node <path>` (relative to `allowedRoot`) | `/build node:scripts/hello.js` |
| `claude:` | `claude -p "<rest>"` | `/deploy claude:"summarize README.md"` |
| `ps:` or no prefix | `powershell -Command "<rest>"` | `/audit ps:Get-Date` |

This is a deliberately simple placeholder mapping to prove the lifecycle end
to end. Real per-project build recipes (what `/build AIEngine Mission007`
concretely *does*) are undefined and belong to a later layer — this just
proves missions can trigger real host execution, retry on failure, and
report results.
