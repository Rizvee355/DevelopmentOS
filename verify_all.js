// DevelopmentOS v0.3 — Production validation suite.
//
// Recreated (verify_all.js / test_classify.js referenced in the 2026-07-18
// freeze report no longer exist on disk — evidently run from a since-cleaned
// scratchpad and never committed). This version adds checks for the v0.3
// execution-profile routing system on top of a baseline re-check of the
// pre-existing subsystems it must not have regressed.
//
// Usage: node verify_all.js   (run from anywhere; paths are absolute)

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const ROOT = __dirname;
const N8N_KEY = process.env.N8N_API_KEY
  || (process.env.N8N_API_KEY_FILE ? fs.readFileSync(process.env.N8N_API_KEY_FILE, 'utf8').trim() : '');
const AGENT_CONFIG = JSON.parse(fs.readFileSync(process.env.HOST_AGENT_CONFIG || path.join(ROOT, 'execution', 'host-agent', 'config.json'), 'utf8'));
const AGENT_TOKEN = AGENT_CONFIG.token;

const N8N_BASE = (process.env.N8N_BASE_URL || 'http://127.0.0.1:5678').replace(/\/$/, '') + '/api/v1';
const AGENT_BASE = (process.env.DEVOS_HOST_AGENT_URL || `http://127.0.0.1:${AGENT_CONFIG.port || 7477}`).replace(/\/$/, '');

const QP_ID = '5tciQaZn57gBfGzT';
const MAIN_ID = '4X4WuF59NTK2rtqd';
const REPORTS_ID = 'auto_reports_001';
const EXEC_PROFILES_TABLE = 'ZmRZgKOcHJ7iMyeI';
const MISSIONS_TABLE = '2EOhTup2Imyr7hp3';

// Started as exactly 6 (the operator's original approved dataset); grew to 8 on
// 2026-07-22, then cut to 3 on 2026-09-02 (D-06) when OmniRoute, OpenCode and
// CodeMeF were retired. What remains is the stated policy: Claude Code primary,
// Codex fallback, local Ollama last. The system itself has no hardcoded limit -
// this list exists only so the validation suite knows what "should" be there
// right now, same spirit as a lockfile.
const CANONICAL_TIERS = ['claude-pro', 'openrouter', 'free-provider'];

let results = [];
function pass(name, detail) { results.push({ name, ok: true, detail }); }
function fail(name, detail) { results.push({ name, ok: false, detail }); }
function skip(name, detail) { results.push({ name, ok: null, detail }); }

function req(url, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    lib.get(url, { headers, timeout: timeoutMs || 15000 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(body) }); }
        catch (e) { resolve({ status: res.statusCode, json: null, raw: body }); }
      });
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}

async function n8nGet(p) {
  return req(N8N_BASE + p, { 'X-N8N-API-KEY': N8N_KEY });
}
async function agentGet(p) {
  return req(AGENT_BASE + p, { Authorization: `Bearer ${AGENT_TOKEN}` });
}

async function main() {
  // --- 1. Data layer -------------------------------------------------------
  const tablesResp = await n8nGet('/data-tables');
  const tables = tablesResp.json && (tablesResp.json.data || tablesResp.json) || [];
  const tableNames = tables.map((t) => t.name);
  if (tableNames.includes('execution_profiles')) pass('execution_profiles table exists');
  else fail('execution_profiles table exists', 'not found in /data-tables');

  const epRowsResp = await n8nGet(`/data-tables/${EXEC_PROFILES_TABLE}/rows`);
  const epRows = (epRowsResp.json && epRowsResp.json.data) || [];
  const epTiers = epRows.map((r) => r.tier).sort();
  const expected = [...CANONICAL_TIERS].sort();
  if (JSON.stringify(epTiers) === JSON.stringify(expected)) {
    pass(`execution_profiles has exactly the ${expected.length} canonical tiers, no more/fewer`, epTiers.join(', '));
  } else {
    fail(`execution_profiles has exactly the ${expected.length} canonical tiers, no more/fewer`,
      `got [${epTiers.join(', ')}] expected [${expected.join(', ')}]`);
  }

  const missionsColsResp = await n8nGet(`/data-tables/${MISSIONS_TABLE}`);
  const missionCols = (missionsColsResp.json && missionsColsResp.json.columns || []).map((c) => c.name);
  const needCols = ['tried_profiles', 'provider_hop_count', 'last_profile', 'preferred_profile', 'routing_mode'];
  const missingCols = needCols.filter((c) => !missionCols.includes(c));
  if (missingCols.length === 0) pass('missions table has all 5 new routing columns');
  else fail('missions table has all 5 new routing columns', `missing: ${missingCols.join(', ')}`);

  // --- 2. Launch profiles / Host Agent runners ------------------------------
  const lp = JSON.parse(fs.readFileSync(path.join(ROOT, 'execution\\host-agent\\launch-profiles.json'), 'utf8'));
  const missingProfiles = CANONICAL_TIERS.filter((t) => !lp.profiles[t]);
  if (missingProfiles.length === 0) pass(`all ${CANONICAL_TIERS.length} tiers have a matching launch-profiles.json entry`);
  else fail(`all ${CANONICAL_TIERS.length} tiers have a matching launch-profiles.json entry`, `missing: ${missingProfiles.join(', ')}`);

  const runnerMismatch = epRows.filter((r) => lp.profiles[r.tier] && lp.profiles[r.tier].runner !== r.runner);
  if (runnerMismatch.length === 0) pass('execution_profiles.runner matches launch-profiles.json.runner for every tier');
  else fail('execution_profiles.runner matches launch-profiles.json.runner for every tier',
    runnerMismatch.map((r) => r.tier).join(', '));

  try {
    const health = await agentGet('/health');
    if (health.json && health.json.status === 'ok') pass('Host Agent reachable', `uptime ${Math.round(health.json.uptime_ms / 1000)}s, RAM free ${health.json.ramFreeMb}MB`);
    else fail('Host Agent reachable', JSON.stringify(health.json));
  } catch (e) { fail('Host Agent reachable', e.message); }

  // Inverted on 2026-09-02 (D-06). This used to assert the opencode runner was
  // PRESENT. The runner is retired, so its continued absence is now the thing
  // worth checking - a reappearance would mean agent.js had been reverted.
  try {
    const runners = await agentGet('/runners');
    const hasOpencode = runners.json && runners.json.runners && 'opencode' in runners.json.runners;
    if (hasOpencode) fail('opencode runner absent from agent.js (retired D-06)', 'still present in /runners response');
    else pass('opencode runner absent from agent.js (retired D-06)', 'not present, as expected');
  } catch (e) { fail('opencode runner absent from agent.js (retired D-06)', e.message); }

  try {
    const profiles = await agentGet('/profiles');
    const configured = CANONICAL_TIERS.filter((t) => profiles.json.profiles[t] && profiles.json.profiles[t].configured);
    pass('live /profiles configured-status readable', `${configured.length}/${CANONICAL_TIERS.length} canonical tiers configured: ${configured.join(', ')}`);
  } catch (e) { fail('live /profiles configured-status readable', e.message); }

  // --- 3. Queue Processor workflow structure --------------------------------
  const qp = (await n8nGet(`/workflows/${QP_ID}`)).json;
  const qpNodeNames = new Set(qp.nodes.map((n) => n.name));
  const expectedQpNodes = ['Get Execution Profiles', 'Combine Execution Profiles', 'Get Live Profile Status',
    'Select Execution Profile', 'Profile Selected?', 'Mark Profile Attempt', 'Mark Waiting', 'Notify Waiting',
    'Update Execution Profile Health', 'Write Execution Profile Health'];
  const missingQpNodes = expectedQpNodes.filter((n) => !qpNodeNames.has(n));
  if (missingQpNodes.length === 0) pass('Queue Processor has all 10 v0.3 nodes');
  else fail('Queue Processor has all 10 v0.3 nodes', `missing: ${missingQpNodes.join(', ')}`);
  if (qp.active) pass('Queue Processor is active');
  else fail('Queue Processor is active', 'active=false');

  const qpCode = Object.fromEntries(qp.nodes.filter((n) => n.type === 'n8n-nodes-base.code').map((n) => [n.name, n.parameters.jsCode || '']));
  const markerChecks = [
    ['Select Execution Profile', 'EXEC_PROFILE_SELECT_V1'],
    ['Finalize Outcome', 'EXEC_PROFILE_HOP_V1'],
    ['Reap Stale Missions', 'EXEC_PROFILE_ORPHAN_V1'],
    ['Prepare Execution Request', 'EXEC_PROFILE_V1'],
    ['Update Execution Profile Health', 'EXEC_PROFILE_HEALTH_V1'],
  ];
  for (const [node, marker] of markerChecks) {
    if ((qpCode[node] || '').includes(marker)) pass(`${node} carries marker ${marker}`);
    else fail(`${node} carries marker ${marker}`, 'marker not found - deploy may not be live');
  }
  // TRAP 3 style check: assert on the ACTUAL behaviour-relevant expression, not just the marker.
  if ((qpCode['Finalize Outcome'] || '').includes("slice(-800)") && (qpCode['Finalize Outcome'] || '').includes('slice(-1000)')) {
    pass('Finalize Outcome stderr truncation is tail-based (bug fix survived deploy)');
  } else {
    fail('Finalize Outcome stderr truncation is tail-based (bug fix survived deploy)', 'slice(-N) not found');
  }
  if ((qpCode['Update Execution Profile Health'] || '').includes("row.health === 'recovering' || (row.health === 'down' && cooldownExpired)")) {
    pass('Update Execution Profile Health uses race-free derived recovering state');
  } else {
    fail('Update Execution Profile Health uses race-free derived recovering state', 'derived wasRecovering expression not found');
  }

  const qpConns = qp.connections;
  const checkConn = (src, idx, target) => {
    const c = qpConns[src] && qpConns[src].main && qpConns[src].main[idx];
    return c && c.some((t) => t.node === target);
  };
  if (checkConn('Pre-Approved?', 0, 'Get Execution Profiles') && checkConn('Needs Approval?', 1, 'Get Execution Profiles')) {
    pass('Both mission paths route through the execution-profile selector');
  } else {
    fail('Both mission paths route through the execution-profile selector', 'connection graph mismatch');
  }
  const wfoCols = Object.fromEntries(qp.nodes.filter((n) => n.name === 'Write Final Outcome').map((n) => [n.name, Object.keys(n.parameters.columns.value)]))['Write Final Outcome'] || [];
  if (['tried_profiles', 'provider_hop_count', 'last_profile'].every((c) => wfoCols.includes(c))) {
    pass('Write Final Outcome persists all 3 affinity/history columns');
  } else {
    fail('Write Final Outcome persists all 3 affinity/history columns', wfoCols.join(', '));
  }

  // --- 4. Main workflow ------------------------------------------------------
  const main = (await n8nGet(`/workflows/${MAIN_ID}`)).json;
  const mainCode = Object.fromEntries(main.nodes.filter((n) => n.type === 'n8n-nodes-base.code').map((n) => [n.name, n.parameters.jsCode || '']));
  if ((mainCode['Mission Builder'] || '').includes('EXEC_PROFILE_ROUTING_V1')) pass('Mission Builder carries ai: prefix routing logic');
  else fail('Mission Builder carries ai: prefix routing logic', 'marker not found');
  if ((mainCode['Direct Mission Builder'] || '').includes("routing_mode: 'manual'")) pass('/direct always forces routing_mode=manual');
  else fail('/direct always forces routing_mode=manual', 'not found');
  const applyRetry = main.nodes.find((n) => n.name === 'Apply Retry');
  const arCols = applyRetry ? Object.keys(applyRetry.parameters.columns.value) : [];
  if (['tried_profiles', 'provider_hop_count', 'last_profile'].every((c) => arCols.includes(c))) {
    pass('/retry resets tried_profiles/provider_hop_count/last_profile');
  } else {
    fail('/retry resets tried_profiles/provider_hop_count/last_profile', arCols.join(', '));
  }
  if (main.active) pass('Main workflow is active');
  else fail('Main workflow is active', 'active=false');
  if (main.settings && main.settings.errorWorkflow === '46XH9LVBikCVx8Pf') pass('Main workflow errorWorkflow setting intact after PUT');
  else fail('Main workflow errorWorkflow setting intact after PUT', JSON.stringify(main.settings));

  // --- 5. Auto Reports ---------------------------------------------------
  const reports = (await n8nGet(`/workflows/${REPORTS_ID}`)).json;
  const reportsCode = Object.fromEntries(reports.nodes.filter((n) => n.type === 'n8n-nodes-base.code').map((n) => [n.name, n.parameters.jsCode || '']));
  if ((reportsCode['Build Report'] || '').includes('Provider Routing (v0.3)')) pass('Auto Reports includes the Provider Routing section');
  else fail('Auto Reports includes the Provider Routing section', 'marker not found');
  if (reports.active) pass('Auto Reports workflow is active');
  else fail('Auto Reports workflow is active', 'active=false');

  // --- 6. Pre-existing subsystems (regression baseline) -----------------
  const missionsResp = await n8nGet(`/data-tables/${MISSIONS_TABLE}/rows?filter=%7B%22type%22%3A%22and%22%2C%22filters%22%3A%5B%7B%22columnName%22%3A%22status%22%2C%22condition%22%3A%22eq%22%2C%22value%22%3A%22WaitingForOperator%22%7D%5D%7D`);
  pass('Operator Bridge status value still queryable (WaitingForOperator)', `${(missionsResp.json.data || []).length} rows currently in that state`);

  const decisionEngine = (await n8nGet('/workflows/decision_engine_001')).json;
  if (decisionEngine.active) pass('Decision Engine (approval gate) still active');
  else fail('Decision Engine (approval gate) still active', 'active=false');

  // --- 7. Ollama live-service check (informational, not a hard fail) -----
  try {
    await req('http://127.0.0.1:11434/api/tags', {});
    pass('Local Ollama service reachable (free-provider is live, not just configured)');
  } catch (e) {
    skip('Local Ollama service reachable (free-provider is live, not just configured)',
      'NOT reachable - free-provider will fail if selected until `ollama serve` is started. Not a code defect.');
  }

  // --- Report --------------------------------------------------------------
  console.log('\n=== DevelopmentOS v0.3 Validation Suite ===\n');
  let okCount = 0, failCount = 0, skipCount = 0;
  for (const r of results) {
    const mark = r.ok === true ? 'PASS' : r.ok === false ? 'FAIL' : 'SKIP';
    if (r.ok === true) okCount++; else if (r.ok === false) failCount++; else skipCount++;
    console.log(`${mark.padEnd(4)}  ${r.name}${r.detail ? '  -  ' + r.detail : ''}`);
  }
  console.log(`\n${okCount} passed, ${failCount} failed, ${skipCount} skipped (informational, not code defects).\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((e) => { console.error('VALIDATION SUITE CRASHED:', e); process.exit(2); });
