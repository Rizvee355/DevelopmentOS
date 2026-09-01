#!/usr/bin/env bash
cd "/d/AI/AI-OS/Products/n8n Projects/DevelopmentOS"
KEY=$(cat /d/n8n-native/.n8n-api-key)
PY=D:/Python/python.exe
OUT=./poll_result.txt
: > $OUT
for i in $(seq 1 30); do
  T=$(date -u +%H:%M:%S)
  curl -s -m 10 "http://localhost:5678/api/v1/data-tables/73CeWmXiIY6ZJp7m/rows?limit=100" -H "X-N8N-API-KEY: $KEY" -o ./_s.json
  STATUS=$($PY -c "import json,io;d=json.load(io.open('_s.json',encoding='utf-8'));print(next((r['status']+'|'+str(r.get('fired_mission_id','')) for r in d['data'] if r['schedule_id']=='S-959027'),'MISSING'))")
  echo "[$T] iter$i S-959027=$STATUS" >> $OUT
  MID=${STATUS#*|}
  ST=${STATUS%%|*}
  if [ "$ST" = "Fired" ] && [ -n "$MID" ]; then
    echo "FIRED as mission $MID at $T" >> $OUT
    # look up mission
    curl -s -m 10 "http://localhost:5678/api/v1/data-tables/2EOhTup2Imyr7hp3/rows?limit=250" -H "X-N8N-API-KEY: $KEY" -o ./_m.json
    $PY -c "import json,io;d=json.load(io.open('_m.json',encoding='utf-8'));m=[x for x in d['data'] if x.get('mission_id')=='$MID'];print('MISSION ROW:', json.dumps(m[0] if m else 'NOT_FOUND_IN_TABLE', default=str)[:600])" >> $OUT
    # keep polling mission status a few more cycles
    for j in $(seq 1 12); do
      sleep 20
      curl -s -m 10 "http://localhost:5678/api/v1/data-tables/2EOhTup2Imyr7hp3/rows?limit=250" -H "X-N8N-API-KEY: $KEY" -o ./_m.json
      $PY -c "import json,io;d=json.load(io.open('_m.json',encoding='utf-8'));m=[x for x in d['data'] if x.get('mission_id')=='$MID'];r=m[0] if m else {};print('[mission poll $j] status=',r.get('status'),'result_len=',len(str(r.get('result',''))) )" >> $OUT
      ST2=$($PY -c "import json,io;d=json.load(io.open('_m.json',encoding='utf-8'));m=[x for x in d['data'] if x.get('mission_id')=='$MID'];print(m[0].get('status') if m else 'NONE')")
      if [ "$ST2" = "Completed" ] || [ "$ST2" = "Failed" ]; then echo "MISSION TERMINAL: $ST2" >> $OUT; break; fi
    done
    echo "DONE" >> $OUT
    exit 0
  fi
  sleep 20
done
echo "TIMEOUT without fire" >> $OUT
