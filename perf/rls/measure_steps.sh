#!/bin/bash
# perf/rls/measure_steps.sh: for state 0 (main) and cumulative steps 1..4, clone perf_prof, apply step SQL, then
# (a) time every route REPS=7 times with helper call counts, (b) log every plan (auto_explain, separate pass).
cd /home/claude/wt-perf
O=perf/out/rls; RS=/home/claude/perf-lab/run-server.sh
for n in 0 1 2 3 4; do
  DB=perf_s$n
  pkill -f "tsx src/index.ts"; sleep 1
  psql -h localhost -U postgres -qc "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB TEMPLATE perf_prof"
  [ $n -gt 0 ] && psql -h localhost -U postgres -d $DB -v ON_ERROR_STOP=1 -q -f $O/step-$n.sql > /dev/null
  ($RS /home/claude/wt-perf $DB 4010 > $O/server-s$n.log 2>&1 &); sleep 15
  REPS=7 python3 perf/rls/profile_routes.py http://127.0.0.1:4010 $DB perf/out/users-perf_prof.json $O/timing-s$n.json > $O/timing-s$n.txt
  pkill -f "tsx src/index.ts"; sleep 1
  psql -h localhost -U postgres -qc "ALTER DATABASE $DB SET auto_explain.log_min_duration = 0" -c "ALTER DATABASE $DB SET auto_explain.log_analyze = on" -c "ALTER DATABASE $DB SET auto_explain.log_format = 'json'" -c "ALTER DATABASE $DB SET auto_explain.log_buffers = on"
  ($RS /home/claude/wt-perf $DB 4010 > /dev/null 2>&1 &); sleep 15
  L=$(wc -l < /tmp/pg.log)
  python3 perf/rls/profile_routes.py http://127.0.0.1:4010 $DB perf/out/users-perf_prof.json $O/plancalls-s$n.json > /dev/null
  tail -n +$((L+1)) /tmp/pg.log > $O/plans-s$n.log
  python3 perf/rls/plan_rows.py $O/plans-s$n.log $O/plan-rows-s$n.json > /dev/null
  pkill -f "tsx src/index.ts"; sleep 1
  echo "state $n done"
done
