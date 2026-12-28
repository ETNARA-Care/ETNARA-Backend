#!/usr/bin/env python3
"""perf/routes.py <level>: markdown table of per-route median / p95 (ms), main vs #357."""
import json, sys
L = sys.argv[1]; dirs = {"main": f"perf/out/{sys.argv[2] if len(sys.argv)>2 else 'main'}-{L}", "#357": f"perf/out/pr357-{L}"}
data = {k: json.load(open(f"{d}/summary.json"))["metrics"] for k, d in dirs.items()}
names = [k[23:-1] for k in data["main"] if k.startswith("http_req_duration{name:") and data["main"][k]["values"]["count"] > 0]
names.sort(key=lambda n: -data["main"][f"http_req_duration{{name:{n}}}"]["values"]["p(95)"])
print("| Ruta | n | main mediana | main p95 | #357 mediana | #357 p95 |"); print("|---|---|---|---|---|---|")
for n in names:
    a = data["main"][f"http_req_duration{{name:{n}}}"]["values"]; b = data["#357"].get(f"http_req_duration{{name:{n}}}", {}).get("values", {})
    print(f"| {n} | {a['count']:.0f} | {a['med']:.0f} | {a['p(95)']:.0f} | {b.get('med',0):.0f} | {b.get('p(95)',0):.0f} |")
