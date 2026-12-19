#!/usr/bin/env python3
"""O-5 functional test (dictamen DUET 18-dic) in a real browser (Chrome, Playwright), local lab only.
Usage: python3 o5_functional.py <label> → results/<label>.json. Rules for delayed responses go to rules.json (proxy)."""
import json, re, sys, time
from playwright.sync_api import sync_playwright
LABEL = sys.argv[1]; BASE = "http://127.0.0.1:4061"
ORG = json.load(open("orgs.json")); PW = open("/home/claude/perf-lab/.secrets").read().split()[1]
HOOK = """
window.__roots = new Set();
window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map(), supportsFiber: true, isDisabled: false,
  inject(r) { const id = this.renderers.size + 1; this.renderers.set(id, r); return id; },
  onCommitFiberRoot(id, root) { window.__roots.add(root); }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {} };
window.__auth = () => { for (const root of window.__roots) { const st = [root.current]; while (st.length) { const f = st.pop();
  const v = f.memoizedProps && f.memoizedProps.value;
  if (v && typeof v.setActiveOrganization === 'function' && Array.isArray(v.organizations)) return v;
  if (f.child) st.push(f.child); if (f.sibling) st.push(f.sibling); } } return null; };
"""
def rules(r): json.dump(r, open("rules.json", "w"))
def rows(page):
    texts = page.locator('[role="link"]').all_inner_texts()
    tags = [m.group(1) for t in texts for m in [re.search(r"Residente (\d\d)-\d\d", t)] if m]
    return tags
def uniq(page):
    t = page.locator('[role="link"]').all_inner_texts(); return len(t) == len(set(t))
def wait_rows(page, agency, n, timeout=20):
    t = time.time()
    while time.time() - t < timeout:
        r = rows(page)
        if len(r) >= n and all(x == agency for x in r): return r
        time.sleep(0.25)
    return rows(page)
def switch_inplace(page, org):
    page.evaluate("id => window.__auth().setActiveOrganization(id)", org)
def active_org(page):
    return page.evaluate("() => window.__auth()?.activeOrganization?.id ?? null")
def button_state(page):
    b = page.locator('[data-testid="shifts-load-more"]')
    return {"visible": b.count() > 0 and b.is_visible(), "disabled": b.count() > 0 and (b.is_disabled() or b.get_attribute("aria-busy") == "true")}
results = []
def check(name, ok, detail): results.append({"scenario": name, "pass": bool(ok), "detail": detail}); print(("PASS " if ok else "FAIL ") + name + " — " + json.dumps(detail))
def choose(page, name):
    # The choice lives only in memory (no reload): click «Entrar» in that organization's card.
    page.get_by_text(name, exact=True).wait_for(timeout=20000)
    i = 0 if name.endswith("01") else 1
    page.get_by_role("button", name="Entrar").nth(i).click()
    page.wait_for_url(re.compile(r"/agency"), timeout=20000)
def goto_shifts(page):
    # In-app navigation (a full page load would lose the organization choice).
    page.locator('a[href="/agency/shifts"]').first.click()
    page.wait_for_url(re.compile(r"/agency/shifts$"), timeout=20000)
try:
  with sync_playwright() as p:
      br = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
      ctx = br.new_context(viewport={"width": 1400, "height": 1000}); ctx.add_init_script(HOOK)
      page = ctx.new_page()
      rules([])
      page.goto(BASE + "/login")
      page.fill('input[name="identifier"]', "multiadmin@lab.invalid"); page.fill('input[name="password"]', PW)
      page.click('button[type="submit"]')
      choose(page, "Agencia Lab 01"); goto_shifts(page)
      r = wait_rows(page, "01", 50); check("setup: A first page", len(r) == 50 and set(r) == {"01"}, {"rows": len(r), "agencies": sorted(set(r))})

      # S1 — in place, delayed «Cargar más» of A, switch to B
      rules([{"contains": "cursor=", "ms": 5000}])
      page.click('[data-testid="shifts-load-more"]'); time.sleep(0.3)
      switch_inplace(page, ORG["B"])
      r = wait_rows(page, "02", 50); time.sleep(6.5)   # A's delayed page arrives now
      r = rows(page); st = button_state(page)
      check("S1 in-place: delayed load-more of A after switching to B", len(r) == 50 and set(r) == {"02"} and active_org(page) == ORG["B"] and st["visible"] and not st["disabled"],
            {"rows": len(r), "agencies": sorted(set(r)), "button": st})
      rules([]); page.click('[data-testid="shifts-load-more"]'); r = wait_rows(page, "02", 100); time.sleep(1); r = rows(page)
      check("S1b next «Cargar más» in B brings only B, no duplicates", len(r) == 100 and set(r) == {"02"} and uniq(page), {"rows": len(r), "agencies": sorted(set(r)), "unique": uniq(page)})

      # S2 — in place, A's first page delayed; switch to A then back to B before it arrives
      rules([{"contains": f"/organizations/{ORG['A']}/shifts", "ms": 5000}])
      switch_inplace(page, ORG["A"]); time.sleep(0.5); switch_inplace(page, ORG["B"])
      r = wait_rows(page, "02", 50); time.sleep(6.5); r = rows(page)
      check("S2 in-place: A's delayed first page after returning to B", len(r) == 50 and set(r) == {"02"} and active_org(page) == ORG["B"], {"rows": len(r), "agencies": sorted(set(r))})

      # S3 — rapid ping-pong with random 0–3 s delays on every shift request, repeated.
      #  S3a: each switch awaited (like the UI, which waits for the switch before navigating), 250 ms apart.
      #  S3b: switches fired without waiting (stress). Pass = list consistent with the organization the app shows as active.
      for mode in ("a", "b"):
          for k in range(5):
              rules([{"contains": "/shifts?", "random_ms": [0, 3000]}])
              for org in (ORG["A"], ORG["B"], ORG["A"], ORG["B"]):
                  if mode == "a": page.evaluate("id => window.__auth().setActiveOrganization(id)", org)
                  else: switch_inplace(page, org)
                  time.sleep(0.25)
              time.sleep(8); r = rows(page); act = active_org(page); shown = "02" if act == ORG["B"] else "01"
              ok = len(r) == 50 and set(r) == {shown} and uniq(page)
              check(f"S3{mode}#{k+1} ping-pong A→B→A→B", ok and (mode == "b" or act == ORG["B"]),
                    {"rows": len(r), "agencies": sorted(set(r)), "active": "B" if act == ORG["B"] else "A", "unique": uniq(page)})
      # S4 — real UI flow: «Cargar más» in A delayed, then switch through the selector and come back to Turnos
      rules([]); page.evaluate("id => window.__auth().setActiveOrganization(id)", ORG["A"]); wait_rows(page, "01", 50); time.sleep(1)
      if page.locator('[data-testid="shifts-load-more"]').count() == 0:
          check("S4 UI flow (selector + menu) with delayed load-more of A", False, {"note": "no «Cargar más» button: the list from the previous scenarios did not reset"}); raise SystemExit
      rules([{"contains": "cursor=", "ms": 5000}])
      page.click('[data-testid="shifts-load-more"]'); time.sleep(0.3)
      page.locator('a[href="/select-organization"]').first.click()
      choose(page, "Agencia Lab 02"); goto_shifts(page)
      r = wait_rows(page, "02", 50); time.sleep(6.5); r = rows(page)
      check("S4 UI flow (selector + menu) with delayed load-more of A", len(r) == 50 and set(r) == {"02"}, {"rows": len(r), "agencies": sorted(set(r))})
      page.screenshot(path=f"results/{LABEL}-final.png")
      br.close()
except SystemExit:
  pass
rules([])
json.dump(results, open(f"results/{LABEL}.json", "w"), indent=1)
print(f"{sum(r['pass'] for r in results)}/{len(results)} passed")
