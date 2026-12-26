"""2026-09-27 worker-lifecycle migration for the live DevOS workflows (idempotent; marker-guarded).

Queue Processor (5tciQaZn57gBfGzT):
  SESSION_SCOPE_V2   Get Project Session keyed by the mission's own project (was hard-wired 'DevelopmentOS');
                     non-DevelopmentOS missions resume their OWN session_id on the same profile (mission affinity).
  LOCAL_BUSY_V1      Host Agent 409 LOCAL_HEAVY_BUSY / LOCAL_HEAVY_LOW_MEMORY -> re-queue, no retry/hop/health penalty;
                     409 MISSION_ALREADY_ACTIVE -> keep Processing, never a second run.
  CANCEL_FINAL_V1    a run the Host Agent reports cancelled:true is final 'Cancelled' (never retried).
  NOTICE_GATE_V1     Notify Outcome only when there is a notice (busy re-queues are silent).
  HEALTH_SKIP_V1     profile health ignores busy/cancelled outcomes.
  MAX_RETRIES_ZERO_V1 max_retries 0 means no retries (was treated as the default 3).
  HEAVY_PICK_V1      while a heavy mission is Processing, only light manual ps:/git:/node: missions are picked.
  WAITING_REQUEUE_V1 Waiting missions are re-queued (tried_profiles reset) once an execution profile is eligible.
Main (4X4WuF59NTK2rtqd):
  ABORT_CANCEL_V1    /abort also calls Host Agent POST /cancel (graceful stop of that mission's owned process tree).
  CA_OPS_ROUTE_V1    /ca* commands -> CA-17-Telegram-Ops (sub-workflow); Switch fallback wired to Unknown Command.

usage: python migrations/2026-09-27-worker-lifecycle.py [--dry-run]
Backs up live JSON to D:\\n8n-native\\backups\\devos-patch-<ts>\\ and refreshes workflows/wf_*.json after a PUT.
"""
import copy
import json
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, r"D:\AI\Codex\Projects\2026-09-25\you-are-working-on-my-20\scripts")
from n8n_api import call  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
QP, MAIN = "5tciQaZn57gBfGzT", "4X4WuF59NTK2rtqd"
HOST_AGENT_CRED = {"id": "4rKTLCnetXR2Pgbk", "name": "Host Agent Token"}
CA_OPS_WF = "vdJwRrIGMKYllUPw"  # CA-17-Telegram-Ops (Content Automation repo)
DRY = "--dry-run" in sys.argv


def node(wf, name):
    for n in wf["nodes"]:
        if n["name"] == name:
            return n
    raise KeyError(name)


def has(wf, name):
    return any(n["name"] == name for n in wf["nodes"])


def rep(text, a, b, marker):
    if marker in text:
        return text, False
    assert text.count(a) == 1, (marker, text.count(a), a[:80])
    return text.replace(a, b), True


def patch_qp(wf):
    changed = []
    # --- SESSION_SCOPE_V2 ---------------------------------------------------------------
    gps = node(wf, "Get Project Session")
    for c in gps["parameters"]["filters"]["conditions"]:
        if c["keyName"] == "project" and c["keyValue"] == "DevelopmentOS":
            c["keyValue"] = "={{ $('Pick Next Eligible Mission').item.json.project || 'DevelopmentOS' }}"
            changed.append("SESSION_SCOPE_V2:get")
    inj = node(wf, "Inject Project Session")
    js, ok = rep(inj["parameters"]["jsCode"],
                 "if (req.type === 'claude_code' && !isBridgeResume && stored) {\n  req.resume_session_id = stored;\n}",
                 """if (req.type === 'claude_code' && !isBridgeResume && stored) {
  req.resume_session_id = stored;
}
/* SESSION_SCOPE_V2 (2026-09-27). Sessions are scoped PROJECT + WORKER/PROFILE + MISSION. The project store above
   now only matches the mission's own project, so a Content Automation mission can never resume DevelopmentOS's
   conversation. A non-DevelopmentOS mission resumed on the SAME profile (limit wait, provider hop back, reaper
   recovery) continues its OWN conversation instead of starting from scratch. */
{
  const _m = $('Pick Next Eligible Mission').item.json;
  let _sel = {}; try { _sel = $('Select Execution Profile').item.json || {}; } catch (e) { _sel = {}; }
  const _proj = String(_m.project || 'DevelopmentOS');
  if (req.type === 'claude_code' && !isBridgeResume && !req.resume_session_id && _proj !== 'DevelopmentOS'
      && _m.session_id && _m.last_profile && _sel.profile && _sel.profile === _m.last_profile) {
    req.resume_session_id = String(_m.session_id);
  }
}""", "SESSION_SCOPE_V2")
    if ok:
        inj["parameters"]["jsCode"] = js; changed.append("SESSION_SCOPE_V2:inject")
    # --- LOCAL_BUSY_V1 + CANCEL_FINAL_V1 in Finalize Outcome --------------------------------
    fin = node(wf, "Finalize Outcome")
    js, ok = rep(fin["parameters"]["jsCode"], "\n/* BRIDGE_FINALIZE_V1 */", """
/* LOCAL_BUSY_V1 (2026-09-27). The Host Agent refuses a second heavy worker (409 LOCAL_HEAVY_BUSY), a heavy worker
   without enough free RAM (409 LOCAL_HEAVY_LOW_MEMORY) and a second copy of a running mission (409
   MISSION_ALREADY_ACTIVE). None of these is a task or provider failure: re-queue (or stay Processing) with no
   retry, hop, health or notification side effects. */
const _respText = JSON.stringify(resp || {});
if (!isAgentResponse && /LOCAL_HEAVY_BUSY|LOCAL_HEAVY_LOW_MEMORY/.test(_respText)) {
  return [{ json: { ...m, should_log_execution: false, local_busy: true,
    status: m.pre_approved === true ? 'Approved' : 'Queued', retry_count: retryCount,
    provider_hop_count: Number(m.provider_hop_count) || 0, last_profile: m.last_profile || '', tried_profiles: m.tried_profiles || '[]',
    last_error: '[LOCAL_HEAVY] ' + (/LOW_MEMORY/.test(_respText) ? 'not enough free RAM for a heavy worker' : 'another heavy worker is running') + ' - re-queued without penalty',
    result: '', completed_at: '', duration_ms, notify_text: '' } }];
}
if (!isAgentResponse && /MISSION_ALREADY_ACTIVE/.test(_respText)) {
  return [{ json: { ...m, should_log_execution: false, local_busy: true, status: 'Processing', retry_count: retryCount,
    provider_hop_count: Number(m.provider_hop_count) || 0, last_profile: m.last_profile || '', tried_profiles: m.tried_profiles || '[]',
    last_error: '[DUPLICATE_DISPATCH] mission is already running on the Host Agent; not started twice',
    result: '', completed_at: '', duration_ms, notify_text: '' } }];
}
/* CANCEL_FINAL_V1 (2026-09-27). /abort now stops the worker through the Host Agent; the in-flight run then
   returns cancelled:true. That is the operator's decision, not a failure: final Cancelled, never retried. */
if (isAgentResponse && resp.cancelled === true) {
  return [{ json: { ...m, ...logFields, should_log_execution: true, cancelled_by_operator: true, status: 'Cancelled',
    retry_count: retryCount, provider_hop_count: Number(m.provider_hop_count) || 0,
    last_profile: isProviderRouted ? sel.profile : (m.last_profile || ''), tried_profiles: m.tried_profiles || '[]',
    last_error: 'Stopped by operator (/abort) - worker process tree terminated', result: String(stdout || '').slice(0, 3500),
    completed_at: now.toISOString(), duration_ms, notify_text: `⛔ ${m.mission_id} stopped - worker terminated.${logSuffix}` } }];
}

/* BRIDGE_FINALIZE_V1 */""", "LOCAL_BUSY_V1")
    if ok:
        fin["parameters"]["jsCode"] = js; changed.append("LOCAL_BUSY_V1+CANCEL_FINAL_V1")
    # --- MAX_RETRIES_ZERO_V1: max_retries 0 means "no retries" (was falsy -> default 3) ---------------
    fin = node(wf, "Finalize Outcome")
    js, ok = rep(fin["parameters"]["jsCode"], "const maxRetries = m.max_retries ? Number(m.max_retries) : 3;",
                 "/* MAX_RETRIES_ZERO_V1 */ const maxRetries = (m.max_retries === null || m.max_retries === undefined || m.max_retries === '') ? 3 : Number(m.max_retries);",
                 "MAX_RETRIES_ZERO_V1")
    if ok:
        fin["parameters"]["jsCode"] = js; changed.append("MAX_RETRIES_ZERO_V1")
    # --- HEALTH_SKIP_V1 -----------------------------------------------------------------------
    hl = node(wf, "Update Execution Profile Health")
    js, ok = rep(hl["parameters"]["jsCode"], "const out = $('Finalize Outcome').item.json;\n",
                 "const out = $('Finalize Outcome').item.json;\n/* HEALTH_SKIP_V1 */ if (out.local_busy || out.cancelled_by_operator) return [];\n",
                 "HEALTH_SKIP_V1")
    if ok:
        hl["parameters"]["jsCode"] = js; changed.append("HEALTH_SKIP_V1")
    # --- NOTICE_GATE_V1 -----------------------------------------------------------------------
    if not has(wf, "Has Outcome Notice?"):
        no = node(wf, "Notify Outcome")
        wf["nodes"].append({
            "parameters": {"conditions": {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict", "version": 3},
                                          "conditions": [{"id": "notice-gate-0001", "leftValue": "={{ !!$('Finalize Outcome').item.json.notify_text }}",
                                                          "rightValue": True, "operator": {"type": "boolean", "operation": "equals"}}],
                                          "combinator": "and"}, "looseTypeValidation": False, "options": {}},
            "id": str(uuid.uuid4()), "name": "Has Outcome Notice?", "type": "n8n-nodes-base.if", "typeVersion": 2.2,
            "position": [no["position"][0] - 120, no["position"][1] + 140]})
        outs = wf["connections"]["Write Final Outcome"]["main"][0]
        wf["connections"]["Write Final Outcome"]["main"][0] = [o if o["node"] != "Notify Outcome" else {"node": "Has Outcome Notice?", "type": "main", "index": 0} for o in outs]
        wf["connections"]["Has Outcome Notice?"] = {"main": [[{"node": "Notify Outcome", "type": "main", "index": 0}], []]}
        changed.append("NOTICE_GATE_V1")
    # --- HEAVY_PICK_V1 ------------------------------------------------------------------------
    pk = node(wf, "Pick Next Eligible Mission")
    js, ok = rep(pk["parameters"]["jsCode"], "const eligible = pending.filter(isEligible);", """/* HEAVY_PICK_V1 (2026-09-27). One heavy worker at a time on this laptop. While a heavy (AI/agent) mission is
   Processing, only light manual ps:/git:/node: missions are picked; the Host Agent enforces the same rule (409). */
const isLightMission = (r) => String(r.routing_mode || 'manual') !== 'auto' && /^(ps|git|node):/i.test(String(r.arguments || '').trim());
const heavyBusy = rows.some((r) => r.status === 'Processing' && !isLightMission(r)
  && (Date.now() - Date.parse(r.updatedAt || r.started_at || 0)) < 75 * 60000);
const eligible = pending.filter(isEligible).filter((r) => !heavyBusy || isLightMission(r));""", "HEAVY_PICK_V1")
    if ok:
        pk["parameters"]["jsCode"] = js; changed.append("HEAVY_PICK_V1")
    # --- WAITING_REQUEUE_V1 -------------------------------------------------------------------
    if not has(wf, "Get Profiles For Reaper"):
        rp = node(wf, "Reap Stale Missions")
        wf["nodes"].append({
            "parameters": {"resource": "row", "operation": "get",
                           "dataTableId": {"__rl": True, "value": "ZmRZgKOcHJ7iMyeI", "mode": "list", "cachedResultName": "execution_profiles"},
                           "matchType": "anyCondition", "returnAll": True, "options": {}},
            "id": str(uuid.uuid4()), "name": "Get Profiles For Reaper", "type": "n8n-nodes-base.dataTable", "typeVersion": 1.1,
            "position": [rp["position"][0] - 100, rp["position"][1] + 160], "alwaysOutputData": True, "onError": "continueRegularOutput",
            "executeOnce": True})
        gam = wf["connections"]["Get All Missions"]["main"][0]
        wf["connections"]["Get All Missions"]["main"][0] = [o if o["node"] != "Reap Stale Missions" else {"node": "Get Profiles For Reaper", "type": "main", "index": 0} for o in gam]
        wf["connections"]["Get Profiles For Reaper"] = {"main": [[{"node": "Reap Stale Missions", "type": "main", "index": 0}]]}
        changed.append("WAITING_REQUEUE_V1:node")
    rp = node(wf, "Reap Stale Missions")
    js = rp["parameters"]["jsCode"]
    if "WAITING_REQUEUE_V1" not in js:
        js, _ = rep(js, "const rows = $input.all().map(i => i.json);", "const rows = $('Get All Missions').all().map(i => i.json); /* WAITING_REQUEUE_V1: input is now the profiles list */", "__never__")
        head, tail = js.rsplit("return stale.map(r => {", 1)
        js = head + "const reaped = stale.map(r => {" + tail.rstrip().rstrip(";") + ";\n" + """
/* WAITING_REQUEUE_V1 (2026-09-27). 'Waiting' (every execution profile exhausted) used to be a dead end until an
   operator sent /retry. Re-queue it once at least one enabled profile is eligible again (cooldown over, inside its
   window), resetting tried_profiles; never sooner than 5 min after it parked, so it cannot ping-pong. */
const profiles = $input.all().map(i => i.json).filter(p => p && p.tier);
function _hhmmDhaka() { const d = new Date(Date.now() + new Date().getTimezoneOffset() * 60000 + 6 * 3600000); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function _inWin(s, e) { if (!s || !e) return true; const c = _hhmmDhaka(); return s <= e ? (c >= s && c <= e) : (c >= s || c <= e); }
const _eligible = profiles.filter(p => p.enabled === true
  && !(p.health === 'down' && p.cooldown_until && Date.parse(p.cooldown_until) > now)
  && _inWin(p.time_window_start, p.time_window_end));
const requeued = _eligible.length ? rows.filter(r => r.status === 'Waiting'
  && (now - Date.parse(r.updatedAt || r.queued_at || r.created_at || 0)) > 5 * 60000).map(r => ({ json: {
    mission_id: r.mission_id, status: 'Queued', tried_profiles: '[]', completed_at: '',
    last_error: `Auto re-queued from Waiting: profile(s) eligible again (${_eligible.map(p => p.tier).join(', ')}).`,
  } })) : [];
return reaped.map(x => ({ json: { ...x.json, tried_profiles: rows.find(r => r.mission_id === x.json.mission_id)?.tried_profiles ?? '[]' } })).concat(requeued);"""
        rp["parameters"]["jsCode"] = js
        changed.append("WAITING_REQUEUE_V1:code")
    ro = node(wf, "Recover Orphans")
    vals = ro["parameters"]["columns"]["value"]
    if "tried_profiles" not in vals:
        vals["tried_profiles"] = "={{ $json.tried_profiles }}"
        ro["parameters"]["columns"]["schema"].append({"id": "tried_profiles", "displayName": "tried_profiles", "required": False, "defaultMatch": False,
                                                      "display": True, "type": "string", "readOnly": False, "removed": False})
        changed.append("WAITING_REQUEUE_V1:columns")
    return changed


def patch_main(wf):
    changed = []
    if not has(wf, "Cancel Worker Process"):
        aa = node(wf, "Apply Abort")
        wf["nodes"].append({
            "parameters": {"method": "POST", "url": "http://127.0.0.1:7477/cancel", "authentication": "genericCredentialType",
                           "genericAuthType": "httpHeaderAuth", "sendBody": True, "specifyBody": "json",
                           "jsonBody": "={{ JSON.stringify({ mission_id: $('Prepare Abort').item.json.target_id }) }}",
                           "options": {"timeout": 15000}},
            "id": str(uuid.uuid4()), "name": "Cancel Worker Process", "type": "n8n-nodes-base.httpRequest", "typeVersion": 4.2,
            "position": [aa["position"][0] + 110, aa["position"][1] + 140], "credentials": {"httpHeaderAuth": HOST_AGENT_CRED},
            "onError": "continueRegularOutput", "alwaysOutputData": True, "notes": "ABORT_CANCEL_V1"})
        wf["connections"]["Apply Abort"] = {"main": [[{"node": "Cancel Worker Process", "type": "main", "index": 0}]]}
        wf["connections"]["Cancel Worker Process"] = {"main": [[{"node": "Abort Reply", "type": "main", "index": 0}]]}
        changed.append("ABORT_CANCEL_V1:node")
    # --- CA_OPS_ROUTE_V1: /ca* commands -> CA-17-Telegram-Ops; unknown commands finally get a reply -----------
    sw = node(wf, "Switch")
    rules = sw["parameters"]["rules"]["values"]
    if not any("ca-ops-route-v1" in json.dumps(r) for r in rules):
        n_rules = len(rules)
        outs = wf["connections"]["Switch"]["main"]
        assert len(outs) == n_rules, ("Switch outputs != rules", len(outs), n_rules)
        rules.append({"conditions": {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict", "version": 3},
                                     "conditions": [{"id": "ca-ops-route-v1", "leftValue": "={{ /^\\/ca(_|$)/i.test(String($('Mission Builder').item.json.command || '')) }}",
                                                     "rightValue": True, "operator": {"type": "boolean", "operation": "equals"}}],
                                     "combinator": "and"}})
        x, y = sw["position"]
        wf["nodes"].append({"parameters": {"mode": "runOnceForAllItems", "jsCode": "/* CA_OPS_ROUTE_V1 */ return [{ json: $('Mission Builder').item.json }];"},
                            "id": str(uuid.uuid4()), "name": "CA Ops Input", "type": "n8n-nodes-base.code", "typeVersion": 2, "position": [x + 320, y + 2600]})
        wf["nodes"].append({"parameters": {"source": "database", "workflowId": {"__rl": True, "value": CA_OPS_WF, "mode": "id"},
                                           "mode": "once", "options": {"waitForSubWorkflow": True}},
                            "id": str(uuid.uuid4()), "name": "Run CA Ops", "type": "n8n-nodes-base.executeWorkflow", "typeVersion": 1.1,
                            "position": [x + 540, y + 2600], "onError": "continueRegularOutput", "alwaysOutputData": True})
        wf["nodes"].append({"parameters": {"mode": "runOnceForAllItems", "jsCode": "/* CA_OPS_ROUTE_V1: always answer, even if CA-17 failed */\n"
                                           "const m = $('Mission Builder').item.json; const r = $input.first()?.json || {};\n"
                                           "if (r.response) return [{ json: { ...m, ...r } }];\n"
                                           "return [{ json: { ...m, response: 'Content Automation ops is unavailable right now: ' + String(r.error?.message || r.error || 'no reply').slice(0, 200) } }];"},
                            "id": str(uuid.uuid4()), "name": "CA Ops Reply", "type": "n8n-nodes-base.code", "typeVersion": 2, "position": [x + 760, y + 2600]})
        outs.append([{"node": "CA Ops Input", "type": "main", "index": 0}])              # rule n_rules -> CA ops
        outs.append([{"node": "Unknown Command", "type": "main", "index": 0}])           # fallback ('extra') -> Unknown Command
        wf["connections"]["CA Ops Input"] = {"main": [[{"node": "Run CA Ops", "type": "main", "index": 0}]]}
        wf["connections"]["Run CA Ops"] = {"main": [[{"node": "CA Ops Reply", "type": "main", "index": 0}]]}
        wf["connections"]["CA Ops Reply"] = {"main": [[{"node": "Compute Duration & Status", "type": "main", "index": 0}]]}
        changed.append("CA_OPS_ROUTE_V1")
    ar = node(wf, "Abort Reply")
    if "ABORT_CANCEL_V1" not in ar["parameters"]["jsCode"]:
        ar["parameters"]["jsCode"] = """/* ABORT_CANCEL_V1 (2026-09-27): report whether a live worker process was stopped. */
const base = $('Prepare Abort').item.json;
let c = {}; try { c = $('Cancel Worker Process').item.json || {}; } catch (e) { c = {}; }
const stopped = c.ok === true && c.stopping === true;
return [{ json: { ...base, response: base.response + (stopped
  ? `\\n🛑 Worker process stopped (pid ${c.pid}, graceful stop of its own process tree).`
  : '\\n(no running worker process for this mission)') } }];"""
        changed.append("ABORT_CANCEL_V1:reply")
    return changed


def put(wid, wf):
    body = {k: wf[k] for k in ("name", "nodes", "connections", "settings") if k in wf}
    body["settings"] = {k: v for k, v in (wf.get("settings") or {}).items()
                        if k in ("executionOrder", "saveManualExecutions", "callerPolicy", "errorWorkflow", "timezone",
                                 "saveDataErrorExecution", "saveDataSuccessExecution", "saveExecutionProgress", "executionTimeout")}
    s, r = call("PUT", f"/workflows/{wid}", body)
    assert s == 200, (s, str(r)[:500])
    return r


def main():
    ts = time.strftime("%Y%m%d-%H%M%S")
    bdir = Path(rf"D:\n8n-native\backups\devos-patch-{ts}")
    for wid, fname, fn in ((QP, "wf_queue_processor.json", patch_qp), (MAIN, "wf_main_v2.json", patch_main)):
        s, live = call("GET", f"/workflows/{wid}")
        assert s == 200, s
        wf = copy.deepcopy(live)
        changed = fn(wf)
        print(live["name"], "changes:", changed or "none (already applied)")
        if not changed or DRY:
            continue
        bdir.mkdir(parents=True, exist_ok=True)
        (bdir / fname).write_text(json.dumps(live, indent=2), encoding="utf-8")
        r = put(wid, wf)
        s, fresh = call("GET", f"/workflows/{wid}")
        (REPO / "workflows" / fname).write_text(json.dumps(fresh, indent=2), encoding="utf-8")
        print("  PUT ok active=", fresh.get("active"), "version=", fresh.get("versionId"), "backup=", bdir / fname)


if __name__ == "__main__":
    main()
