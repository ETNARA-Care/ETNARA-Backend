#!/usr/bin/env python3
"""perf/rls/plan_rows.py <auto_explain json log> <out.json>: for every scan node whose Filter calls a zero-argument
app_* helper, adds up the rows that went through that filter ((rows + rows removed) × loops) per table and per helper.
That number is how many times the policy re-evaluated helpers that cannot depend on the row."""
import json, re, sys, collections
txt = open(sys.argv[1]).read()
blocks = re.split(r"\n(?=\d{4}-\d\d-\d\d [\d:.]+ \w+ \[\d+\] LOG:)", txt)
per_table = collections.Counter(); per_helper = collections.Counter(); per_table_helpers = collections.defaultdict(collections.Counter)
plans = 0
H = re.compile(r"\b(app_[a-z_]+)\(\)")
def walk(n):
    rel = n.get("Relation Name"); f = (n.get("Filter") or "") + " " + (n.get("Join Filter") or "")
    if rel:
        hs = H.findall(f)
        if hs:
            evals = (n.get("Actual Rows", 0) + n.get("Rows Removed by Filter", 0)) * n.get("Actual Loops", 1)
            per_table[rel] += evals
            for h in set(hs):
                per_helper[h] += evals; per_table_helpers[rel][h] += evals
    for c in n.get("Plans", []): walk(c)
for b in blocks:
    if "plan:" not in b: continue
    j = b[b.index("{"):] if "{" in b else None
    if not j: continue
    try: p = json.loads(j)
    except Exception: continue
    plans += 1; walk(p["Plan"])
out = {"plans": plans, "rows_through_policy_filters_by_table": per_table.most_common(), "by_helper": per_helper.most_common(),
       "by_table_helper": {t: c.most_common() for t, c in per_table_helpers.items()}}
json.dump(out, open(sys.argv[2], "w"), indent=1)
print("plans", plans)
for t, n in per_table.most_common(25): print(f"{n:8} {t:40} {', '.join(h for h,_ in per_table_helpers[t].most_common())}")
