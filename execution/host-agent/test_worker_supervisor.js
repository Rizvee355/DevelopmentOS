// Live test of the worker lifecycle (2026-09-27). Runs an ISOLATED second Host Agent (own port + state dir)
// that this script spawns and owns; the production agent is never touched. Every process the test stops is
// one it created (verified by PID + creation time through the supervisor).
// usage: node test_worker_supervisor.js
'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const sup = require('./worker-supervisor');

const PORT = 7488;
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'devos-sup-test-'));
const TOKEN = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')).token; // never printed
let agent = null;
let pass = 0, fail = 0;
const check = (l, c, d) => { if (c) { pass++; console.log('PASS', l); } else { fail++; console.log('FAIL', l, JSON.stringify(d)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startAgent() {
  agent = spawn(process.execPath, ['agent.js'], { cwd: __dirname, env: { ...process.env, HOST_AGENT_PORT: String(PORT), HOST_AGENT_STATE_DIR: STATE, HOST_AGENT_MIN_FREE_MB: process.env.TEST_MIN_FREE_MB || '0' }, stdio: 'ignore', windowsHide: true });
  return waitHealth();
}
async function waitHealth() {
  for (let i = 0; i < 60; i++) { try { const r = await call('GET', '/health'); if (r.status === 200) return true; } catch (e) {} await sleep(500); }
  return false;
}
function call(method, p, body, timeout = 180000) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, timeout, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch (e) {} resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout')));
    if (data) req.write(data); req.end();
  });
}
const exec = (mission_id, script, extra = {}) => call('POST', '/execute', { mission_id, type: 'powershell', script, ...extra });
async function alive(pid, created) { const s = await sup.snapshot(); return s.some((p) => p.pid === pid && (!created || Math.abs(Date.parse(p.created) - Date.parse(created)) < 5)); }
async function findChild(parentPid, name) { const s = await sup.snapshot(); return s.find((p) => p.ppid === parentPid && (!name || p.name.toLowerCase() === name)); }

(async () => {
  check('isolated test agent starts', await startAgent());

  // 1. heavy gate + duplicate guard + light work allowed alongside a heavy worker
  const m1 = exec('T-HEAVY-1', 'Start-Sleep 120', { heavy: true });
  await sleep(2500);
  let act = (await call('GET', '/missions/active')).body;
  const e1 = act.missions.find((m) => m.mission_id === 'T-HEAVY-1');
  check('heavy mission listed with pid + heavy flag', e1 && e1.pid > 0 && e1.heavy === true, act);
  const r2 = await exec('T-HEAVY-2', 'Start-Sleep 5', { heavy: true });
  check('second heavy mission refused 409 LOCAL_HEAVY_BUSY (holder named)', r2.status === 409 && r2.body.error === 'LOCAL_HEAVY_BUSY' && r2.body.holder === 'T-HEAVY-1', r2);
  const r3 = await exec('T-HEAVY-1', 'Start-Sleep 5', { heavy: true });
  check('duplicate mission id refused 409 MISSION_ALREADY_ACTIVE', r3.status === 409 && r3.body.error === 'MISSION_ALREADY_ACTIVE', r3);
  const r4 = await exec('T-LIGHT-1', "Write-Output 'light ok'");
  check('light mission runs while heavy is active', r4.status === 200 && r4.body.exitCode === 0 && /light ok/.test(r4.body.stdout), r4.body);

  // 2. graceful cancel of the owned tree
  const c1 = await call('POST', '/cancel', { mission_id: 'T-HEAVY-1' });
  check('cancel accepted (stopping)', c1.status === 200 && c1.body.stopping === true, c1);
  const res1 = await m1;
  check('cancelled /execute returns cancelled:true', res1.status === 200 && res1.body.cancelled === true, res1.body && { cancelled: res1.body.cancelled, exit: res1.body.exitCode });
  check('cancelled process is gone', !(await alive(e1.pid)));
  const persisted = (await call('GET', '/missions/result?mission_id=T-HEAVY-1')).body;
  check('result persisted and queryable', persisted.result && persisted.result.cancelled === true && persisted.active === false, persisted);
  const r5 = await exec('T-HEAVY-3', "Write-Output 'heavy slot free'", { heavy: true });
  check('heavy slot released after cancel', r5.status === 200 && r5.body.exitCode === 0, r5.body);
  // RAM guard (slot is free now): a heavy request demanding more free RAM than exists is refused, retryable
  const rm = await exec('T-RAM-1', 'Write-Output x', { heavy: true, min_free_mb: 999999 });
  check('heavy request above free RAM refused 409 LOCAL_HEAVY_LOW_MEMORY', rm.status === 409 && rm.body.error === 'LOCAL_HEAVY_LOW_MEMORY' && rm.body.retryable === true, rm);

  // 3. timeout -> graceful stop of the tree
  const t0 = Date.now();
  const r6 = await exec('T-TIMEOUT-1', 'Start-Sleep 60', { heavy: true, timeoutMs: 4000 });
  check('timeout stops the mission (timedOut:true, well under 60s)', r6.body.timedOut === true && Date.now() - t0 < 30000, { timedOut: r6.body.timedOut, ms: Date.now() - t0 });

  // 4. leftover grandchild after a NORMAL exit is reaped (captured by the 20 s descendant refresh)
  const leftScript = "$p = Start-Process powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 300' -WindowStyle Hidden -PassThru; Write-Output ('GRANDCHILD=' + $p.Id); Start-Sleep 25";
  const r7 = await exec('T-LEFTOVER-1', leftScript, { heavy: true });
  const gc = +(/GRANDCHILD=(\d+)/.exec(r7.body.stdout) || [])[1];
  await sleep(12000);
  check('grandchild left behind after normal exit was reaped', gc > 0 && !(await alive(gc)), { gc, exit: r7.body.exitCode });

  // 5. agent crash -> orphans reconciled on restart (child + grandchild stopped, outcome_unknown recorded)
  const orphanScript = "$p = Start-Process powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 400' -WindowStyle Hidden -PassThru; Write-Output ('GRANDCHILD=' + $p.Id); Start-Sleep 400";
  exec('T-ORPHAN-1', orphanScript, { heavy: true }).catch(() => {});
  await sleep(25000); // let the registry record the child creation time and one descendant refresh
  act = (await call('GET', '/missions/active')).body;
  const eo = act.missions.find((m) => m.mission_id === 'T-ORPHAN-1');
  const reg = JSON.parse(fs.readFileSync(path.join(STATE, 'active-missions.json'), 'utf8')).find((r) => r.mission_id === 'T-ORPHAN-1');
  const gcO = reg && reg.descendants.find((d) => d.name.toLowerCase() === 'powershell.exe');
  check('orphan candidate registered with creation time + descendant', eo && reg && reg.created && gcO, { eo, reg });
  const agentPid = agent.pid;
  spawnSync('taskkill', ['/pid', String(agentPid), '/F'], { windowsHide: true }); // simulate agent crash: kill ONLY the test agent process (not its tree)
  await sleep(1500);
  // The root may exit by itself once its stdout pipe to the dead agent breaks; the detached grandchild cannot.
  const rootAlive = await alive(eo.pid, reg.created); const gcAlive = gcO ? await alive(gcO.pid, gcO.created) : false;
  check('after agent crash the orphaned tree is still running (root or grandchild)', rootAlive || gcAlive, { rootAlive, gcAlive });
  console.log('   orphan state after crash: root alive=' + rootAlive + ' grandchild alive=' + gcAlive);
  check('restarted agent comes up', await startAgent());
  await sleep(3000);
  check('orphan worker stopped by startup reconciliation', !(await alive(eo.pid, reg.created)));
  check('orphan grandchild stopped too', !gcO || !(await alive(gcO.pid, gcO.created)));
  const orphanRes = (await call('GET', '/missions/result?mission_id=T-ORPHAN-1')).body;
  check('orphan recorded as outcome_unknown', orphanRes.result && orphanRes.result.orphaned === true && orphanRes.result.outcome_unknown === true, orphanRes);
  check('registry empty after reconciliation', JSON.parse(fs.readFileSync(path.join(STATE, 'active-missions.json'), 'utf8')).length === 0);

  // cleanup: stop ONLY the test agent this script started
  spawnSync('taskkill', ['/pid', String(agent.pid), '/F'], { windowsHide: true });
  console.log(`\n${pass}/${pass + fail} checks passed (state dir ${STATE})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('TEST ERROR', e); if (agent) spawnSync('taskkill', ['/pid', String(agent.pid), '/F']); process.exit(2); });
