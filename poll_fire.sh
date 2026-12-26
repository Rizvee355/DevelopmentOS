#!/usr/bin/env bash
# Optional helper for polling a scheduled mission via the n8n Public API.
# Requires N8N_BASE_URL, N8N_API_KEY, SCHEDULE_TABLE_ID, MISSIONS_TABLE_ID,
# and SCHEDULE_ID in your environment.
set -euo pipefail

N8N_BASE_URL="${N8N_BASE_URL:-http://127.0.0.1:5678}"
: "${N8N_API_KEY:?Set N8N_API_KEY in your environment}"
: "${SCHEDULE_TABLE_ID:?Set SCHEDULE_TABLE_ID in your environment}"
: "${MISSIONS_TABLE_ID:?Set MISSIONS_TABLE_ID in your environment}"
: "${SCHEDULE_ID:?Set SCHEDULE_ID in your environment}"

PY="${PYTHON_BIN:-python3}"
command -v "$PY" >/dev/null 2>&1 || PY="python"

for i in $(seq 1 30); do
  T=$(date -u +%H:%M:%S)
  STATUS=$(curl -s -m 10 "${N8N_BASE_URL}/api/v1/data-tables/${SCHEDULE_TABLE_ID}/rows?limit=100" \
    -H "X-N8N-API-KEY: ${N8N_API_KEY}" \
    | "$PY" -c "import json,sys;d=json.load(sys.stdin);print(next((r['status']+'|'+str(r.get('fired_mission_id','')) for r in d.get('data',[]) if r.get('schedule_id')=='${SCHEDULE_ID}'),'MISSING'))")
  echo "[$T] iter$i ${SCHEDULE_ID}=${STATUS}"
  ST="${STATUS%%|*}"
  if [ "$ST" = "Fired" ]; then
    echo "Fired: ${STATUS}"
    exit 0
  fi
  sleep 10
done
