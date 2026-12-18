#!/usr/bin/env python3
"""perf/sampler.py <out.csv> <db> [interval_s]: every interval, CPU% and memory of the backend (node), Postgres and k6,
whole-machine CPU, and the app_runtime connections in pg_stat_activity (by state, and how many wait on a lock).
Local lab only. Stops on SIGTERM."""
import csv, os, signal, subprocess, sys, time
out, db = sys.argv[1], sys.argv[2]
iv = float(sys.argv[3]) if len(sys.argv) > 3 else 5
HZ = os.sysconf("SC_CLK_TCK"); PAGE = os.sysconf("SC_PAGE_SIZE")
stop = False
signal.signal(signal.SIGTERM, lambda *a: globals().__setitem__("stop", True))

def procs():
    groups = {"backend": [], "postgres": [], "k6": []}
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            cmd = open(f"/proc/{pid}/cmdline", "rb").read().replace(b"\0", b" ").decode(errors="ignore")
        except OSError: continue
        if "src/index.ts" in cmd and "node" in cmd: groups["backend"].append(pid)
        elif cmd.startswith("postgres") or "/postgres " in cmd or "bin/postgres" in cmd: groups["postgres"].append(pid)
        elif cmd.startswith("k6 ") or "/k6 " in cmd: groups["k6"].append(pid)
    return groups

def ticks_rss(pids):
    """Per-process CPU ticks (dict, so exited pool connections do not subtract) and summed RSS."""
    t = {}; r = 0
    for pid in pids:
        try:
            f = open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()
            t[pid] = int(f[11]) + int(f[12]); r += int(f[21]) * PAGE
        except (OSError, IndexError): pass
    return t, r

def cpu_total():
    f = list(map(int, open("/proc/stat").readline().split()[1:]))
    return sum(f), f[3] + f[4]

def db_stats():  # active, idle, idle in tx, waiting on a lock, total, active and waiting on anything but the client
    q = ("select count(*) filter (where state='active'), count(*) filter (where state='idle'), "
         "count(*) filter (where state like 'idle in transaction%'), count(*) filter (where wait_event_type='Lock'), count(*), "
         "count(*) filter (where state='active' and wait_event_type is not null and wait_event_type <> 'Client') "
         f"from pg_stat_activity where usename='app_runtime' and datname='{db}'")
    try:
        return subprocess.run(["psql", "-h", "localhost", "-U", "postgres", "-d", db, "-Atc", q], capture_output=True, text=True, timeout=4).stdout.strip().split("|")
    except Exception: return ["", "", "", "", "", ""]

with open(out, "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(["ts", "cpu_machine_pct", "cpu_backend_pct", "rss_backend_mb", "cpu_postgres_pct", "rss_postgres_mb", "cpu_k6_pct", "rss_k6_mb",
                "db_active", "db_idle", "db_idle_in_tx", "db_lock_waits", "db_total", "db_waiting"])
    prev = None
    while not stop:
        g = procs(); now = time.time(); tot, idle = cpu_total()
        cur = {k: ticks_rss(v) for k, v in g.items()}
        if prev:
            dt = now - prev[0]
            # CPU used in the window: per pid, now minus before (a pid new in the window counts from 0 at its start).
            def pct(k):
                before = prev[1][k][0]
                return round(100 * sum(v - before.get(p, 0) for p, v in cur[k][0].items()) / HZ / dt, 1)
            mach = round(100 * (1 - (idle - prev[3]) / max(1, tot - prev[2])), 1)
            w.writerow([round(now), mach, pct("backend"), cur["backend"][1] >> 20, pct("postgres"), cur["postgres"][1] >> 20, pct("k6"), cur["k6"][1] >> 20, *db_stats()])
            fh.flush()
        prev = (now, cur, tot, idle)
        time.sleep(iv)
