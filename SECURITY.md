# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in DevelopmentOS, please **do not** open a public GitHub issue with exploit details.

Instead, report it privately via GitHub Security Advisories on this repository (`Security` -> `Advisories` -> `Report a vulnerability`), or contact the maintainer through GitHub (`@Rizvee355`).

Please include:
- Affected component (Host Execution Agent, n8n workflow, setup script, etc.)
- Steps to reproduce or proof-of-concept
- Potential impact and any suggested remediation

## Security Model & Honest Boundaries

DevelopmentOS is a **self-hosted personal/operator control plane** designed to execute local commands and AI coding CLIs on your own machine. Please understand its actual security boundaries before deploying:

### What IS enforced today
1. **Fail-closed Host Agent authentication**: `execution/host-agent/agent.js` refuses to start if `config.json` is missing or carries an empty/placeholder bearer token. Every HTTP route requires `Authorization: Bearer <token>`.
2. **Loopback binding by default**: The Host Agent binds to `127.0.0.1:7477` only. Never expose port 7477 to the public internet.
3. **No shell metacharacter injection in runner spawn**: Every runner spawns with `shell: false` and explicit argument arrays.
4. **Strict Telegram numeric user ID allowlist**: `Authentication & Basic Parser` checks `from.id` (numeric user ID, never `@username`) and drops unauthorized messages silently. Fresh workflow templates default to `0` (reject all) until configured.
5. **Fail-closed 3-tier Decision Engine**: Destructive instructions and `/deploy` commands require explicit human approval via Telegram inline buttons. Approvals are **single-use** (an approved mission that fails is not silently retried). If the Decision Engine or AI Reasoning Service fails, the Queue Processor fails closed and pauses for approval.
6. **Filesystem-safe execution log naming & PID+creation-time worker ownership**: `execLogName()` blocks path traversal and reserved device names; `worker-supervisor.js` verifies both PID and exact creation time before terminating processes.

### Known Security Limitations (Read Before Running)
1. **`allowedRoot` is a working-directory (`cwd`) guard — NOT a filesystem sandbox.**
   - `allowedRoot` validates the `cwd` passed to `spawn()`, preventing directory traversal in the `cwd` parameter.
   - However, once a runner (`powershell`, `node`, `claude_code`, `cline`, `agy`) starts, it runs as your OS user and can access any absolute path your OS user can read or write (e.g., `~/.ssh`, `~/.aws`, browser profiles, n8n data).
   - Only `codex` runs inside its own workspace-write sandbox (`--sandbox workspace-write`).
2. **Autonomous CLI flags (`--dangerously-skip-permissions` / `--auto-approve`)**:
   - `claude_code` and `agy` launch with `--dangerously-skip-permissions` and `cline` launches with `--auto-approve true` so unattended queued missions can edit files without hanging on interactive stdin prompts.
   - **Mitigation**: Run DevelopmentOS on an isolated development account/VM or a dedicated restricted OS user with deny-ACLs on sensitive directories (`~/.ssh`, `~/.aws`, `~/.claude`, n8n data folder) if you want strict OS-level isolation.
3. **Host Agent bearer token storage**:
   - `execution/host-agent/config.json` stores the bearer token in plaintext on disk (gitignored). Restrict file permissions to your user account only.
4. **Telegram Webhook exposure**:
   - Exposing n8n via ngrok or a reverse proxy exposes the n8n HTTP port to the internet. Always enable strong n8n UI authentication and rely on n8n's webhook secret token validation.

## Git History & Sanitization Scope

- **Zero secrets in Git history:** All 21 pre-release commits and current `HEAD` were audited for API keys, Telegram bot tokens, bearer tokens, private keys, and credentials; none were found.
- **HEAD sanitized (`v0.5.0+`):** Current tracked files contain no personal email addresses, numeric Telegram user IDs, personal webhook UUIDs, or personal ngrok domains.
- **Historical commits preserved:** Pre-`v0.5.0` commits in Git history still contain non-secret operational identifiers (author email inside historical n8n export metadata, a numeric Telegram user ID, and a former ngrok subdomain) because Git history was intentionally preserved rather than rewritten. Anyone forking or auditing should always use `v0.5.0+` / `main` as their baseline.

## Secret Hygiene Checklist

Never commit or share:
- `.env`
- `execution/host-agent/config.json`
- `n8n` `database.sqlite` or `.n8n/config` encryption key
- Telegram bot tokens or personal numeric user IDs
- AI provider API keys (`OPENROUTER_API_KEY`, `NVIDIA_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`)
- `ngrok.yml` or ngrok authtokens
- `credentials.json` or n8n credential exports
