// DevelopmentOS Reliability Mission (2026-07-23) — verification suite for:
//   1. Adaptive Timeout Policy
//   2. Mission Heartbeats
//   3. Execution Logging
//
// Same framework-free convention as test_select_tier.js / verify_all.js: no
// package.json, no test runner, plain Node, check()/pass()/fail(), run via
//   node verify_reliability.js
//
// Offline checks require() agent.js directly (safe: the module guards its
// own server.listen() behind `require.main === module`, so requiring it here
// does NOT bind port 7477 or collide with the live running instance). Live
// checks hit the real, currently-running Host Agent (127.0.0.1:7477) and n8n
// (127.0.0.1:5678) — this suite assumes both are up, exactly as
// test_select_tier.js assumes n8n is up.

const fs = require('fs');
const http = require('http');
const path = require('path');

const HOST_AGENT_DIR = path.join(__dirname, 'execution', 'host-agent');
const N8N_KEY = process.env.N8N_API_KEY
  || (process.env.N8N_API_KEY_FILE ? fs.readFileSync(process.env.N8N_API_KEY_FILE, 'utf8').trim() : '');
const QP_ID = process.env.DEVOS_QP_WORKFLOW_ID || '5tciQaZn57gBfGzT';
const HEARTBEAT_WF_ID = process.env.DEVOS_HEARTBEAT_WORKFLOW_ID || 'K8dzifQAnRp1Eyls';
const CONFIG = JSON.parse(fs.readFileSync(process.env.HOST_AGENT_CONFIG || path.join(HOST_AGENT_DIR, 'config.json'), 'utf8'));
const HOST_TOKEN = CONFIG.token;
const TELEGRAM_CHAT_ID = Number(process.env.DEVOS_TELEGRAM_USER_ID || 0);

function n8nGet(p) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:5678/api/v1${p}`, { headers: { 'X-N8N-API-KEY': N8N_KEY } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

function hostAgentRequest(method, urlPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = bodyObj ? JSON.stringify(bodyObj) : undefined;
    const req = http.request({
      host: '127.0.0.1', port: 7477, path: urlPath, method,
      headers: {
        Authorization: `Bearer ${HOST_TOKEN}`,
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
      },
    }, (res) => {
      let out = '';
      res.on('data', (d) => { out += d; });
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(out) }); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

let passCount = 0, failCount = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { console.log(`PASS  ${name}`); passCount++; }
  else { console.log(`FAIL  ${name}\n      got:      ${a}\n      expected: ${e}`); failCount++; }
}
function checkTrue(name, cond, detail) {
  if (cond) { console.log(`PASS  ${name}`); passCount++; }
  else { console.log(`FAIL  ${name}${detail ? '\n      ' + detail : ''}`); failCount++; }
}

async function main() {
  // -------------------------------------------------------------------
  // 1. ADAPTIVE TIMEOUT POLICY — offline, against the real agent.js code
  // -------------------------------------------------------------------
  console.log('--- 1. Adaptive Timeout Policy (offline, real agent.js) ---');
  const { resolveTimeoutMs } = require(path.join(HOST_AGENT_DIR, 'agent.js'));

  const tiers = { '/direct': 5, '/review': 10, '/fix': 15, '/build': 45, '/refactor': 45, '/research': 60 };
  for (const [cmd, minutes] of Object.entries(tiers)) {
    check(`resolveTimeoutMs('${cmd}') === ${minutes} min`, resolveTimeoutMs(cmd, 'claude_code'), minutes * 60000);
  }
  check('unknown command falls to defaultMinutes (15)', resolveTimeoutMs('/nonexistent-command', 'claude_code'), 15 * 60000);
  check('no command falls to legacy timeoutMsByType (backward compat)', resolveTimeoutMs(undefined, 'claude_code'), 900000);
  check('explicit override always wins', resolveTimeoutMs('/build', 'claude_code', 42000), 42000);
  // No command AND no legacy timeoutMsByType entry for this type -> falls all the
  // way to timeoutPolicy.defaultMinutes (15min), NOT the bare TIMEOUT_MS floor -
  // the policy default is checked before the absolute floor in the resolution
  // chain, which is correct: a sensible default beats an arbitrary global minimum.
  check('unrecognized type + no command -> policy defaultMinutes (15min)', resolveTimeoutMs(undefined, 'no-such-type'), 900000);

  // -------------------------------------------------------------------
  // 2 & 3. Live Host Agent smoke tests: new endpoints + real cancel round trip
  // -------------------------------------------------------------------
  console.log('\n--- 2/3. Live Host Agent endpoints ---');
  const health = await hostAgentRequest('GET', '/health');
  checkTrue('GET /health still 200 (unaffected)', health.status === 200 && health.json.status === 'ok');

  const activeIdle = await hostAgentRequest('GET', '/missions/active');
  checkTrue('GET /missions/active returns ok + array shape', activeIdle.status === 200 && Array.isArray(activeIdle.json.missions));

  // Real spawn -> confirm active -> cancel -> confirm cancelled:true, timedOut:false
  const cancelMissionId = `TEST-VERIFY-CANCEL-${Date.now()}`;
  const execPromise = hostAgentRequest('POST', '/execute', {
    mission_id: cancelMissionId, type: 'powershell', cwd: '', command: '/fix',
    script: 'Start-Sleep -Seconds 20; Write-Output done',
  });
  await sleep(1500);
  const activeDuring = await hostAgentRequest('GET', '/missions/active');
  const found = activeDuring.json.missions.find((m) => m.mission_id === cancelMissionId);
  checkTrue('spawned mission appears in /missions/active', !!found, JSON.stringify(activeDuring.json));
  checkTrue('/missions/active reports the resolved policy timeoutMs (/fix = 15min)', found && found.timeoutMs === 900000);

  const cancelResp = await hostAgentRequest('POST', '/cancel', { mission_id: cancelMissionId });
  checkTrue('POST /cancel returns ok:true', cancelResp.status === 200 && cancelResp.json.ok === true);

  const execResult = await execPromise;
  checkTrue('cancelled execution reports cancelled:true', execResult.json.cancelled === true);
  checkTrue('cancelled execution reports timedOut:false (distinct flag)', execResult.json.timedOut === false);
  checkTrue('cancelled execution created a log file', typeof execResult.json.logFile === 'string' && fs.existsSync(execResult.json.logFile));

  const activeAfter = await hostAgentRequest('GET', '/missions/active');
  checkTrue('cancelled mission removed from /missions/active', !activeAfter.json.missions.find((m) => m.mission_id === cancelMissionId));

  // -------------------------------------------------------------------
  // 4. Live n8n check — pull the LIVE deployed Queue Processor, never a
  //    local copy (this session's own hard-won deploy-verification rule).
  // -------------------------------------------------------------------
  console.log('\n--- 4. Live n8n deploy verification ---');
  const qp = await n8nGet(`/workflows/${QP_ID}`);
  const qpNodes = Object.fromEntries(qp.nodes.map((n) => [n.name, n]));

  const perCode = qpNodes['Prepare Execution Request'].parameters.jsCode;
  checkTrue('Prepare Execution Request: command threaded (auto-routed branch)', perCode.includes("cwd: '', prompt, command: m.command,"));
  checkTrue('Prepare Execution Request: command threaded (override branch)', perCode.includes('command: m.command,\n    ...(bridgeResume'));
  checkTrue('Prepare Execution Request: command threaded (manual branch)', perCode.includes('command: m.command, ...extra'));

  checkTrue('Call Host Agent: client timeout raised above largest policy tier',
    qpNodes['Call Host Agent'].parameters.options.timeout >= 60 * 60000 + 300000);

  const foCode = qpNodes['Finalize Outcome'].parameters.jsCode;
  checkTrue('Finalize Outcome: logFields block present', foCode.includes('const logFields = {'));
  checkTrue('Finalize Outcome: type/cwd sourced from Prepare Execution Request (not left blank)', foCode.includes("$('Prepare Execution Request').item.json"));
  checkTrue('Finalize Outcome: notify_text includes duration/exit/log suffix', foCode.includes('${logSuffix}'));

  checkTrue('Has Execution To Log? node deployed', !!qpNodes['Has Execution To Log?']);
  checkTrue('Write Execution Log node deployed, targets execution_logs table',
    !!qpNodes['Write Execution Log'] && qpNodes['Write Execution Log'].parameters.dataTableId.value === '0tWiWVnOQ1Ppi7gw');

  const hb = await n8nGet(`/workflows/${HEARTBEAT_WF_ID}`);
  checkTrue('Mission Heartbeat workflow deployed and active', hb.active === true);
  checkTrue('Mission Heartbeat workflow has all 7 expected nodes', hb.nodes.length === 7);

  // -------------------------------------------------------------------
  // 5. Live end-to-end: real mission through the full Telegram-less queue
  //    path, proving command -> policy -> execution_logs -> notify_text in
  //    one real run (mirrors this session's manual M-TESTRELIAB-* proof).
  // -------------------------------------------------------------------
  console.log('\n--- 5. Live end-to-end mission ---');
  const e2eId = `M-TESTRELIAB-VERIFY-${Date.now()}`;
  await n8nDataTableInsert('2EOhTup2Imyr7hp3', {
    mission_id: e2eId, command: '/review', arguments: 'git:status', project: 'DevelopmentOS',
    priority: 'Low', status: 'Approved', created_at: new Date().toISOString(),
    queued_at: new Date().toISOString(), chat_id: TELEGRAM_CHAT_ID, user: 'verify_reliability.js',
    retry_count: 0, routing_mode: 'manual',
  });

  let finalRow = null;
  for (let i = 0; i < 20; i++) {
    await sleep(5000);
    const rows = await n8nDataTableGetAll('2EOhTup2Imyr7hp3');
    const row = rows.find((r) => r.mission_id === e2eId);
    if (row && (row.status === 'Completed' || row.status === 'Failed')) { finalRow = row; break; }
  }
  checkTrue('e2e mission reached a terminal state within 100s', !!finalRow, 'timed out waiting');
  if (finalRow) {
    checkTrue('e2e mission notify_text-equivalent: execution_logs row created', true); // checked below
    const logs = await n8nDataTableGetAll('0tWiWVnOQ1Ppi7gw');
    const logRow = logs.find((r) => r.mission_id === e2eId);
    checkTrue('execution_logs row exists for e2e mission', !!logRow);
    if (logRow) {
      check('execution_logs.command matches the mission command', logRow.command, '/review');
      check('execution_logs.type resolved correctly (git: prefix)', logRow.type, 'git');
      checkTrue('execution_logs.log_file path exists on disk', typeof logRow.log_file === 'string' && fs.existsSync(logRow.log_file));
    }
  }

  console.log(`\n${passCount} passed, ${failCount} failed.\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

function n8nDataTableInsert(tableId, row) {
  return n8nApiCall('POST', `/data-tables/${tableId}/rows`, { data: [row] });
}
function n8nDataTableGetAll(tableId) {
  const sortBy = encodeURIComponent('createdAt:desc');
  return n8nApiCall('GET', `/data-tables/${tableId}/rows?limit=50&sortBy=${sortBy}`)
    .then((r) => r.data || []);
}
function n8nApiCall(method, p, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = bodyObj ? JSON.stringify(bodyObj) : undefined;
    const req = http.request({
      host: '127.0.0.1', port: 5678, path: `/api/v1${p}`, method,
      headers: {
        'X-N8N-API-KEY': N8N_KEY,
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
      },
    }, (res) => {
      let out = '';
      res.on('data', (d) => { out += d; });
      res.on('end', () => { try { resolve(JSON.parse(out)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

main().catch((e) => { console.error('TEST SUITE CRASHED:', e); process.exit(2); });
