BASE = "http://127.0.0.1:4061"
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

def start(p):
    br = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True)
    ctx = br.new_context(viewport={"width": 1400, "height": 1000}); ctx.add_init_script(HOOK); page = ctx.new_page()
    rules([]); page.goto(BASE + "/login")
    page.fill('input[name="identifier"]', "multiadmin@lab.invalid"); page.fill('input[name="password"]', PW); page.click('button[type="submit"]')
    page.get_by_text("Agencia Lab 01", exact=True).wait_for(timeout=20000); page.get_by_role("button", name="Entrar").nth(0).click()
    page.wait_for_url(re.compile(r"/agency"), timeout=20000); page.locator('a[href="/agency/shifts"]').first.click()
    page.wait_for_url(re.compile(r"/agency/shifts$"), timeout=20000); return page, br
def uniq(page):
    t = page.locator('[role="link"]').all_inner_texts(); return len(t) == len(set(t))
def settle(page, tag):
    t = time.time()
    while time.time() - t < 30:
        r = rows(page)
        if len(r) >= 50 and set(r) == {tag}: time.sleep(1); return
        time.sleep(0.2)
