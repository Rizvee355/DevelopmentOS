// Development OS — Host Execution Agent (Layer 4)
//
// Runs on the Windows host (NOT inside Docker). n8n, running inside the
// n8n container, has no access to this machine's real filesystem or to
// PowerShell/Claude Code — this agent is the bridge: n8n calls it over
// HTTP (via host.docker.internal), it runs the real command on the host,
// and returns the result.
//
// Security model:
//   - Requires a bearer token (config.json) on every request.
//   - Only whitelisted execution types (powershell/node/git/claude_code/cline/codex) —
//     no arbitrary shell string is ever accepted as-is outside those types.
//   - `cwd` is restricted to stay inside `allowedRoot` (path-traversal safe).
//   - Every request/result is logged to agent.log.
//   - Runs are killed after `timeoutMs`.
//
// Routes: POST /execute · GET /health · GET /runners (live probe) ·
//         GET /stats (accumulated per-runner telemetry, persisted to
//         runner-stats.json so counters survive the frequent restarts) ·
//         GET /profiles (Launch Profile Registry + live configured status).
//
// LAUNCH PROFILES: POST /execute accepts an optional `profile` naming an entry in
// launch-profiles.json. The profile supplies provider, auth, model, env and (for
// codex) the native --profile file. Omitting it preserves the previous behaviour
// exactly, so existing callers are unaffected.
//
// Start manually with: node agent.js
// (Autostart as a Windows service/scheduled task is a deliberate follow-up,
// not done here — see execution/README.md.)

const http = require('http');
const os = require('os');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto'); // Operator Bridge: mints claude session ids
const supervisor = require('./worker-supervisor'); // PID+creation-time ownership, persistence, graceful stop (2026-09-27)

// Best-effort CPU sample (os.loadavg() is always [0,0,0] on Windows). Only
// called from /health, never on the hot path. ~120ms window.
function sampleCpuPercent(windowMs) {
  return new Promise((resolve) => {
    const start = os.cpus();
    setTimeout(() => {
      try {
        const end = os.cpus();
        let idleDiff = 0, totalDiff = 0;
        for (let i = 0; i < end.length; i++) {
          const s = start[i].times, e = end[i].times;
          const sTotal = s.user + s.nice + s.sys + s.idle + s.irq;
          const eTotal = e.user + e.nice + e.sys + e.idle + e.irq;
          idleDiff += (e.idle - s.idle);
          totalDiff += (eTotal - sTotal);
        }
        resolve(totalDiff > 0 ? Math.round((1 - idleDiff / totalDiff) * 100) : null);
      } catch (e) { resolve(null); }
    }, windowMs);
  });
}

// Windows child-process TREE kill (v0.3 hardening). `child.kill()` alone only
// signals the direct child; on Windows an AI CLI that spawns its own
// subprocesses (a shell, a linter, a sub-agent) can survive it, leaking a
// zombie that outlives the mission and erodes RAM over a 72h unattended run.
// `taskkill /T /F` kills the whole process tree rooted at pid. Falls back to
// child.kill() if taskkill itself is unavailable/fails — never throws, since
// a failed cleanup attempt must not crash the request it's cleaning up after.
function killTree(child) {
  try {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false });
  } catch (e) {
    try { child.kill(); } catch (e2) { /* already gone */ }
  }
}

const CONFIG_PATH = process.env.HOST_AGENT_CONFIG || path.join(__dirname, 'config.json');
const CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
// HOST_AGENT_PORT / HOST_AGENT_STATE_DIR exist only so tests can run an isolated second agent.
const PORT = Number(process.env.HOST_AGENT_PORT) || CONFIG.port;
const BIND_HOST = CONFIG.bindHost || '127.0.0.1';
const TOKEN = CONFIG.token;

// Startup token guard (2026-09-01). A missing config.json already fails
// closed: the readFileSync above throws before anything binds. A config.json
// that parses but carries no usable `token` did NOT - TOKEN became undefined
// and every route check below degraded to the literal string
// `Bearer undefined`, a guessable credential for arbitrary code execution
// rather than a disabled one. Copying config.example.json without editing it
// lands in exactly that state. Closed here, before the listen.
const PLACEHOLDER_TOKEN = 'REPLACE_ME__64_HEX_CHARS__SEE_README';
if (typeof TOKEN !== 'string' || TOKEN.trim() === '' || TOKEN === PLACEHOLDER_TOKEN) {
  throw new Error(
    'Host Agent refusing to start: config.json has no usable `token`.\n' +
    'Every endpoint on this agent executes commands on this machine, so it will\n' +
    'not bind without a real bearer token.\n' +
    'Generate one and set the `token` field in config.json - see the\n' +
    '"Host Agent token" section of execution/README.md.\n'
  );
}
const ALLOWED_ROOT = path.resolve(CONFIG.allowedRoot);
const DEFAULT_AGY_CLI = process.env.DEVOS_AGY_CLI
  || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : 'agy');

// ---------------------------------------------------------------------------
// WORKER LIFECYCLE (2026-09-27)
// LOCAL_HEAVY: this laptop (8 GB) can run ONE heavy secondary worker at a time next to the coordinator.
// Heavy = an AI/agent CLI runner type, or any request that sets heavy:true (e.g. FFmpeg finalize, a
// browser worker). A second heavy request is refused with 409 LOCAL_HEAVY_BUSY (the caller re-queues it
// without penalty); a request for a mission id that is already running is refused with 409
// MISSION_ALREADY_ACTIVE (never a second copy of the same mission).
const HEAVY_TYPES = Array.isArray(CONFIG.heavyTypes) ? CONFIG.heavyTypes : ['claude_code', 'codex', 'cline', 'agy'];
const MAX_HEAVY = Number(CONFIG.maxHeavyConcurrent) || 1;
const STOP_GRACE_MS = Number(CONFIG.stopGraceMs) || 8000;
// RAM guard (2026-09-27, after a live hang with a 1.3 GB browser worker on 8 GB): a heavy worker only starts when
// at least max(config minFreeMbForHeavy, request min_free_mb) of physical RAM is free. Refusal is retryable.
const MIN_FREE_MB_HEAVY = process.env.HOST_AGENT_MIN_FREE_MB !== undefined ? Number(process.env.HOST_AGENT_MIN_FREE_MB) : (Number(CONFIG.minFreeMbForHeavy) || 800);
const STATE_DIR = process.env.HOST_AGENT_STATE_DIR || path.join(__dirname, 'state');
supervisor.init({ stateDir: STATE_DIR, log: (m) => log(m) });
const TIMEOUT_MS = CONFIG.timeoutMs || 120000;

// Per-runner-type timeouts (legacy). Kept ONLY as a fallback below for a
// caller that doesn't send `command` yet — do not add new entries here, add
// them to config.json's `timeoutPolicy.byCommand` instead (see below).
const TIMEOUT_BY_TYPE = CONFIG.timeoutMsByType || {};

// ---------------------------------------------------------------------------
// ADAPTIVE TIMEOUT POLICY (Reliability Mission, 2026-07-23)
//
// Replaces the single fixed per-runner-type timeout above. A `git status`
// should never take 2 minutes; a `/build` mission legitimately can take 45
// (proven live: M-907183 was killed mid-work at the old flat 15-minute limit
// while still actively writing code). Task size correlates with the Telegram
// COMMAND that created the mission (/build vs /fix vs /direct), not with
// which CLI happens to execute it — so the policy is keyed by command.
//
// SINGLE SOURCE OF TRUTH: config.json's `timeoutPolicy` block. To add or
// change a tier, edit ONLY that JSON — nothing here or in the calling n8n
// workflow needs to change. Resolution order: an explicit per-request
// override, then the command policy, then the legacy per-type map (backward
// compatibility for any caller not yet sending `command`), then the policy's
// own default, then the absolute floor (TIMEOUT_MS).
//
// NOTE: n8n's `Call Host Agent` HTTP node has its own client-side timeout,
// independent of this one — it must stay comfortably above the largest
// configured tier here or long missions get silently severed on the n8n
// side while this agent keeps running them orphaned. See
// architecture/architecture-memory.md.
const TIMEOUT_POLICY = CONFIG.timeoutPolicy || {};
function resolveTimeoutMs(command, type, explicitMs) {
  if (Number.isFinite(explicitMs) && explicitMs > 0) return explicitMs;
  const byCommand = TIMEOUT_POLICY.byCommand || {};
  const tierMinutes = command && byCommand[command];
  if (Number.isFinite(tierMinutes) && tierMinutes > 0) return tierMinutes * 60000;
  const legacy = Number(TIMEOUT_BY_TYPE[type]);
  if (Number.isFinite(legacy) && legacy > 0) return legacy;
  const defMinutes = Number(TIMEOUT_POLICY.defaultMinutes);
  if (Number.isFinite(defMinutes) && defMinutes > 0) return defMinutes * 60000;
  return TIMEOUT_MS;
}
const LOG_FILE = path.join(__dirname, 'agent.log');

function log(line) {
  const entry = `[${new Date().toISOString()}] ${line}`;
  fs.appendFileSync(LOG_FILE, entry + '\n');
  console.log(entry);
}

// ---------------------------------------------------------------------------
// Runner telemetry (Layer 4 -> /runners dashboard)
//
// agent.log alone could not answer "how often does claude_code fail?": it is
// flat text, and its RESULT line recorded only the mission id, never the runner
// type — so a result could not even be attributed to a runner without joining
// back to the REQUEST line. These counters make runner health a queryable fact.
//
// Persisted to disk because the Host Agent is restarted often (it is the kill
// switch); in-memory-only counters would reset to zero every time and the
// dashboard would always look healthy right after an incident. Written
// atomically (tmp + rename) so a crash mid-write cannot leave a corrupt file
// that breaks the agent on next boot.
// ---------------------------------------------------------------------------
const STATS_FILE = path.join(__dirname, 'runner-stats.json');

function blankRunner() {
  return {
    runs: 0, ok: 0, fail: 0, timeouts: 0,
    total_ms: 0, last_ms: null, last_exit: null,
    last_mission: null, last_run_at: null,
    last_ok_at: null, last_fail_at: null, last_error: null,
    last_probe_ms: null, last_probe_at: null, last_available: null,
  };
}

let STATS;
try {
  const raw = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
  STATS = (raw && raw.runners) ? raw : { version: 1, since: new Date().toISOString(), runners: {} };
} catch (e) {
  // Missing on first boot, or unreadable/corrupt. Either way start clean rather
  // than crash the agent — telemetry must never be able to take execution down.
  STATS = { version: 1, since: new Date().toISOString(), runners: {} };
}

function statsFor(type) {
  if (!STATS.runners[type]) STATS.runners[type] = blankRunner();
  return STATS.runners[type];
}

function saveStats() {
  try {
    const tmp = STATS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(STATS, null, 2));
    fs.renameSync(tmp, STATS_FILE);
  } catch (e) {
    log(`STATS WRITE FAILED: ${e.message}`);
  }
}

function recordRun(type, { ms, exitCode, killed, error, mission_id }) {
  const s = statsFor(type);
  const now = new Date().toISOString();
  s.runs += 1;
  s.total_ms += ms;
  s.last_ms = ms;
  s.last_exit = exitCode;
  s.last_mission = mission_id || null;
  s.last_run_at = now;
  if (killed) s.timeouts += 1;
  if (!killed && !error && exitCode === 0) {
    s.ok += 1;
    s.last_ok_at = now;
  } else {
    s.fail += 1;
    s.last_fail_at = now;
    s.last_error = killed ? `timeout after ${ms}ms` : (error || `exit ${exitCode}`);
  }
  saveStats();
}

function recordProbe(type, { ms, available, error }) {
  const s = statsFor(type);
  s.last_probe_ms = ms;
  s.last_probe_at = new Date().toISOString();
  s.last_available = !!available;
  if (!available && error) s.last_error = `probe: ${error}`;
}

function resolveWithinRoot(rel) {
  const resolved = path.resolve(ALLOWED_ROOT, rel || '.');
  const ok = resolved === ALLOWED_ROOT || resolved.startsWith(ALLOWED_ROOT + path.sep);
  return ok ? resolved : null;
}

// ---------------------------------------------------------------------------
// ACTIVE MISSION REGISTRY (Reliability Mission, 2026-07-23)
//
// Nothing tracked in-flight missions before this: each /execute call held
// its child process in a local closure variable with no module-level record,
// so a second request had no way to find or inspect a process spawned by an
// earlier one. This registry backs both Mission Heartbeats (GET
// /missions/active) and cancellation (POST /cancel). Populated at spawn time
// in /execute, cleared in the SAME close/error handlers that already existed
// for the timeout/kill logic — one cleanup point, not two.
const ACTIVE = new Map(); // mission_id -> { command, type, profile, provider, model, cwd, startedAt, timeoutMs, pid, child, lastLine, lastLineAt, cancelRequested }

function trackLastLine(entry, chunk) {
  const lines = String(chunk).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length) {
    entry.lastLine = lines[lines.length - 1].slice(0, 300);
    entry.lastLineAt = Date.now();
  }
}

// ---------------------------------------------------------------------------
// PER-MISSION EXECUTION LOG FILES (Reliability Mission, 2026-07-23)
//
// agent.log only ever held one REQUEST/RESULT summary line per mission —
// full stdout/stderr existed only in the in-memory `stdout`/`stderr`
// buffers below, truncated to 8000/4000 chars in the response, and
// discarded entirely once that response was sent. These files persist the
// complete output and are appended to WHILE the child is still running (the
// live-appending requirement), independent of whether/when the HTTP
// response completes.
const EXEC_LOGS_DIR = path.join(__dirname, 'logs');
try { fs.mkdirSync(EXEC_LOGS_DIR, { recursive: true }); } catch (e) { /* already exists */ }

function newExecId() {
  return Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
}

// Filesystem-safe representation of a mission id, used ONLY for the exec-log
// file name. The logical mission id (ACTIVE registry, agent.log, responses) is
// never changed. Found live 2026-09-26: mission id "CA:CAJ-...:2" produced an
// invalid Windows file name; createWriteStream reports that asynchronously as
// an 'error' event the try/catch below cannot see, and with no listener the
// whole agent process exited. A mission id containing "..\" could also have
// escaped EXEC_LOGS_DIR. Replaces Windows-reserved and control characters,
// strips trailing dots/spaces, avoids reserved device names, bounds length.
const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
function execLogName(missionId) {
  let name = String(missionId == null ? '' : missionId)
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/[. ]+$/, '')
    .slice(0, 120);
  if (!name || /^[._]*$/.test(name)) name = 'unknown';
  if (WINDOWS_RESERVED_NAMES.test(name.split('.')[0])) name = '_' + name;
  return name;
}

function openExecLog(missionId, execId, dir = EXEC_LOGS_DIR) {
  const file = path.join(dir, `${execLogName(missionId)}__${execLogName(execId)}.log`);
  try {
    const stream = fs.createWriteStream(file, { flags: 'a' });
    // Open/write failures are asynchronous; without a listener they crash the
    // process. Losing an exec log must never take down the agent.
    stream.on('error', (e) => { log(`EXEC LOG WRITE FAILED mission=${missionId}: ${e.message}`); });
    return { file, stream };
  } catch (e) {
    log(`EXEC LOG OPEN FAILED mission=${missionId}: ${e.message}`);
    return { file, stream: null };
  }
}

function appendExecLog(stream, prefix, chunk) {
  if (!stream) return;
  try { stream.write(`[${prefix}] ${chunk}`); } catch (e) { /* logging must never break execution */ }
}

// Each runner returns [command, args]. No runner ever passes a raw string
// through a shell (spawn is called with shell:false) — this blocks shell
// metacharacter injection (;, &&, |, backticks, etc.) from mission arguments.
// ---------------------------------------------------------------------------
// LAUNCH PROFILE REGISTRY
//
// Chain: Runner -> Launch Profile -> Provider -> Authentication -> Model ->
//        Environment -> MCP -> Capabilities
//
// A caller names a PROFILE; it does not assemble provider details. This exists
// because ad-hoc provider configuration is exactly how the codex misconfiguration
// survived unnoticed: codex ignores OPENAI_API_BASE / OPENAI_API_KEY /
// CODEX_MODEL entirely and reads ~/.codex/config.toml, so setting those env vars
// silently did nothing while codex kept using Ollama/gemma4.
//
// BACKWARD COMPATIBLE BY CONSTRUCTION: a request with no `profile` behaves
// exactly as before. Profiles are additive.
// ---------------------------------------------------------------------------
const PROFILES_FILE = path.join(__dirname, 'launch-profiles.json');

function loadProfiles() {
  try {
    const raw = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
    return (raw && raw.profiles) ? raw : { version: 0, profiles: {} };
  } catch (e) {
    // A malformed registry must never take execution down — unprofiled calls
    // still work, profiled ones fail loudly with a clear message.
    log(`LAUNCH PROFILES: failed to load (${e.message}) — profile launches disabled`);
    return { version: 0, profiles: {}, _error: e.message };
  }
}
let PROFILE_REGISTRY = loadProfiles();

// ---------------------------------------------------------------------------
// CLAUDE CODE ENVIRONMENT SANITISER (D-06 Phase A)
//
// claude.exe reads BOTH the process environment and ~/.claude/settings.json.
// Measured precedence (this machine, CLI 2.1.238): the PROCESS ENVIRONMENT WINS.
// That asymmetry is the whole design here:
//
//   OVERRIDE works  - an env value beats the settings.json value.
//   STRIP is weak   - an absent env var lets settings.json refill it.
//
// So anything that must be a specific value is OVERRIDDEN, and only the auth
// variables - for which we hold no valid value, and which must be ABSENT for the
// CLI to fall through to the Claude Pro OAuth session - are deleted.
//
// Why this exists at all: a retired local gateway (OmniRoute, port 20128) left
// ANTHROPIC_MODEL and the four ANTHROPIC_DEFAULT_*_MODEL variables pointing at
// "Ultimate_Fallback", a routing profile that no longer resolves, plus a
// gateway-local ANTHROPIC_AUTH_TOKEN that api.anthropic.com rejects. Every
// claude_code mission failed on one or the other. settings.json has since been
// cleaned, but a long-running Host Agent still carries whatever it inherited at
// launch, so the fix has to live here to be deterministic across restarts.
//
// Scoped to the claude_code runner ONLY. No other runner's environment changes.
const CLAUDE_CODE_ENV_OVERRIDE = {
  ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
  ANTHROPIC_MODEL: 'claude-sonnet-5',
  ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5-1',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5-20251001',
};

// Deleted, not overridden: we hold no valid value, and the Pro subscription's
// OAuth session is only consulted when neither of these is present.
const CLAUDE_CODE_ENV_DELETE = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'];
// ---------------------------------------------------------------------------

// Expand ${VAR} from the real environment. A profile stores the NAME of a
// secret, never its value — nothing here writes a credential to disk or logs.
function expandEnvTemplate(v) {
  return String(v).replace(/\$\{([A-Z0-9_]+)\}/gi, (_, name) => process.env[name] || '');
}

// Resolve a profile into the concrete pieces needed to launch it.
// Returns { ok, error, profile, name, env, codexProfile, missingEnv[] }
function resolveProfile(name) {
  if (!name) return { ok: true, profile: null, name: null, env: {}, codexProfile: null, missingEnv: [] };
  const p = PROFILE_REGISTRY.profiles[name];
  if (!p) {
    return { ok: false, error: `Unknown launch profile "${name}". Known: ${Object.keys(PROFILE_REGISTRY.profiles).join(', ') || '(none loaded)'}` };
  }

  // Build the environment overlay from the profile.
  const env = {};
  const missingEnv = [];
  for (const [k, v] of Object.entries(p.env || {})) {
    const resolved = expandEnvTemplate(v);
    if (!resolved) {
      // Record the ORIGINAL template so the operator sees which variable to set.
      missingEnv.push(`${k}=${v}`);
    } else {
      env[k] = resolved;
    }
  }
  // An api_key profile whose key is absent cannot work — say so before launching
  // rather than producing a confusing downstream auth error.
  const authKey = p.authentication && p.authentication.env_key;
  if (authKey && !process.env[authKey]) missingEnv.push(authKey);

  return {
    ok: true,
    profile: p,
    name,
    env,
    codexProfile: p.codex_profile || null,
    missingEnv,
  };
}

// ---------------------------------------------------------------------------
// OPERATOR BRIDGE (v2.1) — Interactive Human-in-the-Loop for claude_code/codex.
//
// Why a protocol and not phrase-detection: these runners are spawned with stdin
// CLOSED (see the stdio note in /execute). They have no channel to ask a
// question on and nothing to read an answer from, so an agent that "wants to
// ask something" does not pause — it guesses and finishes. There is no natural
// event to detect. So the contract is inverted: we TELL the runner how to ask,
// and it asks by printing a sentinel and exiting 0. Detection is then exact
// rather than a fuzzy match on English phrasing.
//
// Injected for claude_code and codex ONLY. powershell/node/git/cline receive a
// byte-identical command line to before this feature existed.
const OPERATOR_BRIDGE_DIRECTIVE = [
  '',
  '',
  '--- DEVELOPMENTOS OPERATOR BRIDGE (runner contract) ---',
  'You are running non-interactively: stdin is closed. If you ask a question in',
  'prose, NOBODY will ever see it and nothing will answer. Do not do that.',
  '',
  'If you need ANY operator input to continue — a question, a choice, a',
  'confirmation, a missing value, a filename, a path, or a decision — then:',
  '  1. Stop immediately. Do NOT guess, invent a default, or skip the step.',
  '  2. Print EXACTLY one line, no code fence, no surrounding commentary:',
  '     <<<OPERATOR_INPUT_REQUIRED>>>{"question":"...","context":"..."}<<<END>>>',
  '     "question" = the single question for the operator, plain language.',
  '     "context"  = short note on what you have done so far (optional).',
  '     It MUST be ONE line of valid JSON between those two markers.',
  '  3. Exit immediately.',
  '',
  'Your conversation is preserved. The operator answers in Telegram and you are',
  'resumed IN THIS SAME SESSION with their reply as the next message; continue',
  'from exactly where you stopped. Ask ONE question at a time. You may repeat',
  'this cycle as many times as needed.',
  'If you need nothing, just do the work and never print the marker.',
  '--- END OPERATOR BRIDGE ---',
].join('\n');

const withBridge = (prompt) => String(prompt || '') + OPERATOR_BRIDGE_DIRECTIVE;

// Primary detection: the exact sentinel. Fallback: if the model emitted the
// markers but malformed the JSON, we still pause and pass the raw text through
// rather than losing the request and letting the mission complete on a guess.
const BRIDGE_RE = /<<<OPERATOR_INPUT_REQUIRED>>>([\s\S]*?)<<<END>>>/;
function parseOperatorRequest(out) {
  const m = BRIDGE_RE.exec(String(out || ''));
  if (!m) return null;
  const raw = m[1].trim();
  let question = '', context = '';
  try {
    const j = JSON.parse(raw);
    question = String(j.question || '').trim();
    context = String(j.context || '').trim();
  } catch {
    question = raw.replace(/\s+/g, ' ').slice(0, 500);
  }
  if (!question) return null;
  return { question, context };
}

// codex cannot pin a session id on first run (no such flag on `codex exec`), so
// we scrape the one it prints and fall back to `resume --last`. claude CAN pin
// one via --session-id, so its resume is exact and concurrency-safe.
const CODEX_SESSION_RE = /session\s*(?:id)?\s*[:=]\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

const RUNNERS = {
  powershell: (a) => ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', String(a.script || '')]],
  node: (a) => ['node', [String(a.script || ''), ...(Array.isArray(a.scriptArgs) ? a.scriptArgs.map(String) : [])]],
  git: (a) => ['git', Array.isArray(a.args) ? a.args.map(String) : String(a.args || '').split(/\s+/).filter(Boolean)],
  // Auto-approve/no-permission-prompt mode, for both claude_code and cline
  // below, is enabled by explicit Chief Architect instruction (2026-07-14,
  // see architecture/decision-log.md D-011) — not a default I chose. It
  // means any mission reaching this runner executes fully autonomously
  // (file edits, shell commands, etc.) with no per-action confirmation.
  // Still bounded by: Telegram auth (only one authorized user can create a
  // mission at all), allowedRoot sandboxing, the process timeout, and full
  // request/result logging — but there is no in-the-loop review anymore.
  // Operator Bridge: the bridge directive is appended on the FIRST turn only.
  // On resume the prompt is the operator's literal answer — the contract is
  // already in the conversation, and re-appending it would restate the rules as
  // if they were part of the operator's reply.
  claude_code: (a) => {
    const args = ['-p'];
    if (a._resumeSession) {
      args.push(String(a.prompt || ''), '--resume', String(a._resumeSession));
    } else {
      args.push(withBridge(a.prompt));
      if (a._sessionId) args.push('--session-id', String(a._sessionId));
    }
    // Neutralise ~/.claude/settings.json's `apiKeyHelper` for THIS invocation
    // only. That helper prints a 61-char non-Anthropic literal, and Claude Code
    // treats any helper output as an auth source that OUTRANKS the claude.ai
    // login - producing "Invalid API key" on every mission even with a valid Pro
    // session. An empty helper makes the CLI fall through to the OAuth session.
    //
    // Done as a CLI flag rather than an env var because no environment variable
    // disables the helper, and rather than editing settings.json because that
    // file governs the operator's own interactive sessions too. Scope the fix to
    // the thing that needs it.
    args.push('--settings', JSON.stringify({ apiKeyHelper: '' }));
    args.push('--dangerously-skip-permissions');
    return [CONFIG.claudeCli || 'claude', args];
  },
  // Layer 8: Cline CLI via 9router (configured separately with `cline auth`,
  // not this agent). `--thinking none` avoids Cline's default
  // `reasoning_effort: "auto"`, which this backend's vLLM server rejects
  // (confirmed via manual test).
  // `cline` on this host is a JS entrypoint, not an .exe, so it must be run
  // through node. Spawning 'cline' directly ENOENTs: the PATH entry is a
  // PowerShell/cmd shim and spawn() runs with shell:false (deliberately — that
  // is what blocks injection). Same reason claudeCli now points at the real
  // bin/claude.exe rather than the shim name.
  cline: (a) => [process.execPath, [CONFIG.clineEntry, '--json', '--auto-approve', 'true', '--thinking', 'none', '-P', 'openai', String(a.prompt || '')]],
  // `codex exec` is Codex's non-interactive mode. A real .exe, so unlike cline
  // it needs no node wrapper.
  //
  // --sandbox workspace-write is REAL enforcement, done by Codex itself: the
  // agent may write inside its working root and is blocked from the rest of the
  // disk. This is the only genuine filesystem boundary in this system.
  //
  // Do NOT "simplify" this to --dangerously-bypass-approvals-and-sandbox for
  // parity with claude_code's D-011 autonomy. allowedRoot is NOT a sandbox: it
  // only validates the cwd handed to spawn, so any runner can already reach any
  // absolute path (proven 2026-07-17: a powershell mission with cwd inside
  // allowedRoot read C:\Users\HP\.ssh successfully). Bypassing Codex's sandbox
  // would therefore remove the ONLY thing actually stopping an autonomous agent
  // from touching ~/.ssh, ~/.aws and ~/.claude — not merely reduce it to parity.
  //
  // --skip-git-repo-check: codex refuses to run outside a git repo by default,
  // and the roots span non-repo directories. cwd comes from spawn (workDir,
  // already validated), so -C is unnecessary.
  // `--profile <name>` layers $CODEX_HOME/<name>.config.toml over the base config.
  // This is CODEX'S OWN mechanism, not a DevelopmentOS invention — it is the only
  // supported way to select provider+model without editing the global config.toml.
  // Without a profile the behaviour is unchanged (base config applies), which is
  // what preserves backward compatibility.
  codex: (a) => {
    const args = ['exec'];
    // `codex exec resume <SESSION_ID> <PROMPT>` — subcommand comes first.
    if (a._resumeSession) args.push('resume', String(a._resumeSession));
    args.push('--sandbox', 'workspace-write', '--skip-git-repo-check');
    if (a._codexProfile) args.push('--profile', String(a._codexProfile));
    // Bridge directive on first turn only, same rule as claude_code.
    args.push(a._resumeSession ? String(a.prompt || '') : withBridge(a.prompt));
    // codexEntry (2026-09-27): the npm package's JS entry run through node, like cline. The old codexCli .exe path
    // (Programs\OpenAI\Codex\bin\codex.exe) disappeared with a Codex update and every codex mission failed ENOENT.
    if (CONFIG.codexEntry) return [process.execPath, [CONFIG.codexEntry, ...args]];
    return [CONFIG.codexCli || 'codex', args];
  },
  // Antigravity CLI (2026-09-27). Headless print mode; the prompt must be attached to the flag (-p=<prompt>).
  // Result is one JSON object {conversation_id, status, response, usage...}; conversation_id is the resume
  // handle (--conversation). --print-timeout is set below the agent timeout so agy returns partial JSON
  // before this agent would have to kill it. `agy` is a real .exe, so shell:false works.
  agy: (a) => {
    const minutes = Math.max(1, Math.floor((Number(a._timeoutMs) || 900000) / 60000) - 2);
    const args = [`-p=${String(a.prompt || '')}`, '--output-format', 'json', '--print-timeout', `${minutes}m`, '--dangerously-skip-permissions'];
    if (a._resumeSession) args.push('--conversation', String(a._resumeSession));
    if (a.agy_project) args.push('--project', String(a.agy_project));
    if (a.agy_model) args.push('--model', String(a.agy_model));
    return [CONFIG.agyCli || DEFAULT_AGY_CLI, args];
  },
};

// Availability probes for /runners. Fixed commands with no user input, so
// there is nothing to inject; still spawned with shell:false for consistency.
const PROBES = {
  powershell: () => ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()']],
  node: () => [process.execPath, ['--version']],
  git: () => ['git', ['--version']],
  claude_code: () => [CONFIG.claudeCli, ['--version']],
  cline: () => [process.execPath, [CONFIG.clineEntry, '--version']],
  codex: () => (CONFIG.codexEntry ? [process.execPath, [CONFIG.codexEntry, '--version']] : [CONFIG.codexCli, ['--version']]),
  agy: () => [CONFIG.agyCli || DEFAULT_AGY_CLI, ['changelog']],
};

// Per-runner probe timeout. Native tools (powershell/node/git) answer --version
// in well under a second. The Node-wrapped AI CLIs cold-start much slower on
// Windows: `claude --version` alone measured ~9s, and under concurrent probing
// it tipped over a flat 10s window and reported a FALSE "timeout" — masking a
// perfectly healthy primary runner. Give those three real headroom; keep the
// fast tools tight so a genuinely dead runner still reports quickly.
const PROBE_TIMEOUT_DEFAULT = 10000;
const PROBE_TIMEOUT_BY_TYPE = {
  claude_code: 30000,
  cline: 30000,
  codex: 30000,
  agy: 30000,
};
function probeTimeoutFor(name) {
  return PROBE_TIMEOUT_BY_TYPE[name] || PROBE_TIMEOUT_DEFAULT;
}

function probe(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let child;
    try {
      // Same stdin reasoning as /execute: probes are non-interactive, so hand the
      // child a null stdin rather than an open pipe nothing will ever close.
      // Measured on this host: `node cline --version` takes 3.9s with stdin
      // inherited vs 2.2s with stdin closed, and cline intermittently hit the
      // full 30s probe timeout with an open pipe.
      child = spawn(cmd, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return finish({ available: false, error: e.code || String(e.message || e) });
    }
    let out = '';
    const timer = setTimeout(() => {
      killTree(child);
      finish({ available: false, error: 'timeout' });
    }, timeoutMs);
    const grab = (d) => { if (out.length < 300) out += d.toString(); };
    child.stdout.on('data', grab);
    child.stderr.on('data', grab);
    child.on('error', (e) => { clearTimeout(timer); finish({ available: false, error: e.code || String(e.message || e) }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ available: code === 0, exitCode: code, version: (out.trim().split('\n')[0] || '').slice(0, 60) || null });
    });
  });
}

const STARTED_AT = Date.now();

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    const auth = req.headers['authorization'] || '';
    if (auth !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    sampleCpuPercent(120).then((cpuPct) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        uptime_ms: Date.now() - STARTED_AT,
        allowedRoot: ALLOWED_ROOT,
        ramFreeMb: Math.round(os.freemem() / 1e6),
        ramTotalMb: Math.round(os.totalmem() / 1e6),
        cpuPct,
      }));
    });
    return;
  }

  // Runner availability. /health answers "is the host alive"; this answers
  // "can the host actually execute anything" — which is what /testrunners and
  // the Execution Manager's routing need before choosing a runner.
  if (req.method === 'GET' && req.url === '/runners') {
    const auth = req.headers['authorization'] || '';
    if (auth !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const names = Object.keys(PROBES);
    Promise.all(names.map((n) => {
      const [cmd, args] = PROBES[n]();
      // Measure probe latency per runner — this is the "latency" column the
      // dashboard shows, and it is also how a degrading runner (still available
      // but crawling) becomes visible before it starts failing outright.
      const t0 = Date.now();
      return probe(cmd, args, probeTimeoutFor(n)).then((r) => {
        const ms = Date.now() - t0;
        recordProbe(n, { ms, available: r.available, error: r.error });
        return { ...r, probe_ms: ms };
      });
    })).then((results) => {
      const runners = {};
      names.forEach((n, i) => { runners[n] = results[i]; });
      const available = names.filter((n) => runners[n].available);
      saveStats();
      log(`/runners -> ${available.length}/${names.length} available: ${available.join(',')}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        available_count: available.length,
        total: names.length,
        available,
        runners,
      }));
    }).catch((e) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(e && e.message || e) }));
    });
    return;
  }

  // Accumulated per-runner execution telemetry. Deliberately does NOT probe
  // anything: /runners is the live-liveness call (seconds, spawns 6 processes),
  // this is a cheap read of counters so a dashboard can poll it freely.
  if (req.method === 'GET' && req.url === '/stats') {
    const auth = req.headers['authorization'] || '';
    if (auth !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const runners = {};
    for (const [type, s] of Object.entries(STATS.runners)) {
      runners[type] = {
        ...s,
        avg_ms: s.runs > 0 ? Math.round(s.total_ms / s.runs) : null,
        success_rate: s.runs > 0 ? Math.round((s.ok / s.runs) * 100) : null,
      };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      since: STATS.since,           // counters persist across restarts; this is when they were first started
      agent_uptime_ms: Date.now() - STARTED_AT,
      runners,
    }));
    return;
  }

  // Launch Profile Registry, with live configuration status. Re-reads the file
  // on each call so an operator can edit profiles without restarting the agent.
  // NEVER returns a secret — only whether the named env var is present.
  if (req.method === 'GET' && req.url === '/profiles') {
    const auth = req.headers['authorization'] || '';
    if (auth !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    PROFILE_REGISTRY = loadProfiles();
    const out = {};
    for (const [name, p] of Object.entries(PROFILE_REGISTRY.profiles)) {
      const r = resolveProfile(name);
      out[name] = {
        runner: p.runner,
        display_name: p.display_name,
        provider: p.provider,
        model: (p.model && p.model.id) || null,
        auth_mode: p.authentication ? p.authentication.mode : null,
        codex_profile: p.codex_profile || null,
        capabilities: p.capabilities || [],
        priority: p.priority,
        fallback_order: p.fallback_order,
        status: p.status,
        // The operationally useful bit: is this profile actually usable RIGHT NOW?
        configured: r.ok && r.missingEnv.length === 0,
        missing: r.ok ? r.missingEnv : [],
        requires_service: p.requires_service || null,
        evidence: p.evidence || null,
        warnings: p.warnings || [],
      };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      version: PROFILE_REGISTRY.version,
      updated: PROFILE_REGISTRY.updated || null,
      load_error: PROFILE_REGISTRY._error || null,
      count: Object.keys(out).length,
      configured_count: Object.values(out).filter(p => p.configured).length,
      profiles: out,
    }));
    return;
  }

  // Reliability Mission (2026-07-23): Mission Heartbeats + cancellation.
  // Handlers defined below (after this closure) alongside the other
  // Reliability Mission additions; dispatched here like every other route.
  if (req.method === 'GET' && req.url === '/missions/active') {
    handleMissionsActive(req, res);
    return;
  }
  if (req.method === 'POST' && req.url === '/cancel') {
    handleCancel(req, res);
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/missions/result')) {
    handleMissionResult(req, res);
    return;
  }

  if (req.method !== 'POST' || req.url !== '/execute') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found. POST /execute, GET /health, GET /runners, GET /stats, GET /profiles, GET /missions/active or POST /cancel only.' }));
    return;
  }

  const auth = req.headers['authorization'] || '';
  if (auth !== `Bearer ${TOKEN}`) {
    log(`REJECTED unauthorized request from ${req.socket.remoteAddress}`);
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  let body = '';
  req.on('data', (chunk) => { body += chunk; if (body.length > 1e6) req.destroy(); });
  req.on('end', () => {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }

    const { mission_id, type, cwd, profile, command } = payload;
    // MANUAL_OVERRIDE: an explicit, operator-only execution mode. When true, the
    // allowedRoot guard is skipped and the runner is launched from exactly the
    // requested cwd. This is NOT automatic and NOT a routing change — it is set
    // only by the /direct Telegram command (itself gated to the authorized
    // operator) and travels as an internal payload field, never from client args.
    // Nothing in this file ever sets it conditionally; it is passed through as-is.
    // The only behavioural difference vs normal execution is the missing
    // resolveWithinRoot call below. Queue, logging, gates, profiles are unchanged.
    const override = !!payload.override;

    // Reload the registry from disk on every call, same as GET /profiles
    // already does. Found live 2026-07-22: without this, an edited
    // launch-profiles.json (e.g. a corrected model id) silently did not take
    // effect for actual execution until an operator happened to call
    // GET /profiles or restart the agent - a stale in-memory cache
    // contradicting this file's own stated design goal ("operator can edit
    // profiles without restarting"). The file is small; re-parsing it per
    // request is cheap and removes the staleness footgun entirely.
    PROFILE_REGISTRY = loadProfiles();

    // Resolve the launch profile BEFORE doing anything else, so a bad profile
    // name or a missing credential is reported as such instead of surfacing
    // later as a confusing provider/auth error.
    const resolved = resolveProfile(profile);
    if (!resolved.ok) {
      log(`REJECTED bad profile: ${profile}`);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: resolved.error }));
      return;
    }
    if (resolved.profile) {
      // A profile pins the runner. Honour it, but refuse a contradictory request
      // rather than silently running something other than what was asked for.
      if (type && type !== resolved.profile.runner) {
        log(`REJECTED profile/type mismatch: profile=${profile} wants ${resolved.profile.runner}, request said ${type}`);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: `Launch profile "${profile}" runs on "${resolved.profile.runner}" but the request asked for type "${type}".`,
        }));
        return;
      }
      if (resolved.missingEnv.length) {
        log(`REJECTED profile ${profile}: missing env ${resolved.missingEnv.join(',')}`);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: `Launch profile "${profile}" is not configured on this host. Missing: ${resolved.missingEnv.join(', ')}.`,
          profile_status: resolved.profile.status,
          hint: resolved.profile.evidence || undefined,
        }));
        return;
      }
    }

    const effectiveType = (resolved.profile && resolved.profile.runner) || type;
    const runTimeout = resolveTimeoutMs(command, effectiveType, payload.timeoutMs);
    log(`REQUEST mission=${mission_id} type=${effectiveType}`
      + (resolved.name ? ` profile=${resolved.name} provider=${resolved.profile.provider}` : '')
      + ` cwd=${cwd || '(root)'} command=${command || '(none)'} timeout=${runTimeout}ms`);

    const runnerFn = RUNNERS[effectiveType];
    if (!runnerFn) {
      log(`REJECTED unknown type: ${effectiveType}`);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Unknown type "${effectiveType}". Allowed: ${Object.keys(RUNNERS).join(', ')}` }));
      return;
    }

    const workDir = override
      ? path.resolve(cwd || '.')
      : resolveWithinRoot(cwd);
    if (!override && workDir === null) {
      log(`REJECTED path traversal attempt: ${cwd}`);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'cwd resolves outside allowedRoot' }));
      return;
    }
    if (override) {
      // Don't log the real path — keep the audit trail lean; the mission row
      // already records override=true for history. Note that allowedRoot is a
      // cwd-guard, not a filesystem sandbox: every runner can still reach any
      // absolute path. MANUAL_OVERRIDE only removes the cwd restriction because
      // the operator explicitly asked DevOS to act as a pure dispatcher.
      log(`OVERRIDE mission=${mission_id} type=${effectiveType}${resolved.name ? ' profile=' + resolved.name : ''} execution_mode=MANUAL_OVERRIDE`);
    }

    // WORKER LIFECYCLE gates (2026-09-27): never a second copy of a running mission; one heavy worker at a time.
    if (mission_id && ACTIVE.has(mission_id)) {
      const cur = ACTIVE.get(mission_id);
      log(`REJECTED duplicate mission=${mission_id} (already running pid=${cur.pid})`);
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'MISSION_ALREADY_ACTIVE', mission_id, pid: cur.pid, startedAt: new Date(cur.startedAt).toISOString() }));
      return;
    }
    const heavy = HEAVY_TYPES.includes(effectiveType) || payload.heavy === true;
    if (heavy) {
      const holders = [...ACTIVE.entries()].filter(([, e]) => e.heavy);
      if (holders.length >= MAX_HEAVY) {
        log(`REJECTED LOCAL_HEAVY_BUSY mission=${mission_id} holder=${holders[0][0]}`);
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'LOCAL_HEAVY_BUSY', mission_id, holder: holders[0][0], holder_type: holders[0][1].type, retryable: true }));
        return;
      }
      const needMb = Math.max(MIN_FREE_MB_HEAVY, Number(payload.min_free_mb) || 0);
      const freeMb = Math.round(os.freemem() / 1048576);
      if (freeMb < needMb) {
        log(`REJECTED LOCAL_HEAVY_LOW_MEMORY mission=${mission_id} free=${freeMb}MB need=${needMb}MB`);
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'LOCAL_HEAVY_LOW_MEMORY', mission_id, free_mb: freeMb, need_mb: needMb, retryable: true }));
        return;
      }
    }

    // Operator Bridge session plumbing. Only claude_code/codex participate;
    // every other runner is untouched and gets no session flags at all.
    const bridged = effectiveType === 'claude_code' || effectiveType === 'codex';
    const resumeSession = (bridged || effectiveType === 'agy') && payload.resume_session_id
      ? String(payload.resume_session_id) : '';
    // Mint the id ourselves on first run so the conversation is resumable even
    // for direct /execute calls that supply none. codex ignores this (it cannot
    // pin a session id) and we scrape its own id from stdout instead.
    const sessionId = resumeSession
      || (bridged ? String(payload.session_id || crypto.randomUUID()) : '');
    if (bridged && resumeSession) {
      log(`RESUME mission=${mission_id} type=${effectiveType} session=${resumeSession}`);
    }

    let cmd, cmdArgs;
    try {
      // `_codexProfile` is how the resolved profile reaches the codex runner.
      // Prefixed with _ to mark it as internal, not part of the public payload.
      [cmd, cmdArgs] = runnerFn({
        ...payload,
        _codexProfile: resolved.codexProfile,
        _sessionId: effectiveType === 'claude_code' ? sessionId : '',
        _resumeSession: resumeSession,
        _timeoutMs: runTimeout,
      });
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Bad arguments for type "${effectiveType}": ${e.message}` }));
      return;
    }

    // Profile environment overlays the agent's own environment. Empty for every
    // profile that needs no env (and for unprofiled calls), so the spawn
    // environment is byte-identical to before in the backward-compatible path.
    //
    // claude_code additionally gets the environment sanitiser above, applied
    // BEFORE the profile overlay so a profile keeps the last word.
    let spawnEnv;
    if (effectiveType === 'claude_code') {
      spawnEnv = { ...process.env, ...CLAUDE_CODE_ENV_OVERRIDE, ...resolved.env };
      for (const k of CLAUDE_CODE_ENV_DELETE) {
        if (!(k in resolved.env)) delete spawnEnv[k];
      }
    } else {
      spawnEnv = Object.keys(resolved.env).length
        ? { ...process.env, ...resolved.env }
        : process.env;
    }

    let child;
    try {
      // stdio: stdin MUST be closed, not left as an open pipe.
      //
      // `codex exec` reads stdin for additional input even when a prompt is
      // passed as an argument ("Reading additional input from stdin..."). Node's
      // default stdio gives the child an open pipe that nothing ever writes to or
      // closes, so codex blocks waiting for EOF and is eventually killed at the
      // full timeout. Observed: mission PROFILE-E2E ran 900056ms and was KILLED,
      // while the identical command from a shell finished in ~30s — the shell
      // supplied EOF, the agent did not.
      //
      // 'ignore' hands the child a null stdin, which is correct for every runner
      // here: all of them are non-interactive by design.
      child = spawn(cmd, cmdArgs, {
        cwd: workDir, shell: false, windowsHide: true, env: spawnEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      log(`SPAWN ERROR mission=${mission_id}: ${e.message}`);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
      return;
    }

    let stdout = '', stderr = '', settled = false, killed = false;
    const startedAt = Date.now();
    const killTimer = setTimeout(() => {
      if (settled) return;
      killed = true;
      stderr += `\n[agent] Stopping: exceeded timeoutMs (${runTimeout}ms for type "${effectiveType}")`;
      const rec = supervisor.get(trackKey);
      supervisor.stopTree(child.pid, rec && rec.created, STOP_GRACE_MS, 'timeout').catch(() => killTree(child));
    }, runTimeout);

    // Execution logging + active-mission registry (Reliability Mission,
    // 2026-07-23). Registered here, right after a successful spawn, and
    // cleaned up in the close/error handlers below — the same single
    // lifecycle the timeout/kill logic already uses.
    const execId = newExecId();
    const trackKey = mission_id || ('anon-' + execId);
    const execLog = openExecLog(mission_id, execId);
    const activeEntry = {
      command: command || '', type: effectiveType, profile: resolved.name || '',
      provider: (resolved.profile && resolved.profile.provider) || effectiveType,
      model: (resolved.profile && resolved.profile.model && resolved.profile.model.id) || '',
      cwd: workDir, startedAt, timeoutMs: runTimeout, pid: child.pid, child,
      lastLine: '', lastLineAt: startedAt, cancelRequested: false, heavy, execId,
    };
    ACTIVE.set(trackKey, activeEntry);
    supervisor.register(trackKey, { pid: child.pid, execId, type: effectiveType, profile: resolved.name || '', heavy, cwd: workDir,
      logFile: execLog.file, startedAt, timeoutMs: runTimeout }).catch((e) => log(`SUPERVISOR register failed: ${e.message}`));
    // Descendant capture for heavy workers so grandchildren (browsers, sub-agents) can be reaped after exit.
    const descTimer = heavy ? setInterval(() => { supervisor.refreshDescendants(trackKey).catch(() => {}); }, 20000) : null;

    child.stdout.on('data', (d) => {
      stdout += d;
      trackLastLine(activeEntry, d);
      appendExecLog(execLog.stream, 'OUT', d);
    });
    child.stderr.on('data', (d) => {
      stderr += d;
      trackLastLine(activeEntry, d);
      appendExecLog(execLog.stream, 'ERR', d);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      const ms = Date.now() - startedAt;
      recordRun(effectiveType, { ms, exitCode: code, killed, mission_id });
      // Runner type and duration are now on the RESULT line too, so agent.log
      // stays independently readable without joining back to REQUEST.
      // Operator Bridge: a paused run is NOT a failure and NOT a completion.
      // Only claude_code/codex can pause, and only via the exact sentinel, so
      // every other runner takes the original path byte-for-byte.
      const opReq = bridged && !killed ? parseOperatorRequest(stdout) : null;
      // codex prints its own session id; claude uses the one we pinned.
      const codexSid = effectiveType === 'codex'
        ? (CODEX_SESSION_RE.exec(stdout) || CODEX_SESSION_RE.exec(stderr) || [])[1] || ''
        : '';
      let agyJson = null;
      if (effectiveType === 'agy') { try { agyJson = JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).pop() || '{}'); } catch (e) { agyJson = null; } }
      const effSession = effectiveType === 'codex'
        ? (codexSid || resumeSession || '')
        : effectiveType === 'agy' ? String((agyJson && agyJson.conversation_id) || resumeSession || '') : sessionId;

      // Reliability Mission cleanup: cancellation is set by POST /cancel
      // (distinct from `killed`, which the timeout timer above sets) — a
      // process can be dead for either reason, never both, so the two flags
      // never collide. Registry entry and log stream are both scoped to this
      // one execution, so both are torn down together, here, once.
      const cancelled = !!activeEntry.cancelRequested;
      const finishedAt = Date.now();
      ACTIVE.delete(trackKey);
      if (descTimer) clearInterval(descTimer);
      supervisor.reapLeftovers(trackKey).catch(() => []).then((left) => {
        if (left && left.length) appendExecLog(execLog.stream, 'AGENT', `reaped leftover descendants ${left.join(',')}\n`);
        supervisor.unregister(trackKey);
      });
      appendExecLog(execLog.stream, 'AGENT', `exit=${code} ms=${ms} timedOut=${killed} cancelled=${cancelled}\n`);
      if (execLog.stream) { try { execLog.stream.end(); } catch (e) { /* ignore */ } }

      log(`RESULT mission=${mission_id} type=${effectiveType}${resolved.name ? ' profile=' + resolved.name : ''}${override ? ' mode=MANUAL_OVERRIDE' : ''} exit=${code} ms=${ms}${killed ? ' KILLED(timeout)' : ''}${cancelled ? ' CANCELLED' : ''}${opReq ? ' status=WAITING_FOR_OPERATOR' : ''}`);
      if (opReq) {
        log(`OPERATOR_INPUT_REQUIRED mission=${mission_id} session=${effSession || '(none)'} q=${opReq.question.slice(0, 160)}`);
      }
      supervisor.saveResult(mission_id, { exitCode: code, durationMs: ms, timedOut: killed, cancelled, execId, logFile: execLog.file,
        type: effectiveType, profile: activeEntry.profile, sessionId: effSession, waitingForOperator: !!opReq,
        startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(),
        stdoutTail: stdout.slice(-2000), stderrTail: stderr.slice(-1000), agy: agyJson ? { status: agyJson.status, response: String(agyJson.response || '').slice(0, 4000), usage: agyJson.usage } : undefined });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        exitCode: code,
        durationMs: ms,
        timedOut: killed,
        stdout: stdout.slice(0, 8000),
        stderr: stderr.slice(0, 4000),
        // New, additive fields. Absent/false for every non-bridged runner, so
        // existing consumers that ignore them behave exactly as before.
        waitingForOperator: !!opReq,
        operatorQuestion: opReq ? opReq.question : '',
        operatorContext: opReq ? opReq.context : '',
        sessionId: effSession,
        // codex resume needs SOME handle; --last is the documented fallback
        // when it did not print an id we could scrape.
        resumeHandle: effectiveType === 'codex' && !effSession && opReq ? '--last' : '',
        // Execution Logging fields (Reliability Mission, 2026-07-23) — all
        // additive; a caller that ignores them sees byte-identical behavior.
        execId,
        logFile: execLog.file,
        cancelled,
        provider: activeEntry.provider,
        model: activeEntry.model,
        profile: activeEntry.profile,
        startedAt: new Date(startedAt).toISOString(),
        finishedAt: new Date(finishedAt).toISOString(),
        stdoutTail: stdout.slice(-2000),
        stderrTail: stderr.slice(-1000),
        heavy,
        agy: agyJson ? { status: agyJson.status, response: String(agyJson.response || '').slice(0, 8000), num_turns: agyJson.num_turns, usage: agyJson.usage } : undefined,
      }));
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      const ms = Date.now() - startedAt;
      recordRun(effectiveType, { ms, exitCode: null, killed: false, error: err.message, mission_id });
      ACTIVE.delete(trackKey);
      if (descTimer) clearInterval(descTimer);
      supervisor.unregister(trackKey);
      supervisor.saveResult(mission_id, { exitCode: null, error: err.message, execId, type: effectiveType });
      if (execLog.stream) { try { execLog.stream.end(`[AGENT] error: ${err.message}\n`); } catch (e) { /* ignore */ } }
      log(`ERROR mission=${mission_id} type=${effectiveType}${resolved.name ? ' profile=' + resolved.name : ''} ms=${ms}: ${err.message}`);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    });
  });
});

// Active mission visibility (Mission Heartbeats, Reliability Mission
// 2026-07-23). Bearer-gated like every other route. A snapshot only —
// nothing here is persisted, so a mission that finishes simply disappears
// from this list on the very next poll, which is what lets heartbeats stop
// automatically with no extra bookkeeping on either side.
function handleMissionsActive(req, res) {
  const auth = req.headers['authorization'] || '';
  if (auth !== `Bearer ${TOKEN}`) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }
  const now = Date.now();
  const missions = [];
  for (const [missionId, e] of ACTIVE.entries()) {
    missions.push({
      mission_id: missionId,
      command: e.command,
      type: e.type,
      profile: e.profile,
      provider: e.provider,
      model: e.model,
      elapsedMs: now - e.startedAt,
      timeoutMs: e.timeoutMs,
      lastLine: e.lastLine,
      lastLineAgeMs: e.lastLineAt ? now - e.lastLineAt : null,
      pid: e.pid,
      heavy: !!e.heavy,
      startedAt: new Date(e.startedAt).toISOString(),
      execId: e.execId,
      stopping: !!e.cancelRequested,
    });
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: 'ok', count: missions.length, missions }));
}

// Cancellation primitive (Reliability Mission, 2026-07-23). Internal only —
// no Telegram /abort command calls this yet (a distinct, out-of-scope
// feature; see DEVELOPMENTOS-RELIABILITY-REPORT.md). Exists so the
// `cancelled` execution-log field is real rather than a permanently-false
// placeholder, and so a future /abort command has something to call. Kills
// the same way the timeout path already does (killTree), just triggered on
// demand instead of by a timer.
function handleCancel(req, res) {
  const auth = req.headers['authorization'] || '';
  if (auth !== `Bearer ${TOKEN}`) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; if (body.length > 1e4) req.destroy(); });
  req.on('end', () => {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }
    const missionId = payload.mission_id;
    const entry = missionId && ACTIVE.get(missionId);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `No active mission "${missionId}"` }));
      return;
    }
    entry.cancelRequested = true;
    log(`CANCEL REQUESTED mission=${missionId} pid=${entry.pid}`);
    const rec = supervisor.get(missionId);
    supervisor.stopTree(entry.pid, rec && rec.created, STOP_GRACE_MS, 'cancel').catch(() => killTree(entry.child));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mission_id: missionId, pid: entry.pid, stopping: true, graceMs: STOP_GRACE_MS }));
  });
}

// Last persisted result of a mission (2026-09-27). Lets a caller whose /execute HTTP call was lost (n8n
// restart, timeout) learn the real outcome instead of guessing; orphaned missions report outcome_unknown.
function handleMissionResult(req, res) {
  const auth = req.headers['authorization'] || '';
  if (auth !== `Bearer ${TOKEN}`) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }
  const q = new URL(req.url, 'http://x').searchParams; const missionId = q.get('mission_id');
  const active = missionId && ACTIVE.get(missionId);
  const result = missionId ? supervisor.getResult(missionId) : null;
  res.writeHead(result || active ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ mission_id: missionId, active: !!active, pid: active ? active.pid : null, result }));
}

if (require.main === module) {
  // Reconcile workers orphaned by a previous agent incarnation BEFORE accepting new work, so a restarted
  // agent never runs a second copy next to a still-running first one.
  supervisor.reconcileOrphans().then((report) => {
    if (report.length) log(`SUPERVISOR startup reconciled ${report.length} orphan record(s)`);
  }).catch((e) => log(`SUPERVISOR orphan reconcile failed: ${e.message}`)).finally(() => {
    server.listen(PORT, BIND_HOST, () => {
      log(`Host agent listening on ${BIND_HOST}:${PORT}, allowed root: ${ALLOWED_ROOT}`);
    });
  });
}

module.exports = { resolveTimeoutMs, execLogName, openExecLog, RUNNERS };
