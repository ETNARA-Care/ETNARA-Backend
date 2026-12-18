#!/usr/bin/env python3
"""perf/rls/profile_routes.py <base_url> <db> <users.json> <out.json>: calls each journey route once as a representative
user (cold cache warmed by one previous call) and records, per route, the calls to each app_* function
(pg_stat_user_functions delta) and the response time. Local lab only."""
import json, os, subprocess, sys, time, urllib.request
B, DB, USERS, OUT = sys.argv[1:5]
assert B.startswith("http://127.0.0.1"), "local only"
pw = open("/home/claude/perf-lab/.secrets").read().split()[1]
d = json.load(open(USERS)); ag = d["agencies"][0]; o = ag["organizationId"]
def req(m, p, tok=None, body=None):
    h = {"Content-Type": "application/json", **({"Authorization": "Bearer " + tok} if tok else {})}
    r = urllib.request.Request(B + p, method=m, headers=h, data=json.dumps(body).encode() if body is not None else None)
    t = time.time()
    try:
        with urllib.request.urlopen(r) as x: x.read(); s = x.status
    except urllib.error.HTTPError as e: s = e.code
    return s, round((time.time() - t) * 1000)
def login(e):
    r = urllib.request.Request(B + "/auth/login", method="POST", headers={"Content-Type": "application/json"}, data=json.dumps({"email": e, "password": pw}).encode())
    return json.loads(urllib.request.urlopen(r).read())["token"]
def funcs():
    q = "select funcname||'='||calls from pg_stat_user_functions where funcname like 'app\\_%'"
    out = subprocess.run(["psql", "-h", "localhost", "-U", "postgres", "-d", DB, "-Atc", q], capture_output=True, text=True).stdout.split()
    return {k: int(v) for k, v in (x.split("=") for x in out)}
c, f, a = ag["caregivers"][0], ag["families"][0], ag["admins"][0]
routes = [
  ("caregiver", c, "GET", "/me"), ("caregiver", c, "GET", f"/organizations/{o}/me/shifts"),
  ("caregiver", c, "GET", f"/organizations/{o}/shifts/{c['shiftId']}"), ("caregiver", c, "GET", f"/organizations/{o}/shifts/{c['shiftId']}/care-events"),
  ("caregiver", c, "GET", f"/organizations/{o}/caregiver-conversations"), ("caregiver", c, "GET", "/me/notifications"),
  ("family", f, "GET", "/me/care-recipients"), ("family", f, "GET", f"/organizations/{o}/care-recipients/{f['recipientId']}/timeline"),
  ("family", f, "GET", f"/organizations/{o}/care-recipients/{f['recipientId']}/family-shifts"), ("family", f, "GET", f"/organizations/{o}/conversations"),
  ("family", f, "GET", f"/organizations/{o}/conversations/{f['threadId']}/messages"),
  ("admin", a, "GET", f"/organizations/{o}/operations/center"), ("admin", a, "GET", f"/organizations/{o}/care-recipients"),
  ("admin", a, "GET", f"/organizations/{o}/shifts"), ("admin", a, "GET", f"/organizations/{o}/incidents"),
  ("admin", a, "GET", f"/organizations/{o}/observations"), ("admin", a, "GET", f"/organizations/{o}/workers"), ("admin", a, "GET", f"/organizations/{o}/conversations"),
]
tokens = {}; res = []
for role, u, m, p in routes:
    tok = tokens.setdefault(u["email"], login(u["email"]))
    req(m, p, tok); time.sleep(11)                # warm-up; per-function stats flush up to ~10 s after idle
    before = funcs(); s, ms = req(m, p, tok); time.sleep(11); after = funcs()
    times = [ms] + [req(m, p, tok)[1] for _ in range(int(os.environ.get("REPS", "1")) - 1)]
    delta = {k: after.get(k, 0) - before.get(k, 0) for k in after if after.get(k, 0) - before.get(k, 0) > 0}
    name = p.replace(o, ":org").replace(c["shiftId"], ":shift").replace(f["recipientId"], ":rcp").replace(f["threadId"], ":thread")
    res.append({"role": role, "route": f"{m} {name}", "status": s, "ms": ms, "times": times, "median": sorted(times)[len(times)//2], "calls": dict(sorted(delta.items(), key=lambda kv: -kv[1]))})
    top = ", ".join(f"{k}={v}" for k, v in list(res[-1]["calls"].items())[:4])
    print(f"{role:9} {s} {sorted(times)[len(times)//2]:5}ms {name[:60]:60} {top}")
json.dump(res, open(OUT, "w"), indent=1)
