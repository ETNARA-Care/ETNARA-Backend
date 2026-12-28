#!/usr/bin/env python3
"""perf/report.py <dir>...: one-line-per-level summary from k6 summary.json + resources.csv."""
import csv, json, sys, statistics as st
def q(vals, p):
    v = sorted(vals); return v[min(len(v) - 1, int(p * len(v)))] if v else 0
for d in sys.argv[1:]:
    try: m = json.load(open(f"{d}/summary.json"))["metrics"]
    except Exception as e: print(d, "no summary", e); continue
    g = lambda k, s: m.get(k, {}).get("values", {}).get(s, 0)
    rows = list(csv.DictReader(open(f"{d}/resources.csv")))
    col = lambda c: [float(r[c]) for r in rows if r[c] not in ("", None)]
    print(f"== {d}")
    print(f"  reqs={g('http_reqs','count'):.0f} rps={g('http_reqs','rate'):.1f} failed={100*g('http_req_failed','rate'):.2f}% leaks={g('isolation_leak','count'):.0f} "
          f"probes_denied={g('cross_org_probe_denied','passes'):.0f}/{g('cross_org_probe_denied','passes')+g('cross_org_probe_denied','fails'):.0f} 429={g('unexpected_429','count'):.0f}")
    for k in ("read", "write"):
        n = f"http_req_duration{{kind:{k}}}"
        print(f"  {k:5} med={g(n,'med'):.0f} p95={g(n,'p(95)'):.0f} p99={g(n,'p(99)'):.0f} max={g(n,'max'):.0f} ms")
    print(f"  login med={g('login_duration','med'):.0f} p95={g('login_duration','p(95)'):.0f} ms")
    for c in ("cpu_machine_pct", "cpu_backend_pct", "cpu_postgres_pct", "cpu_k6_pct", "rss_backend_mb", "db_active", "db_total", "db_lock_waits"):
        v = col(c); print(f"  {c:17} mean={st.mean(v) if v else 0:6.1f} p95={q(v,.95):6.1f} max={max(v) if v else 0:6.1f}")
    rs = col("rss_backend_mb")
    if rs: print(f"  rss_backend first={rs[0]:.0f} last={rs[-1]:.0f} MB")
