#!/bin/bash
# Resume after the environment restart (18-dic ~16:06 UTC): C r1 had finished 40 and 100; its database (scen_c, with the
# data of those levels) survived. Run C r1 250 on it, then D (pass 1) and the repetition pass.
cd /home/claude/wt-perf
O=perf/out/scen; L=$O/run.log; log(){ echo "$(date -u +%T) $*" >> $L; }
log "RESUME after environment restart: C r1 250 on the same scen_c database"
(/home/claude/perf-lab/run-server.sh /home/claude/wt-shifts scen_c 4040 > $O/server-C-r1-resume.log 2>&1 &); sleep 20
log "C r1 server $(curl -s localhost:4040/health) code $(git -C /home/claude/wt-shifts rev-parse --short HEAD) paginated=1"
log "C r1 250 start"; PAGINATED=1 perf/run-level.sh scen/C-r1 4040 scen_c $O/users-C.json 250 >/dev/null
log "C r1 250 done $(cat $O/C-r1-250/k6_exit) $( [ -f $O/C-r1-250/STOPPED ] && echo STOPPED-saturation )"
log "C r1 250 leaks/failed% = $(python3 -c "import json;m=json.load(open('$O/C-r1-250/summary.json'))['metrics'];print(int(m.get('isolation_leak',{}).get('values',{}).get('count',0)), round(100*m['http_req_failed']['values']['rate'],2))")"
pkill -f "tsx src/index.ts"; sleep 60
PASS1="D" perf/run-scenarios.sh
