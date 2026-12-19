#!/usr/bin/env python3
"""O-5: rapid in-place switching A→B→A→B with random delays; samples the screen every 100 ms for 40 s.
Records: (1) any moment showing shifts of an organization other than the active one, (2) time until the list shows B."""
import json, re, sys, time
from playwright.sync_api import sync_playwright
exec(open("o5_common.py").read())
LABEL, N = sys.argv[1], int(sys.argv[2]); RULE = sys.argv[3] if len(sys.argv) > 3 else "/shifts"; LIMIT = int(sys.argv[4]) if len(sys.argv) > 4 else 40
out = []
with sync_playwright() as p:
    page, br = start(p)
    for k in range(N):
        rules([]); page.evaluate("id => window.__auth().setActiveOrganization(id)", ORG["B"]); settle(page, "02")
        rules([{"contains": RULE, "random_ms": [0, 3000]}])
        t0 = time.time(); seq = []
        for org in (ORG["A"], ORG["B"], ORG["A"]):
            page.evaluate("id => { window.__auth().setActiveOrganization(id); }", org); time.sleep(0.25)
        # The last switch (to B) is awaited, so timing starts once the app shows B as active.
        page.evaluate("id => window.__auth().setActiveOrganization(id)", ORG["B"]); time.sleep(0.3)
        mism, conv = [], None
        while time.time() - t0 < LIMIT:
            r = rows(page); act = "02" if active_org(page) == ORG["B"] else "01"; tags = sorted(set(r))
            if tags and tags != [act]: mism.append(round(time.time() - t0, 1))
            if conv is None and act == "02" and len(r) == 50 and tags == ["02"]: conv = round(time.time() - t0, 1)
            if conv is not None and time.time() - t0 > conv + 25: break
            time.sleep(0.1)
        rec = {"iter": k + 1, "converged_s": conv, "foreign_rows_seen_at_s": mism[:3], "foreign_samples": len(mism), "final_rows": len(rows(page)), "final_active": "B" if active_org(page) == ORG["B"] else "A", "body": page.inner_text("main")[:160].replace("\n", " | ") if page.locator("main").count() else "", "final_tags": sorted(set(rows(page))), "unique": uniq(page)}
        out.append(rec); print(json.dumps(rec))
    br.close()
rules([]); json.dump(out, open(f"results/{LABEL}-trace.json", "w"), indent=1)
