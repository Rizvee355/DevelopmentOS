// Offline tests for the 2026-09-27 worker-lifecycle migration: runs the PATCHED node code against fixtures.
// usage: node migrations/test_2026-09-27-worker-lifecycle.js <patched_qp.json> <patched_main.json>
'use strict';
const fs = require('fs');
const qp = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const main = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const code = (wf, n) => wf.nodes.find((x) => x.name === n).parameters.jsCode;
let pass = 0, fail = 0;
const check = (l, c, d) => { if (c) { pass++; console.log('PASS', l); } else { fail++; console.log('FAIL', l, JSON.stringify(d)); } };
const mk = (nodes) => (name) => { if (!(name in nodes)) throw new Error('not run: ' + name); const v = nodes[name]; const arr = Array.isArray(v) ? v : [v];
  return { first: () => ({ json: arr[0] }), all: () => arr.map((j) => ({ json: j })), item: { json: arr[0] }, params: {} }; };
const run = (src, nodes, input) => new Function('$', '$input', '$json', src)(mk(nodes), { all: () => (input || []).map((j) => ({ json: j })), first: () => ({ json: (input || [])[0] }) }, (input || [])[0]);

// every patched code node compiles
for (const wf of [qp, main]) for (const n of wf.nodes) if (n.type === 'n8n-nodes-base.code') {
  try { new Function('$', '$input', '$json', 'return (async()=>{' + n.parameters.jsCode + '})'); } catch (e) { check('compiles: ' + n.name, false, e.message); }
}
check('all patched code nodes compile', true);

// --- Reap Stale Missions: WAITING_REQUEUE_V1 + existing reaper preserved
const now = Date.now(), ago = (m) => new Date(now - m * 60000).toISOString(), inM = (m) => new Date(now + m * 60000).toISOString();
const missions = [
  { mission_id: 'W-OLD', status: 'Waiting', updatedAt: ago(20), tried_profiles: '["a","b"]' },
  { mission_id: 'W-FRESH', status: 'Waiting', updatedAt: ago(2), tried_profiles: '["a"]' },
  { mission_id: 'P-STALE', status: 'Processing', updatedAt: ago(100), routing_mode: 'auto', tried_profiles: '["x"]', last_profile: 'x' },
  { mission_id: 'Q-1', status: 'Queued', updatedAt: ago(1) },
];
const reap = (profiles) => run(code(qp, 'Reap Stale Missions'), { 'Get All Missions': missions, 'Call Host Agent': [] }, profiles).map((i) => i.json);
let out = reap([{ tier: 'a', enabled: true, health: 'ok', cooldown_until: '' }]);
const w = out.find((x) => x.mission_id === 'W-OLD');
check('Waiting > 5 min with an eligible profile is re-queued, tried_profiles reset', w && w.status === 'Queued' && w.tried_profiles === '[]', out);
check('fresh Waiting (< 5 min) is left alone', !out.find((x) => x.mission_id === 'W-FRESH'), out);
const p = out.find((x) => x.mission_id === 'P-STALE');
check('existing reaper behaviour kept (stale auto Processing -> Queued) and tried_profiles preserved', p && p.status === 'Queued' && p.tried_profiles === '["x"]', p);
check('queued mission untouched', !out.find((x) => x.mission_id === 'Q-1'));
out = reap([{ tier: 'a', enabled: true, health: 'down', cooldown_until: inM(30) }, { tier: 'b', enabled: false, health: 'ok' }]);
check('no eligible profile (all cooling down/disabled) -> Waiting stays', !out.find((x) => x.mission_id === 'W-OLD'), out);
out = reap([{ tier: 'a', enabled: true, health: 'down', cooldown_until: ago(1) }]);
check('cooldown expired -> eligible again -> re-queued', !!out.find((x) => x.mission_id === 'W-OLD' && x.status === 'Queued'), out);

// --- Pick Next Eligible Mission: HEAVY_PICK_V1
const pick = (rows) => (run(code(qp, 'Pick Next Eligible Mission'), {}, rows)[0] || {}).json;
const H = { mission_id: 'H1', status: 'Processing', routing_mode: 'auto', arguments: 'build x', updatedAt: ago(3) };
let r = pick([H, { mission_id: 'A2', status: 'Queued', routing_mode: 'auto', arguments: 'more AI', created_at: ago(5) },
  { mission_id: 'L3', status: 'Queued', routing_mode: 'manual', arguments: 'ps: Write-Output hi', created_at: ago(4) }]);
check('heavy busy: AI mission skipped, light ps: mission picked', r && r.mission_id === 'L3', r);
r = pick([H, { mission_id: 'A2', status: 'Queued', routing_mode: 'auto', arguments: 'more AI', created_at: ago(5) }]);
check('heavy busy and only heavy candidates -> nothing picked', !r, r);
r = pick([{ ...H, updatedAt: ago(90) }, { mission_id: 'A2', status: 'Queued', routing_mode: 'auto', arguments: 'more AI', created_at: ago(5) }]);
check('stale Processing (>75 min) does not block heavy picks', r && r.mission_id === 'A2', r);
r = pick([{ mission_id: 'A2', status: 'Queued', routing_mode: 'auto', arguments: 'x', created_at: ago(5) }]);
check('no heavy running -> heavy mission picked', r && r.mission_id === 'A2', r);

// --- Finalize Outcome: LOCAL_BUSY_V1 / CANCEL_FINAL_V1 / unchanged success
const m0 = { mission_id: 'M1', command: '/build', arguments: 'codex: hi', status: 'Processing', retry_count: 0, max_retries: 3, provider_hop_count: 1,
  last_profile: 'prev', tried_profiles: '["prev"]', started_at: ago(1), chat_id: 1, pre_approved: false };
const fin = (resp, sel = { applies: true, selected: true, profile: 'openrouter', tried_profiles: '["prev","openrouter"]' }) =>
  run(code(qp, 'Finalize Outcome'), { 'Pick Next Eligible Mission': m0, 'Select Execution Profile': sel, 'Prepare Execution Request': { type: 'codex' },
    'Inject Project Session': {}, 'Get Project Session': {} }, [resp])[0].json;
let f = fin({ error: { message: '409 - {"error":"LOCAL_HEAVY_BUSY","holder":"CA-X"}' } });
check('409 LOCAL_HEAVY_BUSY -> Queued, no retry/hop, tried_profiles untouched, silent', f.status === 'Queued' && f.retry_count === 0 && f.provider_hop_count === 1
  && f.tried_profiles === '["prev"]' && f.last_profile === 'prev' && f.notify_text === '' && f.local_busy === true && f.should_log_execution === false, f);
f = fin({ error: { message: '409 - {"error":"LOCAL_HEAVY_LOW_MEMORY","free_mb":700}' } });
check('409 LOW_MEMORY -> Queued with RAM reason', f.status === 'Queued' && /free RAM/.test(f.last_error), f);
f = fin({ error: { message: '409 - {"error":"MISSION_ALREADY_ACTIVE"}' } });
check('409 MISSION_ALREADY_ACTIVE -> stays Processing, never re-run', f.status === 'Processing' && /DUPLICATE_DISPATCH/.test(f.last_error), f);
f = fin({ exitCode: 1, cancelled: true, stdout: 'partial', stderr: '', execId: 'e1' });
check('cancelled:true -> Cancelled, not retried, notice sent', f.status === 'Cancelled' && f.retry_count === 0 && f.cancelled_by_operator === true && /stopped/.test(f.notify_text), f);
f = fin({ exitCode: 0, stdout: 'done', stderr: '', execId: 'e2' });
check('normal success path unchanged (Completed)', f.status === 'Completed' && !f.local_busy, f);
f = fin({ exitCode: 2, stdout: '', stderr: 'boom', execId: 'e3' });
check('normal provider failure path unchanged (hop, re-queued)', f.status === 'Queued' && f.provider_hop_count === 2, f);

// --- Update Execution Profile Health: HEALTH_SKIP_V1
const hsrc = code(qp, 'Update Execution Profile Health');
const hr = run(hsrc, { 'Finalize Outcome': { local_busy: true, status: 'Queued', last_profile: 'openrouter', last_error: 'x' }, 'Select Execution Profile': { applies: true, profile: 'openrouter' },
  'Combine Execution Profiles': { rows: [{ tier: 'openrouter' }] } }, []);
check('busy outcome leaves profile health alone', Array.isArray(hr) && hr.length === 0, hr);

// --- Inject Project Session: SESSION_SCOPE_V2
const inj = (m, sel, stored, req) => run(code(qp, 'Inject Project Session'), { 'Pick Next Eligible Mission': m, 'Select Execution Profile': sel, 'Get Project Session': stored }, [req])[0].json;
let q = inj({ project: 'ContentAutomation', session_id: 'S-OWN', last_profile: 'claude-pro' }, { profile: 'claude-pro' }, {}, { type: 'claude_code', prompt: 'x' });
check('CA mission resumes its OWN session on the same profile', q.resume_session_id === 'S-OWN', q);
q = inj({ project: 'ContentAutomation', session_id: 'S-OWN', last_profile: 'openrouter' }, { profile: 'claude-pro' }, {}, { type: 'claude_code', prompt: 'x' });
check('different profile -> fresh session (no cross-provider resume)', !q.resume_session_id, q);
q = inj({ project: 'DevelopmentOS' }, { profile: 'claude-pro' }, { session_id: 'DEVOS-PROJ' }, { type: 'claude_code', prompt: 'x' });
check('DevelopmentOS mission keeps its project session (unchanged)', q.resume_session_id === 'DEVOS-PROJ', q);
const gps = qp.nodes.find((n) => n.name === 'Get Project Session').parameters.filters.conditions.find((c) => c.keyName === 'project').keyValue;
check('project session lookup keyed by mission project', /Pick Next Eligible Mission'\)\.item\.json\.project/.test(gps), gps);

// --- wiring
check('Notify Outcome gated by Has Outcome Notice?', qp.connections['Write Final Outcome'].main[0].some((o) => o.node === 'Has Outcome Notice?') && !qp.connections['Write Final Outcome'].main[0].some((o) => o.node === 'Notify Outcome'));
check('reaper reads profiles node', qp.connections['Get All Missions'].main[0].some((o) => o.node === 'Get Profiles For Reaper'));
check('/abort calls Host Agent /cancel before replying', main.connections['Apply Abort'].main[0][0].node === 'Cancel Worker Process' && main.connections['Cancel Worker Process'].main[0][0].node === 'Abort Reply');
const reply = (c) => run(code(main, 'Abort Reply'), { 'Prepare Abort': { response: '⛔ Aborted M1 (was Processing).' }, 'Cancel Worker Process': c }, [])[0].json.response;
check('abort reply reports the stopped worker', /Worker process stopped \(pid 42/.test(reply({ ok: true, stopping: true, pid: 42 })));
check('abort reply when nothing was running', /no running worker/.test(reply({ error: 'No active mission' })));
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
