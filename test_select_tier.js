// DevelopmentOS v0.3 — unit tests for the Select Execution Profile routing
// logic, extracted live from the deployed Queue Processor node (never a
// hand-copied duplicate, so this cannot silently drift from what's actually
// running) and exercised against a stub of n8n's `$`/`$json` expression
// context. Same pattern as the documented test_classify.js approach for the
// Level C approval gate.
//
// Usage: node test_select_tier.js   (fetches the LIVE node code from n8n
// first, so it also re-proves the deploy is what this file thinks it is)

const fs = require('fs');
const http = require('http');

const N8N_BASE = (process.env.N8N_BASE_URL || 'http://127.0.0.1:5678').replace(/\/$/, '');
const N8N_KEY = process.env.N8N_API_KEY
  || (process.env.N8N_API_KEY_FILE ? fs.readFileSync(process.env.N8N_API_KEY_FILE, 'utf8').trim() : '');
const QP_ID = process.env.DEVOS_QP_WORKFLOW_ID || '5tciQaZn57gBfGzT';

function n8nGet(p) {
  return new Promise((resolve, reject) => {
    http.get(`${N8N_BASE}/api/v1${p}`, { headers: { 'X-N8N-API-KEY': N8N_KEY } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve(JSON.parse(body)));
    }).on('error', reject);
  });
}

// Builds a runnable function out of the live "Select Execution Profile" code,
// given a fake mission (m), fake execution_profiles rows, and a fake
// /profiles response. Mirrors exactly how n8n resolves $('Node').item.json.
function makeSelector(code, { mission, rows, liveProfiles }) {
  const stub = (name) => {
    if (name === 'Pick Next Eligible Mission') return { item: { json: mission } };
    if (name === 'Combine Execution Profiles') return { item: { json: { rows } } };
    throw new Error(`Unexpected node reference in test: ${name}`);
  };
  const fn = new Function('$', '$json', `${code}\nreturn arguments;`);
  // The real node returns `[{ json: {...} }]` via a bare `return` statement.
  // Wrap in a function whose body IS the node code, and capture what it
  // returns by making `return` resolve the promise via a trick: run it as a
  // real function body (not appended `return arguments`), so:
  const realFn = new Function('$', '$json', code);
  return () => realFn(stub, { profiles: liveProfiles })[0].json;
}

function tier(over) {
  return Object.assign({
    tier: 't', runner: 'r', provider: 'p', model: 'm', enabled: true, priority: 5,
    health: 'ok', consecutive_failures: 0, cooldown_until: '', cooldown_minutes: 15,
    time_window_start: '', time_window_end: '',
  }, over);
}
function mission(over) {
  return Object.assign({
    mission_id: 'M-TEST', routing_mode: 'auto', tried_profiles: '[]',
    last_profile: '', preferred_profile: '',
  }, over);
}
function configured(tierNames) {
  const out = {};
  for (const t of tierNames) out[t] = { configured: true };
  return out;
}

let passCount = 0, failCount = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { console.log(`PASS  ${name}`); passCount++; }
  else { console.log(`FAIL  ${name}\n      got:      ${a}\n      expected: ${e}`); failCount++; }
}

async function main() {
  const wf = await n8nGet(`/workflows/${QP_ID}`);
  const node = wf.nodes.find((n) => n.name === 'Select Execution Profile');
  if (!node) { console.error('Select Execution Profile node not found - is the workflow deployed?'); process.exit(2); }
  const code = node.parameters.jsCode;
  console.log(`Testing LIVE deployed code (${code.length} chars) from workflow ${QP_ID}\n`);

  const A = tier({ tier: 'a', priority: 1 });
  const B = tier({ tier: 'b', priority: 2 });
  const C = tier({ tier: 'c', priority: 3 });

  // 1. All healthy+configured -> picks priority 1
  {
    const sel = makeSelector(code, { mission: mission({}), rows: [B, A, C], liveProfiles: configured(['a', 'b', 'c']) });
    const r = sel();
    check('1. All eligible -> picks lowest priority number (a)', r.profile, 'a');
  }

  // 2. Priority-1 disabled -> picks priority 2
  {
    const A_disabled = tier({ tier: 'a', priority: 1, enabled: false });
    const sel = makeSelector(code, { mission: mission({}), rows: [A_disabled, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    check('2. Priority-1 disabled -> falls to priority 2 (b)', sel().profile, 'b');
  }

  // 3. Priority-1 unconfigured (missing env) -> skip to next
  {
    const sel = makeSelector(code, { mission: mission({}), rows: [A, B, C], liveProfiles: configured(['b', 'c']) });
    check('3. Priority-1 unconfigured -> falls to next configured (b)', sel().profile, 'b');
  }

  // 4. Priority-1 in cooldown -> skip
  {
    const A_cooling = tier({ tier: 'a', priority: 1, health: 'down', cooldown_until: new Date(Date.now() + 600000).toISOString() });
    const sel = makeSelector(code, { mission: mission({}), rows: [A_cooling, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    check('4. Priority-1 cooling down -> falls to next (b)', sel().profile, 'b');
  }

  // 5. Priority-1 outside its time window -> skip (claude-pro-style)
  {
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    const dhaka = new Date(utcMs + 6 * 3600000);
    const curHHMM = String(dhaka.getHours()).padStart(2, '0') + ':' + String(dhaka.getMinutes()).padStart(2, '0');
    // A window that does NOT include the current instant (1 minute wide, just missed).
    const past = new Date(dhaka.getTime() - 5 * 60000);
    const pastHHMM = String(past.getHours()).padStart(2, '0') + ':' + String(past.getMinutes()).padStart(2, '0');
    const evenEarlier = new Date(dhaka.getTime() - 10 * 60000);
    const evenEarlierHHMM = String(evenEarlier.getHours()).padStart(2, '0') + ':' + String(evenEarlier.getMinutes()).padStart(2, '0');
    const A_windowed = tier({ tier: 'a', priority: 1, time_window_start: evenEarlierHHMM, time_window_end: pastHHMM });
    const sel = makeSelector(code, { mission: mission({}), rows: [A_windowed, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    check('5. Priority-1 outside its time window -> falls to next (b)', sel().profile, 'b');
  }

  // 6. All previously tried -> exhausted
  {
    const sel = makeSelector(code, { mission: mission({ tried_profiles: JSON.stringify(['a', 'b', 'c']) }), rows: [A, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    const r = sel();
    check('6. Everything already tried -> exhausted, not selected', [r.applies, r.selected, r.exhausted], [true, false, true]);
  }

  // 7. Mission without routing_mode='auto' -> pure no-op passthrough
  {
    const sel = makeSelector(code, { mission: mission({ routing_mode: 'manual' }), rows: [A, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    const r = sel();
    check('7. routing_mode=manual -> no-op passthrough (applies:false, proceed:true)', [r.applies, r.proceed], [false, true]);
  }

  // 8. Mission affinity: last_profile preferred over priority order
  {
    const sel = makeSelector(code, { mission: mission({ last_profile: 'c' }), rows: [A, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    check('8. Mission affinity: last_profile=c wins over priority (would be a)', sel().profile, 'c');
  }

  // 9. Mission affinity only applies when the affinity profile is itself eligible
  {
    const sel = makeSelector(code, { mission: mission({ last_profile: 'z' }), rows: [A, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    check('9. Mission affinity to a nonexistent/ineligible tier -> falls back to priority (a)', sel().profile, 'a');
  }

  // 10. preferred_profile used only when last_profile is absent
  {
    const sel = makeSelector(code, { mission: mission({ preferred_profile: 'b' }), rows: [A, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    check('10. preferred_profile=b (no last_profile) -> honoured over priority (a)', sel().profile, 'b');
  }

  // 11. last_profile takes precedence over preferred_profile when both set
  {
    const sel = makeSelector(code, { mission: mission({ last_profile: 'c', preferred_profile: 'b' }), rows: [A, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    check('11. Both last_profile=c and preferred_profile=b set -> last_profile wins (c)', sel().profile, 'c');
  }

  // 12. tried_profiles is correctly appended, not replaced
  {
    const sel = makeSelector(code, { mission: mission({ tried_profiles: JSON.stringify(['z']) }), rows: [A, B, C], liveProfiles: configured(['a', 'b', 'c']) });
    const r = sel();
    check('12. tried_profiles is appended (not replaced) on selection', JSON.parse(r.tried_profiles).sort(), ['a', 'z'].sort());
  }

  console.log(`\n${passCount} passed, ${failCount} failed.\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((e) => { console.error('TEST SUITE CRASHED:', e); process.exit(2); });
