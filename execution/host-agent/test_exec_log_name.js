// Host Agent exec-log file naming — regression tests for the 2026-09-26 crash:
// a mission id containing ':' made fs.createWriteStream fail asynchronously
// with no 'error' listener, and the whole agent process exited.
//
// Usage:
//   node test_exec_log_name.js          unit checks (no network, temp dir only)
//   node test_exec_log_name.js --live   also POST /execute to the RUNNING agent
//                                       with hostile mission ids and prove it
//                                       survives (token read from config.json,
//                                       never printed)

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execLogName, openExecLog } = require('./agent.js');

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log('PASS', label); }
  else { fail++; console.log('FAIL', label, detail === undefined ? '' : JSON.stringify(detail)); }
}
const WINDOWS_BAD = /[<>:"/\\|?*\u0000-\u001f]/;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const safe = (n) => !WINDOWS_BAD.test(n) && !/[. ]$/.test(n) && !RESERVED.test(n.split('.')[0]) && n.length > 0 && n.length <= 120;

async function unit() {
  // Every Windows-reserved character, alone and embedded.
  for (const ch of ['<', '>', ':', '"', '/', '\\', '|', '?', '*']) {
    const n = execLogName(`CA${ch}JOB${ch}1`);
    check(`reserved char ${JSON.stringify(ch)} replaced`, safe(n) && n === 'CA_JOB_1', n);
  }
  check('control characters replaced', safe(execLogName('a\u0000b\u001fc\u007fd')), execLogName('a\u0000b\u001fc\u007fd'));
  check('the live crash id is safe', execLogName('CA:CAJ-OPS-MUHHGODD:2') === 'CA_CAJ-OPS-MUHHGODD_2');
  const trav = execLogName('..\\..\\..\\Windows\\evil');
  check('path traversal cannot leave the log dir', safe(trav) && !trav.includes('\\') && !trav.includes('/'), trav);
  for (const dev of ['CON', 'nul', 'Com1', 'LPT9', 'aux.txt']) {
    check(`device name ${dev} guarded`, safe(execLogName(dev)), execLogName(dev));
  }
  check('trailing dots/spaces stripped', safe(execLogName('mission. . ')), execLogName('mission. . '));
  check('empty / null / dots -> unknown', ['', null, undefined, '...', ' '].every((v) => execLogName(v) === 'unknown'));
  check('length bounded to 120', execLogName('x'.repeat(500)).length === 120);
  check('ordinary DevOS ids unchanged', execLogName('M-D06SESS3') === 'M-D06SESS3' && execLogName('CA-CAJ-OPS-X-A1') === 'CA-CAJ-OPS-X-A1');
  check('unicode letters preserved', execLogName('মিশন-1') === 'মিশন-1');

  // Real file creation in a temp dir, including the exact id that crashed live.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hostagent-execlog-'));
  for (const id of ['CA:CAJ-OPS-MUHHGODD:2', 'a<b>c"d|e?f*g', '..\\..\\escape', 'CON']) {
    const { file, stream } = openExecLog(id, 'exec:1', dir);
    await new Promise((res) => { stream.end('[TEST] ok\n', res); });
    check(`file written inside dir for ${JSON.stringify(id)}`, path.dirname(file) === dir && fs.existsSync(file), file);
  }
  fs.rmSync(dir, { recursive: true, force: true });

  // The crash path itself: an open that fails asynchronously must NOT kill the process.
  const missing = path.join(os.tmpdir(), 'hostagent-no-such-dir-' + Date.now(), 'nested');
  let uncaught = null;
  const onUncaught = (e) => { uncaught = e; };
  process.on('uncaughtException', onUncaught);
  const { stream } = openExecLog('TEST-async-open-failure', 'x', missing);
  stream.write('[TEST] should fail to open\n');
  await new Promise((r) => setTimeout(r, 300));
  process.removeListener('uncaughtException', onUncaught);
  check('async open failure is handled, not an uncaught exception', uncaught === null, uncaught && uncaught.message);
}

function post(port, token, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: '/execute', method: 'POST', timeout: 60000,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
    (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', (e) => resolve({ status: 0, error: e.code || e.message }));
    req.end(data);
  });
}
function health(port, token) {
  return new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: '/health', timeout: 10000, headers: { Authorization: `Bearer ${token}` } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve(null); } });
    }).on('error', () => resolve(null));
  });
}

async function live() {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  const before = await health(cfg.port, cfg.token);
  check('live agent healthy before', before && before.status === 'ok');
  for (const id of ['TEST:colon:1', 'TEST<>"|?*2', 'TEST..\\..\\3']) {
    const r = await post(cfg.port, cfg.token, { mission_id: id, type: 'powershell', script: "Write-Output 'exec-log-name-test'", timeoutMs: 30000 });
    let parsed = {}; try { parsed = JSON.parse(r.body || '{}'); } catch (e) { /* keep {} */ }
    check(`live /execute with mission id ${JSON.stringify(id)} returns 200 and runs`, r.status === 200 && parsed.exitCode === 0 && /exec-log-name-test/.test(parsed.stdout || ''), { status: r.status, error: r.error, exit: parsed.exitCode });
    check(`live exec log stays inside logs\\ for ${JSON.stringify(id)}`, parsed.logFile && path.dirname(parsed.logFile) === path.join(__dirname, 'logs') && fs.existsSync(parsed.logFile), parsed.logFile);
    const after = await health(cfg.port, cfg.token);
    check(`live agent still healthy after ${JSON.stringify(id)} (same process)`, after && after.status === 'ok' && after.uptime_ms >= before.uptime_ms, after && after.uptime_ms);
  }
  const lines = fs.readFileSync(path.join(__dirname, 'agent.log'), 'utf8').split(/\r?\n/).slice(-20);
  check('agent.log keeps the LOGICAL mission id', lines.some((l) => l.includes('REQUEST mission=TEST:colon:1')));
}

(async () => {
  await unit();
  if (process.argv.includes('--live')) await live();
  console.log(`\n${pass}/${pass + fail} checks passed`);
  process.exit(fail ? 1 : 0);
})();
