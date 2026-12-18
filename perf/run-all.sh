#!/bin/bash
# perf/run-all.sh: fresh lab DBs, then each version at 40 → 100 → 250. Stops the sequence if a level aborts.
cd /home/claude/etnara-backend
read RT UP < /home/claude/perf-lab/.secrets; export LAB_RUNTIME_PW=$RT
log(){ echo "$(date -u +%T) $*" >> perf/out/run-all.log; }
for V in "main /home/claude/etnara-backend perf_main 4001" "pr357 /home/claude/wt-3bp perf_357 4002"; do
  set -- $V; LABEL=$1 REPO=$2 DB=$3 PORT=$4
  pkill -f "tsx src/index.ts"; sleep 2
  /home/claude/perf-lab/setup-db.sh $REPO $DB >> perf/out/run-all.log 2>&1
  psql -h localhost -U postgres -d $DB -qc "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
  ETNARA_DISPOSABLE_DB=true DATABASE_URL=postgres://postgres@localhost:5432/$DB LAB_USER_PW=$UP npx tsx perf/seedSynthetic.ts > perf/out/users-$DB.json 2>>perf/out/run-all.log
  (/home/claude/perf-lab/run-server.sh $REPO $DB $PORT > perf/out/server-$LABEL.log 2>&1 &); sleep 15
  log "$LABEL server $(curl -s localhost:$PORT/health) commit $(git -C $REPO rev-parse --short HEAD)"
  for L in 40 100 250; do
    log "$LABEL $L start"; perf/run-level.sh $LABEL $PORT $DB perf/out/users-$DB.json $L >/dev/null
    E=$(cat perf/out/$LABEL-$L/k6_exit); log "$LABEL $L done $E"
    if grep -q "aborted\|abortOnFail" perf/out/$LABEL-$L/k6.txt || [ "$E" = "k6_exit=108" ]; then log "$LABEL $L ABORTED — sequence stopped"; break; fi
    sleep 60
  done
done
pkill -f "tsx src/index.ts"; log "ALL DONE"
