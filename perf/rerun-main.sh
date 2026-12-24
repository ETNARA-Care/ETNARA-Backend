#!/bin/bash
# Repeat main at 40 and 100 with the corrected sampler (fresh DB, same seed), as "main-r".
cd /home/claude/etnara-backend
read RT UP < /home/claude/perf-lab/.secrets; export LAB_RUNTIME_PW=$RT
log(){ echo "$(date -u +%T) $*" >> perf/out/run-all.log; }
pkill -f "tsx src/index.ts"; sleep 2
/home/claude/perf-lab/setup-db.sh /home/claude/etnara-backend perf_main >> perf/out/run-all.log 2>&1
psql -h localhost -U postgres -d perf_main -qc "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
ETNARA_DISPOSABLE_DB=true DATABASE_URL=postgres://postgres@localhost:5432/perf_main LAB_USER_PW=$UP npx tsx perf/seedSynthetic.ts > perf/out/users-perf_main.json 2>>perf/out/run-all.log
(/home/claude/perf-lab/run-server.sh /home/claude/etnara-backend perf_main 4001 > perf/out/server-main-r.log 2>&1 &); sleep 15
for L in 40 100; do log "main-r $L start"; perf/run-level.sh main-r 4001 perf_main perf/out/users-perf_main.json $L >/dev/null; log "main-r $L done $(cat perf/out/main-r-$L/k6_exit)"; sleep 60; done
pkill -f "tsx src/index.ts"; log "RERUN DONE"
