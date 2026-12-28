#!/bin/bash
# perf/run-scenarios.sh: A main · B PR A (RLS) · C PR B (paginación) · D A+B, same data, resources and load profile.
# Pass 1: A,B,C,D at 40 → 100 → 250. Pass 2 (repetition): D,C,B,A at 40 → 100. Fresh database per scenario run.
cd /home/claude/wt-perf
read RT UP < /home/claude/perf-lab/.secrets; export LAB_RUNTIME_PW=$RT
O=perf/out/scen; mkdir -p $O; L=$O/run.log
log(){ echo "$(date -u +%T) $*" >> $L; }
declare -A REPO=( [A]=/home/claude/wt-perf [B]=/home/claude/etnara-backend [C]=/home/claude/wt-shifts [D]=/home/claude/wt-combined )
declare -A PAG=( [A]= [B]= [C]=1 [D]=1 )
run_scenario() { # $1 scenario, $2 pass, $3.. levels
  local S=$1 R=$2; shift 2; local DB=scen_$(echo $S | tr A-Z a-z) PORT=4040
  pkill -f "tsx src/index.ts"; sleep 2
  /home/claude/perf-lab/setup-db.sh ${REPO[$S]} $DB >> $L 2>&1 || { log "$S setup FAILED"; return 1; }
  psql -h localhost -U postgres -d $DB -qc "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
  ETNARA_DISPOSABLE_DB=true DATABASE_URL=postgres://postgres@localhost:5432/$DB LAB_USER_PW=$UP npx tsx perf/seedSynthetic.ts > $O/users-$S.json 2>>$L
  (/home/claude/perf-lab/run-server.sh ${REPO[$S]} $DB $PORT > $O/server-$S-r$R.log 2>&1 &); sleep 20
  log "$S r$R server $(curl -s localhost:$PORT/health) code $(git -C ${REPO[$S]} rev-parse --short HEAD) paginated=${PAG[$S]:-0}"
  for LV in "$@"; do
    log "$S r$R $LV start"
    PAGINATED=${PAG[$S]} perf/run-level.sh scen/$S-r$R $PORT $DB $O/users-$S.json $LV >/dev/null
    local E=$(cat $O/$S-r$R-$LV/k6_exit); log "$S r$R $LV done $E $( [ -f $O/$S-r$R-$LV/STOPPED ] && echo STOPPED-saturation )"
    local LEAK=$(python3 -c "import json;m=json.load(open('$O/$S-r$R-$LV/summary.json'))['metrics'];print(int(m.get('isolation_leak',{}).get('values',{}).get('count',0)), round(100*m['http_req_failed']['values']['rate'],2))" 2>/dev/null || echo "? ?")
    log "$S r$R $LV leaks/failed% = $LEAK"
    # Stop everything only on a real leak or on errors above 2 % (the saturation stop is expected and recorded).
    if [ "${LEAK%% *}" != "0" ] || python3 -c "import sys; sys.exit(0 if float('${LEAK##* }') > 2 else 1)" 2>/dev/null; then log "$S r$R $LV ABORT (leak or errors) — stopping everything"; pkill -f "tsx src/index.ts"; exit 3; fi
    sleep 60
  done
  pkill -f "tsx src/index.ts"
}
for S in ${PASS1:-A B C D}; do run_scenario $S 1 40 100 250; done
for S in ${PASS2:-D C B A}; do run_scenario $S 2 40 100; done
log "ALL DONE"
