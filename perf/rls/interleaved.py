#!/usr/bin/env python3
"""perf/rls/interleaved.py <users.json> <rounds> <out.json> <port0> <port1> ...: paired benchmark. One server per state
(same data), each route called once per state per round, states in rotating order, sequential (no concurrency).
Reports per route and state: median, p90, mean (ms) and the median of the per-round difference vs state 0."""
import json, statistics as st, sys, time, urllib.request
USERS, ROUNDS, OUT, ports = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4:]
pw = open("/home/claude/perf-lab/.secrets").read().split()[1]
d = json.load(open(USERS)); ag = d["agencies"][0]; o = ag["organizationId"]
c, f, a = ag["caregivers"][0], ag["families"][0], ag["admins"][0]
routes = [(c, f"/organizations/{o}/me/shifts"), (c, f"/organizations/{o}/shifts/{c['shiftId']}"), (c, f"/organizations/{o}/shifts/{c['shiftId']}/care-events"),
          (f, "/me/care-recipients"), (f, f"/organizations/{o}/care-recipients/{f['recipientId']}/timeline"), (f, f"/organizations/{o}/care-recipients/{f['recipientId']}/family-shifts"),
          (f, f"/organizations/{o}/conversations"), (f, f"/organizations/{o}/conversations/{f['threadId']}/messages"),
          (a, f"/organizations/{o}/operations/center"), (a, f"/organizations/{o}/care-recipients"), (a, f"/organizations/{o}/shifts"), (a, f"/organizations/{o}/workers"), (a, f"/organizations/{o}/conversations")]
def login(port, e):
    r = urllib.request.Request(f"http://127.0.0.1:{port}/auth/login", method="POST", headers={"Content-Type": "application/json"}, data=json.dumps({"email": e, "password": pw}).encode())
    return json.loads(urllib.request.urlopen(r).read())["token"]
tok = {(p, u["email"]): login(p, u["email"]) for p in ports for u in (c, f, a)}
def get(p, u, path):
    r = urllib.request.Request(f"http://127.0.0.1:{p}{path}", headers={"Authorization": "Bearer " + tok[(p, u["email"])]})
    t = time.perf_counter(); body = urllib.request.urlopen(r).read(); return (time.perf_counter() - t) * 1000, len(body)
res = {}
for u, path in routes:
    name = path.replace(o, ":org").replace(c["shiftId"], ":shift").replace(f["recipientId"], ":rcp").replace(f["threadId"], ":thread")
    for p in ports: get(p, u, path)  # warm-up
    times = {p: [] for p in ports}; sizes = {}
    for r in range(ROUNDS):
        order = ports[r % len(ports):] + ports[:r % len(ports)]
        for p in order:
            ms, n = get(p, u, path); times[p].append(ms); sizes.setdefault(p, n)
    base = times[ports[0]]
    res[name] = {f"s{i}": {"median": round(st.median(times[p]), 1), "p90": round(sorted(times[p])[int(0.9 * ROUNDS) - 1], 1), "mean": round(st.mean(times[p]), 1),
                           "paired_median_diff_vs_s0": round(st.median([x - y for x, y in zip(times[p], base)]), 1), "bytes": sizes[p]} for i, p in enumerate(ports)}
    print(f"{name[:52]:52} " + " ".join(f"s{i}={res[name][f's{i}']['median']:7.1f}" for i in range(len(ports))) + "  bytes same=" + str(len(set(sizes.values())) == 1))
json.dump(res, open(OUT, "w"), indent=1)
