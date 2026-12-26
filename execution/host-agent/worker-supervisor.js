// Worker supervisor (2026-09-27): process ownership, persistence and safe termination for Host Agent missions.
//
// Why: the ACTIVE registry lived only in memory, so a Host Agent crash/restart orphaned every running worker
// (Codex/Claude/agy/Chrome...) with nothing left to find or stop it; stops were an immediate `taskkill /T /F`;
// grandchildren that outlived a normal exit leaked; a duplicate mission id could detach a live process.
//
// Ownership rule (never kill by process NAME): a process is ours only if its PID AND its exact creation time
// match what we recorded when WE spawned it (defeats PID reuse), or if it was a recorded descendant of such a
// process with a creation time at/after the root's. Anything ambiguous is left alone and reported.
//
// Persistence: state/active-missions.json (atomic tmp+rename) holds {mission_id, pid, created, agentPid, ...}.
// On agent start, entries written by a previous agent incarnation are reconciled: live owned trees are stopped
// gracefully (outcome unknown -> caller must reconcile), dead ones are recorded; results go to state/results/.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let STATE_DIR = null, RESULTS_DIR = null, REG_FILE = null, ORPHAN_LOG = null, log = () => {};
const REG = new Map(); // mission_id -> persisted record (no child object)

function init(opts) {
  STATE_DIR = opts.stateDir; log = opts.log || log;
  RESULTS_DIR = path.join(STATE_DIR, 'results');
  REG_FILE = path.join(STATE_DIR, 'active-missions.json');
  ORPHAN_LOG = path.join(STATE_DIR, 'orphans.jsonl');
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
}

function atomicWrite(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
function persist() {
  try { atomicWrite(REG_FILE, JSON.stringify([...REG.values()], null, 1)); }
  catch (e) { log(`SUPERVISOR persist failed: ${e.message}`); }
}
function readPersisted() {
  try { const a = JSON.parse(fs.readFileSync(REG_FILE, 'utf8')); return Array.isArray(a) ? a : []; }
  catch (e) { return []; }
}

// One CIM snapshot of every process: [{pid, ppid, name, created}] (created = ISO UTC, ms precision).
function snapshot() {
  return new Promise((resolve) => {
    const ps = "Get-CimInstance Win32_Process | ForEach-Object { '{0}|{1}|{2}|{3}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,$(if($_.CreationDate){$_.CreationDate.ToUniversalTime().ToString('o')}else{''}) }";
    let out = '';
    let child;
    try { child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch (e) { return resolve(null); }
    const t = setTimeout(() => { try { child.kill(); } catch (e) {} resolve(null); }, 20000);
    child.on('error', () => { clearTimeout(t); resolve(null); });
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => {
      clearTimeout(t);
      resolve(out.split(/\r?\n/).filter(Boolean).map((l) => { const [pid, ppid, name, created] = l.split('|'); return { pid: +pid, ppid: +ppid, name, created }; }));
    });
  });
}
const sameTime = (a, b) => !!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) < 5;

// Descendants of rootPid in a snapshot, restricted to processes created at/after the root (owned tree).
function descendants(snap, rootPid, rootCreated) {
  const out = []; const kids = new Map();
  for (const p of snap) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p); }
  const walk = (pid) => { for (const k of kids.get(pid) || []) { if (!rootCreated || Date.parse(k.created) >= Date.parse(rootCreated) - 5) { out.push(k); walk(k.pid); } } };
  walk(rootPid);
  return out;
}

function taskkill(args) {
  return new Promise((resolve) => {
    let c;
    try { c = spawn('taskkill', args, { windowsHide: true, shell: false, stdio: 'ignore' }); }
    catch (e) { return resolve(-1); }
    c.on('error', () => resolve(-1));   // never let a failed taskkill crash the agent
    c.on('close', (code) => resolve(code));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stop an owned process tree: snapshot the tree, graceful taskkill /T (no /F), wait graceMs, then force only
// the processes of the snapshot that are still alive with the SAME creation time. Returns a report.
async function stopTree(rootPid, rootCreated, graceMs = 8000, reason = 'stop') {
  if (process.platform !== 'win32') {
    const forced = [];
    try { process.kill(rootPid, 'SIGTERM'); } catch (e) { return { stopped: false, reason: e.code || e.message, rootPid }; }
    const deadline = Date.now() + Math.min(graceMs, 3000);
    while (Date.now() < deadline) {
      await sleep(150);
      try { process.kill(rootPid, 0); } catch (e) { break; }
    }
    try { process.kill(rootPid, 0); process.kill(rootPid, 'SIGKILL'); forced.push(rootPid); } catch (e) { /* exited cleanly */ }
    log(`SUPERVISOR stopTree(posix) ${reason} root=${rootPid} forced=${forced.join(',') || 'none'}`);
    return { stopped: true, graceful: forced.length === 0, tree: [rootPid], forced };
  }
  const snap = await snapshot();
  const root = snap && snap.find((p) => p.pid === rootPid);
  if (snap && (!root || (rootCreated && !sameTime(root.created, rootCreated)))) {
    return { stopped: false, reason: 'root not alive or not owned (pid reused)', rootPid };
  }
  const tree = snap ? [root, ...descendants(snap, rootPid, root.created)] : [{ pid: rootPid, created: rootCreated }];
  await taskkill(['/pid', String(rootPid), '/T']);          // graceful: WM_CLOSE / console ctrl
  const deadline = Date.now() + graceMs;
  let alive = tree;
  while (Date.now() < deadline) {
    await sleep(1000);
    const s2 = await snapshot();
    if (!s2) break;
    alive = tree.filter((t) => s2.some((p) => p.pid === t.pid && (!t.created || sameTime(p.created, t.created))));
    if (!alive.length) break;
  }
  const forced = [];
  if (alive.length) {
    const s3 = await snapshot();
    for (const t of alive) {
      const p = s3 && s3.find((q) => q.pid === t.pid);
      if (p && (!t.created || sameTime(p.created, t.created))) { await taskkill(['/pid', String(t.pid), '/F']); forced.push(t.pid); }
    }
  }
  log(`SUPERVISOR stopTree ${reason} root=${rootPid} tree=${tree.map((t) => t.pid).join(',')} forced=${forced.join(',') || 'none'}`);
  return { stopped: true, graceful: forced.length === 0, tree: tree.map((t) => t.pid), forced };
}

// Record a freshly spawned mission. Creation time is captured asynchronously right after spawn.
async function register(missionId, info) {
  const rec = { mission_id: missionId, pid: info.pid, created: null, agentPid: process.pid, execId: info.execId, type: info.type,
    profile: info.profile || '', heavy: !!info.heavy, cwd: info.cwd, logFile: info.logFile, startedAt: new Date(info.startedAt).toISOString(),
    timeoutMs: info.timeoutMs, descendants: [] };
  REG.set(missionId, rec); persist();
  const snap = await snapshot();
  const p = snap && snap.find((q) => q.pid === info.pid);
  if (p && REG.get(missionId) === rec) { rec.created = p.created; persist(); }
  return rec;
}
function unregister(missionId) { if (REG.delete(missionId)) persist(); }
function get(missionId) { return REG.get(missionId); }

// Periodic descendant capture so that grandchildren left behind after a normal exit can still be identified.
async function refreshDescendants(missionId) {
  const rec = REG.get(missionId); if (!rec || !rec.created) return;
  const snap = await snapshot(); if (!snap) return;
  const d = descendants(snap, rec.pid, rec.created).map((p) => ({ pid: p.pid, created: p.created, name: p.name }));
  const known = new Map(rec.descendants.map((x) => [x.pid + '|' + x.created, x]));
  for (const x of d) known.set(x.pid + '|' + x.created, x);
  rec.descendants = [...known.values()].slice(-200); persist();
}

// After the root exited normally: stop recorded descendants that are still alive (same creation time).
async function reapLeftovers(missionId) {
  const rec = REG.get(missionId); if (!rec || !rec.descendants.length) return [];
  const snap = await snapshot(); if (!snap) return [];
  const left = rec.descendants.filter((x) => snap.some((p) => p.pid === x.pid && sameTime(p.created, x.created)));
  for (const x of left) await taskkill(['/pid', String(x.pid), '/T', '/F']);
  if (left.length) log(`SUPERVISOR reaped leftovers mission=${missionId} pids=${left.map((x) => x.pid + ':' + x.name).join(',')}`);
  return left.map((x) => x.pid);
}

function resultFile(missionId) {
  const safe = String(missionId).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || 'unknown';
  return path.join(RESULTS_DIR, safe + '.json');
}
function saveResult(missionId, result) {
  if (!missionId) return;
  try { atomicWrite(resultFile(missionId), JSON.stringify({ mission_id: missionId, saved_at: new Date().toISOString(), ...result })); }
  catch (e) { log(`SUPERVISOR saveResult failed mission=${missionId}: ${e.message}`); }
}
function getResult(missionId) {
  try { return JSON.parse(fs.readFileSync(resultFile(missionId), 'utf8')); } catch (e) { return null; }
}

// Startup reconciliation of entries left by a previous agent incarnation.
async function reconcileOrphans() {
  const prev = readPersisted().filter((r) => r && r.agentPid !== process.pid);
  const report = [];
  for (const r of prev) {
    let outcome;
    if (!r.created) outcome = { action: 'skipped', reason: 'no creation time recorded; ownership unprovable' };
    else {
      const s = await stopTree(r.pid, r.created, 8000, 'orphan-reconcile');
      outcome = s.stopped ? { action: 'stopped', ...s } : { action: 'gone', reason: s.reason };
      if (r.descendants && r.descendants.length) {
        const snap = await snapshot();
        const left = (r.descendants || []).filter((x) => snap && snap.some((p) => p.pid === x.pid && sameTime(p.created, x.created)));
        for (const x of left) await taskkill(['/pid', String(x.pid), '/T', '/F']);
        if (left.length) outcome.leftovers = left.map((x) => x.pid);
      }
    }
    const entry = { at: new Date().toISOString(), mission_id: r.mission_id, pid: r.pid, type: r.type, prevAgentPid: r.agentPid, ...outcome };
    try { fs.appendFileSync(ORPHAN_LOG, JSON.stringify(entry) + '\n'); } catch (e) {}
    saveResult(r.mission_id, { orphaned: true, outcome_unknown: true, exitCode: null, execId: r.execId, logFile: r.logFile,
      startedAt: r.startedAt, orphan: outcome, note: 'Host Agent restarted while this mission ran; its outcome is unknown and must be reconciled.' });
    report.push(entry);
    log(`SUPERVISOR orphan mission=${r.mission_id} pid=${r.pid} -> ${outcome.action}`);
  }
  REG.clear(); persist();
  return report;
}

module.exports = { init, register, unregister, get, stopTree, refreshDescendants, reapLeftovers, saveResult, getResult, reconcileOrphans, snapshot, _descendants: descendants };
