#!/bin/bash
# perf/run-level.sh <label> <port> <db> <users.json> <level> [SHORT]: one load level against an already running local
# backend; writes everything under perf/out/<label>-<level>/. Local lab only.
set -u
LABEL=$1 PORT=$2 DB=$3 USERS=$4 LEVEL=$5 SHORT=${6:-}
OUT=perf/out/$LABEL-$LEVEL; mkdir -p $OUT
read RT UP < /home/claude/perf-lab/.secrets
P="psql -h localhost -U postgres -d $DB -Atq"
$P -c "select pg_stat_statements_reset()" >/dev/null
$P -c "select pg_stat_reset()" >/dev/null   # per-database counters, incl. pg_stat_user_functions (RLS helper calls)
LOGSTART=$(wc -l < /tmp/pg.log)
python3 perf/sampler.py $OUT/resources.csv $DB 5 & SAMP=$!
date -u +%FT%TZ > $OUT/started
# Saturation rule (same for every scenario and level): at 96 samples (8 min), if the machine CPU was >= 98 % in at
# least half of them, stop k6 cleanly (SIGINT keeps its summary) and record why in STOPPED.
( while sleep 10; do
    n=$(($(wc -l < $OUT/resources.csv 2>/dev/null || echo 1)-1))
    [ "$n" -ge 96 ] || continue
    hot=$(awk -F, 'NR>1 && NR<=97 && $2>=98{c++} END{print c+0}' $OUT/resources.csv)
    if [ "$hot" -ge 48 ]; then echo "stopped $(date -u +%T): sustained saturation, machine CPU >= 98 % in $hot of the first 96 samples" > $OUT/STOPPED; pkill -INT -x k6; fi
    break
  done ) & WATCH=$!
K6_NO_USAGE_REPORT=true k6 run --no-usage-report --quiet --no-color --local-ips 127.0.0.2-127.0.0.51 -e BASE_URL=http://127.0.0.1:$PORT -e USERS=$(realpath $USERS) \
  -e LAB_USER_PW=$UP -e LEVEL=$LEVEL ${SHORT:+-e SHORT=1} ${PAGINATED:+-e PAGINATED=1} -e SUMMARY=$(realpath $OUT)/summary.json perf/k6/journeys.js > $OUT/k6.txt 2>&1
echo "k6_exit=$?" > $OUT/k6_exit
kill $WATCH 2>/dev/null
date -u +%FT%TZ > $OUT/ended
kill $SAMP; wait $SAMP 2>/dev/null
$P -F $'\t' -c "select round(mean_exec_time::numeric,1) mean_ms, round(max_exec_time::numeric,1) max_ms, calls, left(regexp_replace(query,'\s+',' ','g'),220)
  from pg_stat_statements where dbid=(select oid from pg_database where datname='$DB') and calls>0 order by mean_exec_time desc limit 15" > $OUT/slowest_mean.tsv
$P -F $'\t' -c "select round(total_exec_time::numeric) total_ms, calls, round(mean_exec_time::numeric,2) mean_ms, left(regexp_replace(query,'\s+',' ','g'),220)
  from pg_stat_statements where dbid=(select oid from pg_database where datname='$DB') order by total_exec_time desc limit 15" > $OUT/top_total.tsv
sleep 12   # pending per-function stats are flushed up to ~10 s after a connection goes idle
$P -F $'\t' -c "select funcname, calls, round(total_time::numeric) total_ms, round(self_time::numeric) self_ms from pg_stat_user_functions where funcname like 'app\\_%' order by calls desc" > $OUT/function_calls.tsv
tail -n +$((LOGSTART+1)) /tmp/pg.log | grep -E "duration: [0-9]+|ERROR|deadlock|lock" | cut -c1-400 > $OUT/pg_log_slow_errors.txt
cat $OUT/k6_exit
