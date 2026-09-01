# n8n Native Install — Handoff / Troubleshooting Context

Written 2026-07-15, for whoever picks up finishing the native n8n install
(Fable 5 or otherwise). This captures everything needed without re-reading
the full session history.

## Why this is happening at all

Docker Desktop crashed under severe RAM pressure (this laptop has 7.75GB
total RAM, and has been running as low as 0.3–0.4GB free tonight). Per the
Chief Architect's explicit directive, **Docker and Cursor have both been
removed from the active plan entirely** — not paused, removed. n8n needs to
run **natively via npm** instead of in a container.

## What's already done and working (don't redo)

- **Host agent** (`execution/host-agent/agent.js`) is running natively,
  listening on `127.0.0.1:7477`. Confirmed alive via
  `Get-NetTCPConnection -LocalPort 7477`. If it's ever down, restart with:
  `node "D:\AI\AI-OS\Products\n8n Projects\DevelopmentOS\execution\host-agent\agent.js"`
  — check first whether it's already running (`Get-NetTCPConnection -LocalPort 7477`)
  before starting a duplicate.
- **`agent.js` already has `cline` and updated `claude_code` runners**, both
  with auto-approve/`--dangerously-skip-permissions` enabled per the Chief
  Architect's **explicit, direct instruction** (2026-07-14): "let cline and
  cursor and claude code to auto approve everything." This is intentional,
  not a bug — see `architecture/decision-log.md` D-011. Do not revert this
  without asking first.
- **ngrok**: native binary downloaded to `D:\NodeJS\ngrok\ngrok.exe`,
  authtoken already configured (`ngrok config add-authtoken ...` already
  run — check `C:\Users\HP\AppData\Local\ngrok\ngrok.yml`). The static
  domain from the old Docker setup is `lint-recovery-daringly.ngrok-free.dev`
  — reuse it so the Telegram webhook URL doesn't need to change. Start with:
  `D:\NodeJS\ngrok\ngrok.exe http --url=lint-recovery-daringly.ngrok-free.dev 5678`
  (not yet started — do this once n8n itself is confirmed running).
- **9router** (the user's own local model router, separate tool, port
  20128) — already running, the user manages this themselves. Cline is
  configured against it (`cline auth -p openai -k <9router key> -b
  http://localhost:20128/v1 -m Nemotron_3_Ultra_Combo`, and note the
  working invocation requires `--thinking none` — Cline's default
  `reasoning_effort: "auto"` gets rejected by this backend's vLLM server).
- **Workflow JSON files** are saved locally at
  `D:\AI\AI-OS\Products\n8n Projects\DevelopmentOS\workflows\` —
  `wf_main_v2.json`, `wf_queue_processor.json`, `wf_job_scheduler.json`,
  `wf_error_handler.json`. These already have `host.docker.internal`
  replaced with `127.0.0.1` (the native host agent doesn't need Docker's
  internal DNS anymore — same machine now). **These are the source of
  truth to import** — the old Docker-based n8n instance and its data
  (missions/ideas/checkpoints history) has been abandoned, not migrated.
  That's an accepted, deliberate trade-off given the time pressure, not an
  oversight.

## The actual problem: `npm install -g n8n` hangs

### Environment
- `npm config get prefix` → `D:\NodeJS\npm-global` (already correctly
  set to D:, matches the user's storage-migration preference — don't
  second-guess this).
- Target data folder created: `D:\n8n-native\data` (empty — nothing writes
  there until n8n actually starts for the first time).
- Node v24.16.0, npm v11.13.0, Windows 10.0.26200.

### Symptoms (reproduced identically across 5+ separate attempts)
1. `npm install -g n8n` proceeds normally through peer-dependency
   resolution — you'll see `npm warn ERESOLVE overriding peer dependency`
   and a `zod` version conflict between `@ai-sdk/anthropic` and
   `@n8n/agents` (this warning itself is harmless/expected, not the bug).
2. **Immediately after those warnings, the process goes silent and CPU
   time stops incrementing entirely** — confirmed via
   `(Get-Process -Id <pid>).CPU` checked twice a few seconds apart,
   returning the *exact same number* both times. This is not "slow," it's
   genuinely stalled.
3. This reproduced with: plain `npm install -g n8n`, `--offline`,
   `--prefer-offline --no-audit --no-fund`, and critically **`--ignore-scripts`**
   (which skips every package's install/postinstall script entirely) — the
   hang happened at the identical point even with scripts fully disabled.
   **This rules out a postinstall script (Playwright/Selenium browser
   downloads, node-gyp native builds, etc.) as the cause.**
4. Also reproduced with output redirected via native `cmd.exe` file
   redirection instead of a piped shell capture — ruling out a
   pipe-buffer deadlock in whatever terminal/tool is driving the install.
5. A plain `Get-ChildItem` directory listing against the npm cache folder
   also timed out (30s) on its own, independent of any install running at
   the time — this is the key data point. **The disk itself is severely
   I/O-saturated, almost certainly from Windows swap-file thrashing given
   how little free RAM there's been (0.3–1.5GB, fluctuating).**

### Diagnosis
Not a bug in n8n, npm, or any specific package. This is host-level
resource exhaustion: RAM pressure → heavy pagefile swapping → the disk
(a 5400rpm HDD per earlier project notes, not an SSD) can't keep up with
npm's inherently heavy small-file I/O for ~1,100+ transitive dependencies.
Package folders **are** accumulating on disk (1,096 present as of this
writing, out of an expected ~1,200-1,500 for a full n8n install) — so
progress genuinely happens, just extremely slowly, and repeatedly
killing/restarting throws away that slow progress and starts the
expensive dependency-tree computation over from scratch. **That
repeat-kill cycle is very likely why this has taken so long — not the
install itself being impossible.**

### Recommended approach for a clean install
1. **Free as much RAM as possible first** — close other apps, check
   `Get-CimInstance Win32_OperatingSystem | Select FreePhysicalMemory`
   before starting. Ideally get free RAM comfortably above 1.5-2GB.
2. Do **not** pass extra flags — they didn't change the outcome and add
   complexity. Plain `npm install -g n8n` is fine.
3. **Let it run uninterrupted for a genuinely long time** (30-60+ minutes
   budget) before considering it stuck. Check progress via package count,
   not just "does the `n8n` command exist yet":
   `(Get-ChildItem "D:\NodeJS\npm-global\node_modules\n8n\node_modules" -Directory).Count`
   — rising count = real progress, even with no console output.
4. If genuinely reattempting from scratch feels necessary, consider
   removing the whole partial `D:\NodeJS\npm-global\node_modules\n8n`
   folder first (clean slate) rather than layering another attempt on top
   of 5 previous interrupted ones — but expect this removal itself to be
   slow for the same I/O reasons.
5. Verify with `n8n --version` once `where n8n` finds it.

## Once n8n is actually installed and runs

1. Start it with this exact env (matches the old Docker config, keeps the
   same webhook URL):
   ```
   N8N_USER_FOLDER=D:\n8n-native\data N8N_HOST=localhost N8N_PORT=5678 N8N_PROTOCOL=http N8N_SECURE_COOKIE=false WEBHOOK_URL=https://lint-recovery-daringly.ngrok-free.dev/ GENERIC_TIMEZONE=UTC n8n start
   ```
2. Start ngrok (see above) pointing at port 5678 with the same static domain.
3. In the n8n UI, recreate credentials (none of these survive — fresh instance):
   - `Telegram account` (Telegram API type) — bot token, ask the user.
   - `Host Agent Token` (Header Auth type) — Header Name `Authorization`,
     Value `Bearer <token from execution/host-agent/config.json>`.
   - `OpenAI Account` (openAiApi type) — user has an OpenAI key ready to
     paste in, was waiting for n8n to be up.
4. Recreate the 4 Data Tables (schemas documented in `registry/`,
   `planner/`, `checkpoints/` folders' `.sql` files, plus
   `scheduled_jobs` — columns: `job_id, name, command, arguments,
   interval_hours, last_run_at, enabled, chat_id, priority`). This is a
   fresh instance — no historical data to migrate, this was an accepted
   trade-off.
5. Import the 4 workflow JSON files via
   `n8n import:workflow --separate --input=<folder>` (note: **no Docker,
   no `docker exec` needed anymore** — just run `n8n` commands directly
   since it's native now).
6. Bind the two credentials that need manual selection (Host Agent Token
   on `Call Host Agent`/`Call Host Agent Health` nodes, OpenAI Account on
   the `/ask` command's node once built) and publish all 4 workflows.
7. Test: `/ping` (regression), `/health`, `/build git:status`.

## Still outstanding from before this install detour

- `/ask` command (OpenAI wiring) — designed, not yet built into
  `wf_main_v2.json` (was in progress when this detour started).
- Confirm Claude Code CLI integration scope with the user (they asked not
  to forget it; auto-approve is already wired per D-011, but no explicit
  test has been run yet).
- Two stale leftover workflows from earlier layers need manual deletion
  once there's a working instance again (cosmetic, not urgent).
