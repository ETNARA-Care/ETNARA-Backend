#!/usr/bin/env python3
"""perf/rls/gen_policies.py <db> <steps.json> <outdir>: builds the per-policy rewrite for the selected tables.

For every SELECT/ALL policy on the tables of each step, wraps ONLY exact zero-argument calls of the allowed helpers
("fn()" → "(SELECT fn())"), applies it to a scratch copy of <db> to get Postgres' own deparsed text, and writes:
  policies.json         one record per policy: step, table, policy, cmd, permissive, roles, wrapped calls, original and
                        new USING / WITH CHECK (text + md5)
  helpers.json          properties of each helper used (args, volatility, set-returning, result, SECURITY DEFINER,
                        settings and tables it reads)
  step-<n>.sql          cumulative SQL for steps 1..n (measurement only)
  migration.sql / rollback.sql   guarded, one block per policy
Local lab tooling."""
import hashlib, json, re, subprocess, sys
DB, STEPS, OUT = sys.argv[1:4]
HELPERS = ["app_is_superadmin", "app_is_org_manager", "app_is_org_admin", "app_has_active_membership", "app_is_org_manager_definer",
           "app_profile_owner_worker_id", "app_family_only_member", "app_residential_family_only", "app_photo_is_manager",
           "app_smartmatch_is_active_worker", "app_can_review_shift_reports", "app_is_shift_report_admin", "app_is_any_establishment_admin"]
md5 = lambda s: hashlib.md5((s or "").encode()).hexdigest()
def psql(db, q, *args):
    r = subprocess.run(["psql", "-h", "localhost", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-At", "-F", "\x1f", "-R", "\x1e", "-c", q],
                       capture_output=True, text=True)
    if r.returncode: raise SystemExit(r.stderr)
    return [[f.rstrip("\n") for f in row.lstrip("\n").split("\x1f")] for row in r.stdout.split("\x1e") if row.strip()]
WRAP = {h: re.compile(r"(?<!SELECT )\b" + h + r"\(\)") for h in HELPERS}
def wrap(e):
    if not e: return e, {}
    n = {}
    for h, rx in WRAP.items():
        e, k = rx.subn(f"(SELECT {h}())", e)
        if k: n[h] = k
    return e, n
# Helpers whose call graph can RAISE are never wrapped: once-per-query evaluation could raise an error where the per-row
# evaluation, short-circuited by the other conditions, never ran it (found in the equivalence test: assignments
# residential_family_deny, 42501 RESIDENTIAL_ORG_NOT_VISIBLE). Only exact, side-effect-free equivalence is accepted.
RAISERS = {r[0] for r in psql(DB, """
  WITH RECURSIVE g(root, fn, depth) AS (
    SELECT p.proname::text, p.proname::text, 0 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = ANY(ARRAY[%s])
    UNION
    SELECT g.root, c.proname::text, g.depth + 1 FROM g JOIN pg_proc p ON p.proname = g.fn
      JOIN pg_proc c ON p.prosrc ~ ('\\m' || c.proname || '\\(') AND c.proname LIKE 'app\\_%%' AND c.proname <> p.proname WHERE g.depth < 8)
  SELECT g.root FROM g JOIN pg_proc p ON p.proname = g.fn GROUP BY g.root HAVING bool_or(p.prosrc ~* '\\mraise\\M')""" % ",".join(f"'{h}'" for h in HELPERS))}
HELPERS = [h for h in HELPERS if h not in RAISERS]
WRAP = {h: re.compile(r"(?<!SELECT )\b" + h + r"\(\)") for h in HELPERS}
print("excluded (can raise):", sorted(RAISERS))
steps = json.load(open(STEPS))
psql("postgres", "DROP DATABASE IF EXISTS rls_gen"); psql("postgres", f"CREATE DATABASE rls_gen TEMPLATE {DB}")
records = []
for i, step in enumerate(steps, 1):
    for t in step["tables"]:
        rows = psql("rls_gen", f"""SELECT p.polname, p.polcmd::text, p.polpermissive::text,
            array(SELECT rolname FROM pg_roles WHERE oid = ANY(p.polroles) ORDER BY 1)::text,
            coalesce(pg_get_expr(p.polqual,p.polrelid),''), coalesce(pg_get_expr(p.polwithcheck,p.polrelid),'')
            FROM pg_policy p WHERE p.polrelid = 'public.{t}'::regclass AND p.polcmd IN ('r','*') ORDER BY 1""")
        for name, cmd, perm, roles, q, c in rows:
            if f"{t}.{name}" in step.get("exclude", []): continue
            nq, wq = wrap(q); nc, wc = wrap(c)
            if not wq and not wc: continue
            if wq: psql("rls_gen", f'ALTER POLICY "{name}" ON public.{t} USING ({nq})')
            if wc: psql("rls_gen", f'ALTER POLICY "{name}" ON public.{t} WITH CHECK ({nc})')
            dq, dc = psql("rls_gen", f"""SELECT coalesce(pg_get_expr(polqual,polrelid),''), coalesce(pg_get_expr(polwithcheck,polrelid),'')
                                          FROM pg_policy WHERE polrelid='public.{t}'::regclass AND polname='{name}'""")[0]
            calls = {h: wq.get(h, 0) + wc.get(h, 0) for h in set(wq) | set(wc)}
            records.append({"step": i, "table": t, "policy": name, "cmd": {"r": "SELECT", "*": "ALL"}[cmd], "permissive": perm == "true", "roles": roles,
                            "wrapped": calls, "using_before": q, "using_after": dq if wq else q, "check_before": c, "check_after": dc if wc else c,
                            "md5": {"using_before": md5(q), "using_after": md5(dq if wq else q), "check_before": md5(c), "check_after": md5(dc if wc else c)}})
used = sorted({h for r in records for h in r["wrapped"]})
helpers = []
for h in used:
    name, nargs, vol, retset, res, secdef, src = psql(DB, f"""SELECT p.proname, p.pronargs, p.provolatile, p.proretset::text, pg_get_function_result(p.oid), p.prosecdef::text, p.prosrc
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='{h}'""")[0]
    helpers.append({"name": name, "args": int(nargs), "volatility": {"s": "STABLE", "i": "IMMUTABLE", "v": "VOLATILE"}[vol], "set_returning": retset == "true",
                    "returns": res, "security_definer": secdef == "true",
                    "settings_read": sorted(set(re.findall(r"current_setting\('([a-z_.]+)'", src))),
                    "tables_read": sorted(set(re.findall(r"(?:FROM|JOIN)\s+(?:public\.)?([a-z_]+)", src, re.I)) - {"lateral"}),
                    "calls_other_functions": sorted(set(re.findall(r"\b(app_[a-z_]+)\(", src)) - {h}),
                    "references_row": False})
    assert int(nargs) == 0 and vol in "si" and retset == "false", h
json.dump(records, open(f"{OUT}/policies.json", "w"), indent=1, ensure_ascii=False)
json.dump(helpers, open(f"{OUT}/helpers.json", "w"), indent=1, ensure_ascii=False)
lit = lambda s: "'" + s.replace("'", "''") + "'"
def block(r, forward):
    t, p = r["table"], r["policy"]; m = r["md5"]
    if forward: fq, fc, tq, tc, fqm, fcm, tqm, tcm = r["using_before"], r["check_before"], r["using_after"], r["check_after"], m["using_before"], m["check_before"], m["using_after"], m["check_after"]
    else:       fq, fc, tq, tc, fqm, fcm, tqm, tcm = r["using_after"], r["check_after"], r["using_before"], r["check_before"], m["using_after"], m["check_after"], m["using_before"], m["check_before"]
    w = ", ".join(f"{h}()×{n}" for h, n in sorted(r["wrapped"].items()))
    one = lambda e: " ".join((e or "").split())   # comments only: one line
    fq_, fc_, tq_, tc_ = one(fq), one(fc), one(tq), one(tc)
    return "\n".join([
        f"-- {t} · {p} ({r['cmd']}, {'PERMISSIVE' if r['permissive'] else 'RESTRICTIVE'}, roles {r['roles']}): {w}",
        f"--   USING antes:   {fq_ or '(ninguno)'}",
        f"--   USING después: {tq_ or '(ninguno)'}",
        *( [f"--   WITH CHECK antes:   {fc_}", f"--   WITH CHECK después: {tc_}"] if fc != tc else [] ),
        f"SELECT pg_temp.rls220_set('public.{t}', {lit(p)}, {lit(fqm)}, {lit(fcm)}, {lit(tq) if tq != fq else 'NULL'}, {lit(tc) if tc != fc else 'NULL'}, {lit(tqm)}, {lit(tcm)});"])
GUARD = """-- Aplica un cambio a UNA política solo si está exactamente como se espera (md5 del texto de Postgres):
--   ya cambiada → no hace nada (idempotente); como la original → la cambia y comprueba el resultado; distinta → error.
CREATE OR REPLACE FUNCTION pg_temp.rls220_set(t regclass, p name, from_q text, from_c text, new_q text, new_c text, to_q text, to_c text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE q text; c text;
BEGIN
  SELECT md5(coalesce(pg_get_expr(polqual, polrelid), '')), md5(coalesce(pg_get_expr(polwithcheck, polrelid), ''))
    INTO q, c FROM pg_policy WHERE polrelid = t AND polname = p;
  IF NOT FOUND THEN RAISE EXCEPTION '220: falta la política % en %', p, t; END IF;
  IF q = to_q AND c = to_c THEN RETURN 'ya aplicada'; END IF;
  IF q <> from_q OR c <> from_c THEN
    RAISE EXCEPTION '220: la política % en % no es la esperada (USING %, CHECK %): no se modifica', p, t, q, c;
  END IF;
  IF new_q IS NOT NULL THEN EXECUTE format('ALTER POLICY %I ON %s USING (%s)', p, t, new_q); END IF;
  IF new_c IS NOT NULL THEN EXECUTE format('ALTER POLICY %I ON %s WITH CHECK (%s)', p, t, new_c); END IF;
  SELECT md5(coalesce(pg_get_expr(polqual, polrelid), '')), md5(coalesce(pg_get_expr(polwithcheck, polrelid), ''))
    INTO q, c FROM pg_policy WHERE polrelid = t AND polname = p;
  IF q <> to_q OR c <> to_c THEN RAISE EXCEPTION '220: el resultado de % en % no es el esperado', p, t; END IF;
  RETURN 'aplicada';
END $f$;
"""
for n in range(1, len(steps) + 1):
    open(f"{OUT}/step-{n}.sql", "w").write(GUARD + "\n\n".join(block(r, True) for r in records if r["step"] <= n) + "\n")
open(f"{OUT}/migration-body.sql", "w").write(GUARD + "\n" + "\n\n".join(block(r, True) for r in records) + "\n")
open(f"{OUT}/rollback-body.sql", "w").write(GUARD + "\n" + "\n\n".join(block(r, False) for r in reversed(records)) + "\n")
psql("postgres", "DROP DATABASE rls_gen")
print(len(records), "policies;", {i: sum(1 for r in records if r["step"] == i) for i in range(1, len(steps) + 1)}, "helpers:", used)
