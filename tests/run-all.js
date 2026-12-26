#!/usr/bin/env node
/**
 * DevelopmentOS — Clean-Environment Test & Validation Suite
 *
 * Runs completely offline using temporary mock configs and an isolated
 * ephemeral Host Agent port. Never reads personal credentials or touches a
 * live DevelopmentOS instance.
 *
 * Usage:
 *   node tests/run-all.js             # unit + isolated Host Agent integration
 *   node tests/run-all.js --unit-only # fast offline unit & workflow checks only
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const UNIT_ONLY = process.argv.includes('--unit-only');
const AGENT_JS = path.join(ROOT, 'execution', 'host-agent', 'agent.js');

let passed = 0;
let failed = 0;

function section(title) {
  console.log(`\n=== ${title} ===`);
}

function check(label, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    console.error(`  FAIL  ${label}${detail !== undefined ? ' -> ' + JSON.stringify(detail) : ''}`);
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function httpRequest(port, method, urlPath, headers, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      timeout: 30000,
      headers: {
        ...(headers || {}),
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (d) => { raw += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch { /* non-json */ }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`HTTP timeout ${method} ${urlPath}`)));
    if (body) req.write(body);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// 1. Canonical Workflow JSON Integrity, Security Hygiene & Code Compilation
// ---------------------------------------------------------------------------
function testWorkflowsAndHygiene() {
  section('1. Canonical Workflow Integrity & Security Hygiene');
  const { CANONICAL_WORKFLOWS, configureWorkflow } = require(path.join(ROOT, 'scripts', 'configure-workflows.js'));

  const secretPatterns = [
    ['telegram_bot_token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
    ['openai_key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
    ['openrouter_key', /\bsk-or-v1-[A-Za-z0-9]{20,}\b/],
    ['anthropic_key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
    ['github_pat', /\b(ghp_|gho_|github_pat_)[A-Za-z0-9_]{20,}\b/],
    ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
    ['personal_tg_id', /\b1980231019\b/],
    ['personal_ngrok', /lint-recovery-daringly\.ngrok-free\.dev/],
    ['personal_email', /rizveeahmed08@gmail\.com/i],
  ];

  for (const name of CANONICAL_WORKFLOWS) {
    const p = path.join(ROOT, 'workflows', name);
    const raw = fs.readFileSync(p, 'utf8');
    let wf = null;
    try { wf = JSON.parse(raw); } catch (e) { check(`${name} valid JSON`, false, e.message); continue; }
    check(`${name} valid JSON with nodes (${wf.nodes.length})`, Array.isArray(wf.nodes) && wf.nodes.length > 0);
    check(`${name} stripped of personal export metadata`, !wf.shared && !wf.activeVersion);

    let leaked = null;
    for (const [label, rx] of secretPatterns) {
      if (rx.test(raw)) { leaked = label; break; }
    }
    check(`${name} contains no secrets or personal identifiers`, leaked === null, leaked);

    // Every Code node compiles
    let compileErr = null;
    for (const n of wf.nodes) {
      if (n.type === 'n8n-nodes-base.code' && n.parameters && typeof n.parameters.jsCode === 'string') {
        try {
          new Function('$', '$input', '$json', '$env', 'return (async () => {\n' + n.parameters.jsCode + '\n})');
        } catch (e) {
          compileErr = `${n.name}: ${e.message}`;
          break;
        }
      }
    }
    check(`${name} all Code nodes compile`, compileErr === null, compileErr);
  }

  // Test configureWorkflow transformation
  const mainWf = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'wf_main_v2.json'), 'utf8'));
  const configured = configureWorkflow(mainWf, {
    telegramUserId: 987654321,
    hostAgentUrl: 'http://host.docker.internal:7477',
    webhookId: '11111111-2222-3333-4444-555555555555',
    tableMap: { missions: 'TBL_MISSIONS_NEW' },
  });
  const authNode = configured.nodes.find((n) => n.name === 'Authentication & Basic Parser');
  check('configureWorkflow injects user Telegram ID into auth allowlist', authNode.parameters.jsCode.includes('const allowedIds = [987654321];'));
  const trigNode = configured.nodes.find((n) => n.name === 'Telegram Trigger1');
  check('configureWorkflow injects fresh webhook UUID', trigNode.webhookId === '11111111-2222-3333-4444-555555555555');
  const hasDockerHost = JSON.stringify(configured).includes('http://host.docker.internal:7477');
  check('configureWorkflow rewrites Host Agent URL', hasDockerHost);
  const hasMappedTable = JSON.stringify(configured).includes('TBL_MISSIONS_NEW');
  check('configureWorkflow maps Data Table IDs', hasMappedTable);
}

// ---------------------------------------------------------------------------
// 2. Telegram Auth Allowlist (Real Code from wf_main_v2.json)
// ---------------------------------------------------------------------------
function testTelegramAuth() {
  section('2. Telegram Authorization (Fail-Closed & Allowlist)');
  const { configureWorkflow } = require(path.join(ROOT, 'scripts', 'configure-workflows.js'));
  const mainWf = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'wf_main_v2.json'), 'utf8'));

  const runAuth = (wf, update, envObj) => {
    const node = wf.nodes.find((n) => n.name === 'Authentication & Basic Parser');
    const fn = new Function('$', '$env', node.parameters.jsCode);
    return fn(() => ({ item: { json: update } }), envObj || {});
  };

  const sampleMsg = (uid, text) => ({
    message: {
      message_id: 10,
      date: 1700000000,
      chat: { id: uid },
      from: { id: uid, username: 'tester' },
      text,
    },
  });

  // Unconfigured template with no env MUST drop all users (fail-closed)
  check('unconfigured template drops unknown user (fail-closed)', runAuth(mainWf, sampleMsg(123456, '/ping'), {}).length === 0);
  check('unconfigured template honors $env.DEVOS_TELEGRAM_USER_ID', runAuth(mainWf, sampleMsg(555000, '/ping'), { DEVOS_TELEGRAM_USER_ID: '555000' }).length === 1);

  // Configured workflow allows ONLY configured user
  const configured = configureWorkflow(mainWf, {
    telegramUserId: 777888999,
    hostAgentUrl: 'http://127.0.0.1:7477',
    webhookId: '00000000-0000-0000-0000-000000000001',
    tableMap: null,
  });
  const allowedRes = runAuth(configured, sampleMsg(777888999, '/build git:status'));
  check('configured workflow accepts authorized numeric user_id', allowedRes.length === 1 && allowedRes[0].json.input.command === '/build' && allowedRes[0].json.input.arguments === 'git:status');
  check('configured workflow rejects unauthorized user_id', runAuth(configured, sampleMsg(111222333, '/build git:status')).length === 0);

  // Inline callback_query parsing
  const cbRes = runAuth(configured, {
    callback_query: {
      from: { id: 777888999, username: 'tester' },
      data: '/approve M-123456',
      message: { message_id: 42, date: 1700000000, chat: { id: 777888999 } },
    },
  });
  check('callback_query parses inline button command & args', cbRes.length === 1 && cbRes[0].json.input.command === '/approve' && cbRes[0].json.input.arguments === 'M-123456');
}

// ---------------------------------------------------------------------------
// 3. Decision Engine Classification (Real Code from wf_decision_engine.json)
// ---------------------------------------------------------------------------
function testDecisionEngine() {
  section('3. Decision Engine Safety Gate (Level A / B / C)');
  const deWf = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'wf_decision_engine.json'), 'utf8'));
  const code = deWf.nodes.find((n) => n.name === 'Classify Output').parameters.jsCode;
  const classify = (input) => {
    const fn = new Function('$input', code);
    return fn({ first: () => ({ json: input }) })[0].json;
  };

  check('benign git:status -> Level A', classify({ mission_id: 'M-1', command: '/build', arguments: 'git:status', output: '' }).decision_level === 'A');
  check('/deploy -> Level C unconditionally', classify({ mission_id: 'M-2', command: '/deploy', arguments: 'staging', output: '' }).decision_level === 'C');
  check('rm -rf -> Level C', classify({ mission_id: 'M-3', command: '/build', arguments: 'ps: rm -rf ./tmp', output: '' }).decision_level === 'C');
  check('PowerShell alias ri -Recurse -Force -> Level C', classify({ mission_id: 'M-4', command: '/build', arguments: 'ps: ri -Recurse -Force foo', output: '' }).decision_level === 'C');
  check('git reset --hard -> Level C', classify({ mission_id: 'M-5', command: '/build', arguments: 'git:reset --hard HEAD~1', output: '' }).decision_level === 'C');
  check('.env access -> Level C', classify({ mission_id: 'M-6', command: '/build', arguments: 'cat .env', output: '' }).decision_level === 'C');
  check('format C: -> Level C', classify({ mission_id: 'M-7', command: '/build', arguments: 'ps: format C:', output: '' }).decision_level === 'C');
  check('negated prose "Do NOT Restart the server" -> Level A (no false positive)', classify({ mission_id: 'M-8', command: '/build', arguments: 'claude: update docs and Do NOT Restart anything', output: '' }).decision_level === 'A');
  check('benign prose "use the new format for reports" -> Level A', classify({ mission_id: 'M-9', command: '/build', arguments: 'claude: create a new format for weekly reports', output: '' }).decision_level === 'A');
  check('architecture/refactor prompt -> Level B', classify({ mission_id: 'M-10', command: '/build', arguments: 'claude: refactor the queue architecture', output: '' }).decision_level === 'B');
}

// ---------------------------------------------------------------------------
// 4. Execution Profile Selector (Real Code from wf_queue_processor.json)
// ---------------------------------------------------------------------------
function testExecutionProfileSelector() {
  section('4. Execution Profile Routing & Fallback (Offline)');
  const qpWf = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'wf_queue_processor.json'), 'utf8'));
  const code = qpWf.nodes.find((n) => n.name === 'Select Execution Profile').parameters.jsCode;

  const makeSelector = ({ mission, rows, liveProfiles }) => {
    const stub = (name) => {
      if (name === 'Pick Next Eligible Mission') return { item: { json: mission } };
      if (name === 'Combine Execution Profiles') return { item: { json: { rows } } };
      throw new Error(`Unexpected node: ${name}`);
    };
    const fn = new Function('$', '$json', code);
    return () => fn(stub, { profiles: liveProfiles })[0].json;
  };
  const tier = (over) => Object.assign({
    tier: 't', runner: 'r', provider: 'p', model: 'm', enabled: true, priority: 5,
    health: 'ok', consecutive_failures: 0, cooldown_until: '', cooldown_minutes: 15,
    time_window_start: '', time_window_end: '',
  }, over);
  const m = (over) => Object.assign({
    mission_id: 'M-T', routing_mode: 'auto', tried_profiles: '[]', last_profile: '', preferred_profile: '',
  }, over);
  const cfg = (names) => Object.fromEntries(names.map((n) => [n, { configured: true }]));

  const A = tier({ tier: 'a', priority: 1 });
  const B = tier({ tier: 'b', priority: 2 });
  const C = tier({ tier: 'c', priority: 3 });

  check('picks lowest priority number when all healthy', makeSelector({ mission: m(), rows: [B, A, C], liveProfiles: cfg(['a', 'b', 'c']) })().profile === 'a');
  check('skips disabled tier', makeSelector({ mission: m(), rows: [tier({ tier: 'a', priority: 1, enabled: false }), B, C], liveProfiles: cfg(['a', 'b', 'c']) })().profile === 'b');
  check('skips unconfigured tier (missing API key)', makeSelector({ mission: m(), rows: [A, B, C], liveProfiles: cfg(['b', 'c']) })().profile === 'b');
  check('skips cooling-down tier', makeSelector({ mission: m(), rows: [tier({ tier: 'a', priority: 1, health: 'down', cooldown_until: new Date(Date.now() + 600000).toISOString() }), B, C], liveProfiles: cfg(['a', 'b', 'c']) })().profile === 'b');
  check('exhausted when all tried', (() => { const r = makeSelector({ mission: m({ tried_profiles: '["a","b","c"]' }), rows: [A, B, C], liveProfiles: cfg(['a', 'b', 'c']) })(); return r.applies && !r.selected && r.exhausted; })());
  check('manual routing_mode passes through untouched', (() => { const r = makeSelector({ mission: m({ routing_mode: 'manual' }), rows: [A, B, C], liveProfiles: cfg(['a', 'b', 'c']) })(); return !r.applies && r.proceed; })());
  check('last_profile affinity takes precedence', makeSelector({ mission: m({ last_profile: 'c', preferred_profile: 'b' }), rows: [A, B, C], liveProfiles: cfg(['a', 'b', 'c']) })().profile === 'c');
  check('preferred_profile honored when no last_profile', makeSelector({ mission: m({ preferred_profile: 'b' }), rows: [A, B, C], liveProfiles: cfg(['a', 'b', 'c']) })().profile === 'b');
}

// ---------------------------------------------------------------------------
// 5. Existing Offline Suites (Worker Lifecycle + Exec Log Name)
// ---------------------------------------------------------------------------
function testExistingOfflineSuites() {
  section('5. Worker Lifecycle & Exec-Log Regression Suites');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devos-unit-cfg-'));
  const mockCfg = path.join(tmpDir, 'config.json');
  fs.writeFileSync(mockCfg, JSON.stringify({
    port: 0,
    bindHost: '127.0.0.1',
    token: crypto.randomBytes(32).toString('hex'),
    allowedRoot: tmpDir,
    timeoutMs: 30000,
    timeoutPolicy: { defaultMinutes: 15, byCommand: { '/direct': 5, '/review': 10, '/fix': 15, '/build': 45, '/refactor': 45, '/research': 60 } },
    timeoutMsByType: { claude_code: 900000, codex: 900000 },
  }));

  const execLogRun = spawnSync(process.execPath, [path.join(ROOT, 'execution', 'host-agent', 'test_exec_log_name.js')], {
    env: { ...process.env, HOST_AGENT_CONFIG: mockCfg, HOST_AGENT_STATE_DIR: path.join(tmpDir, 'state') },
    encoding: 'utf8',
  });
  check('test_exec_log_name.js passes with mock config (27/27)', execLogRun.status === 0 && /27\/27 checks passed/.test(execLogRun.stdout), execLogRun.stderr || execLogRun.stdout.slice(-200));

  const wlRun = spawnSync(process.execPath, [
    path.join(ROOT, 'migrations', 'test_2026-09-27-worker-lifecycle.js'),
    path.join(ROOT, 'workflows', 'wf_queue_processor.json'),
    path.join(ROOT, 'workflows', 'wf_main_v2.json'),
  ], { encoding: 'utf8' });
  check('test_2026-09-27-worker-lifecycle.js passes on sanitized workflows (27/27)', wlRun.status === 0 && /27\/27 checks passed/.test(wlRun.stdout), wlRun.stderr || wlRun.stdout.slice(-200));

  const cliPath = path.join(ROOT, 'bin', 'developmentos.js');
  const cliVer = spawnSync(process.execPath, [cliPath, 'version'], { encoding: 'utf8' });
  check('CLI `developmentos version` prints package version', cliVer.status === 0 && /developmentos\s+0\.5\.1/.test(cliVer.stdout), cliVer.stdout);
  const cliHelp = spawnSync(process.execPath, [cliPath, 'help'], { encoding: 'utf8' });
  check('CLI `developmentos help` exits 0 with command list', cliHelp.status === 0 && /ghcr\.io\/rizvee355\/developmentos/.test(cliHelp.stdout));
  const cliBad = spawnSync(process.execPath, [cliPath, 'nonexistent-subcmd'], { encoding: 'utf8' });
  check('CLI rejects unknown subcommand with non-zero exit', cliBad.status !== 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 6. Clean-Environment Host Agent Fail-Closed & Isolated Integration Tests
// ---------------------------------------------------------------------------
async function testHostAgentIsolated() {
  section('6. Host Agent Fail-Closed & Isolated Integration');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devos-agent-int-'));
  const workDir = path.join(tmpDir, 'workspace');
  const stateDir = path.join(tmpDir, 'state');
  fs.mkdirSync(workDir, { recursive: true });

  // 6a. Missing config fails closed
  const missingRun = spawnSync(process.execPath, [AGENT_JS], {
    env: { ...process.env, HOST_AGENT_CONFIG: path.join(tmpDir, 'does-not-exist.json'), HOST_AGENT_STATE_DIR: stateDir },
    encoding: 'utf8',
  });
  check('agent refuses to start when config.json is missing', missingRun.status !== 0);

  // 6b. Placeholder token fails closed
  const placeholderCfg = path.join(tmpDir, 'placeholder.json');
  fs.writeFileSync(placeholderCfg, JSON.stringify({
    port: 17477, bindHost: '127.0.0.1', token: 'REPLACE_ME__64_HEX_CHARS__SEE_README', allowedRoot: workDir,
  }));
  const phRun = spawnSync(process.execPath, [AGENT_JS], {
    env: { ...process.env, HOST_AGENT_CONFIG: placeholderCfg, HOST_AGENT_STATE_DIR: stateDir },
    encoding: 'utf8',
  });
  check('agent refuses to start with placeholder token', phRun.status !== 0 && /refusing to start/i.test(phRun.stderr));

  // 6c. Live isolated instance with mock token on ephemeral port
  const port = 17400 + Math.floor(Math.random() * 500);
  const mockToken = crypto.randomBytes(32).toString('hex');
  const validCfg = path.join(tmpDir, 'valid.json');
  fs.writeFileSync(validCfg, JSON.stringify({
    port,
    bindHost: '127.0.0.1',
    token: mockToken,
    allowedRoot: workDir,
    timeoutMs: 30000,
    timeoutPolicy: { defaultMinutes: 15, byCommand: { '/direct': 5, '/review': 10, '/fix': 15, '/build': 45, '/refactor': 45, '/research': 60 } },
    minFreeMbForHeavy: 0,
  }));

  fs.writeFileSync(path.join(workDir, 'hello.js'), "console.log('DEVOS_CLEAN_ENV_OK');\n");
  fs.writeFileSync(path.join(workDir, 'sleep.js'), "setTimeout(() => console.log('done'), 30000);\n");

  const env = { ...process.env, HOST_AGENT_CONFIG: validCfg, HOST_AGENT_PORT: String(port), HOST_AGENT_STATE_DIR: stateDir };
  delete env.NVIDIA_API_KEY; // ensure codex-nvidia is unconfigured for missing-env check

  const agent = spawn(process.execPath, [AGENT_JS], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  try {
    let healthy = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await httpRequest(port, 'GET', '/health', { Authorization: `Bearer ${mockToken}` });
        if (r.status === 200 && r.json && r.json.status === 'ok') { healthy = true; break; }
      } catch { /* booting */ }
      await sleep(250);
    }
    check('isolated Host Agent starts cleanly with mock config', healthy);
    if (!healthy) return;

    const authHeaders = { Authorization: `Bearer ${mockToken}` };

    const noAuth = await httpRequest(port, 'GET', '/health', {});
    check('GET /health without token -> 401', noAuth.status === 401);

    const badAuth = await httpRequest(port, 'GET', '/health', { Authorization: 'Bearer wrong-token' });
    check('GET /health with wrong token -> 401', badAuth.status === 401);

    const profiles = await httpRequest(port, 'GET', '/profiles', authHeaders);
    check('GET /profiles returns Launch Profile Registry', profiles.status === 200 && profiles.json.count >= 4);

    const stats = await httpRequest(port, 'GET', '/stats', authHeaders);
    check('GET /stats returns telemetry payload', stats.status === 200 && stats.json.status === 'ok');

    const active = await httpRequest(port, 'GET', '/missions/active', authHeaders);
    check('GET /missions/active returns empty array initially', active.status === 200 && Array.isArray(active.json.missions));

    const trav = await httpRequest(port, 'POST', '/execute', authHeaders, { mission_id: 'T-TRAV', type: 'node', cwd: '../../', script: 'hello.js' });
    check('POST /execute blocks cwd path traversal -> 403', trav.status === 403);

    const badType = await httpRequest(port, 'POST', '/execute', authHeaders, { mission_id: 'T-BAD', type: 'bash_evil', cwd: '.' });
    check('POST /execute rejects unknown runner type -> 400', badType.status === 400);

    const badProf = await httpRequest(port, 'POST', '/execute', authHeaders, { mission_id: 'T-PROF', profile: 'does-not-exist', cwd: '.' });
    check('POST /execute rejects unknown profile -> 400', badProf.status === 400);

    const missingKey = await httpRequest(port, 'POST', '/execute', authHeaders, { mission_id: 'T-NV', profile: 'codex-nvidia', cwd: '.', prompt: 'hi' });
    check('POST /execute refuses unconfigured profile naming missing env var', missingKey.status === 400 && /NVIDIA_API_KEY/.test(missingKey.json.error));

    const runNode = await httpRequest(port, 'POST', '/execute', authHeaders, { mission_id: 'T-NODE-1', type: 'node', cwd: '.', script: 'hello.js', command: '/direct' });
    check('POST /execute runs node script inside allowedRoot', runNode.status === 200 && runNode.json.exitCode === 0 && /DEVOS_CLEAN_ENV_OK/.test(runNode.json.stdout));
    check('POST /execute creates persistent exec log file', typeof runNode.json.logFile === 'string' && fs.existsSync(runNode.json.logFile));

    // Cancel flow
    const cancelProm = httpRequest(port, 'POST', '/execute', authHeaders, { mission_id: 'T-CANCEL-1', type: 'node', cwd: '.', script: 'sleep.js', command: '/fix' });
    await sleep(800);
    const midActive = await httpRequest(port, 'GET', '/missions/active', authHeaders);
    const tracked = midActive.json.missions.find((x) => x.mission_id === 'T-CANCEL-1');
    check('in-flight mission visible in GET /missions/active with policy timeout (/fix = 15m)', !!tracked && tracked.timeoutMs === 900000);
    const cancelResp = await httpRequest(port, 'POST', '/cancel', authHeaders, { mission_id: 'T-CANCEL-1' });
    check('POST /cancel accepts cancellation', cancelResp.status === 200 && cancelResp.json.ok === true);
    const cancelRes = await cancelProm;
    check('cancelled mission returns cancelled:true & timedOut:false', cancelRes.status === 200 && cancelRes.json.cancelled === true && cancelRes.json.timedOut === false);
  } finally {
    try { agent.kill(); } catch { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

(async () => {
  testWorkflowsAndHygiene();
  testTelegramAuth();
  testDecisionEngine();
  testExecutionProfileSelector();
  testExistingOfflineSuites();
  if (!UNIT_ONLY) {
    await testHostAgentIsolated();
  }
  console.log(`\n========================================`);
  console.log(`Total: ${passed} passed, ${failed} failed`);
  console.log(`========================================`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((e) => {
  console.error('TEST RUNNER CRASHED:', e);
  process.exit(2);
});
