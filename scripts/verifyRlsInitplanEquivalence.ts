/**
 * verifyRlsInitplanEquivalence — proves that migration 220 changes no permission.
 *
 * Usage (disposable local database already bootstrapped from this branch, so 220 is applied; optionally seeded):
 *   ETNARA_DISPOSABLE_DB=true DATABASE_URL=postgres://postgres@localhost:5432/rls_eq \
 *   RUNTIME_DATABASE_URL=postgres://app_runtime:...@localhost:5432/rls_eq npx tsx scripts/verifyRlsInitplanEquivalence.ts
 *
 * 1. Adds edge-case fixtures (below) with the superuser.
 * 2. Applies the 220 rollback → BEFORE state (the policies exactly as on main).
 * 3. As app_runtime, for every context (user × organization × superadmin flag) and every table with RLS:
 *      SELECT  → row count + md5 of the sorted rows;
 *      UPDATE  → rows updatable (SET first column = itself), rolled back;
 *      DELETE  → rows deletable, rolled back;
 *      INSERT  → for up to 3 sample rows per table (one per organization when possible), the outcome of inserting
 *                that exact row (42501 = refused by WITH CHECK, 23505 = allowed but duplicate, ...), rolled back.
 *    Nothing is ever committed by a probe.
 * 4. Applies 220 → AFTER state, repeats 3.
 * 5. Structural check: every policy, with the wrapper removed, is textually identical to BEFORE; command, roles and
 *    PERMISSIVE/RESTRICTIVE unchanged.
 * 6. Writes the comparison to OUT (JSON) and exits 1 on ANY difference.
 *
 * Fixtures (all invented, @rls.invalid): org A and B active, C suspended; admin, supervisor; worker with accepted and
 * with pending assignment; worker with inactive worker membership; admin in A + worker in B; family + worker in the
 * same org; family linked to A and B; family with a revoked relationship; membership revoked; membership invited;
 * active membership without any role; admin of the suspended org; platform admin (active and revoked), each tested
 * with app.is_superadmin true and false.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Client } from "pg";
import { assertDisposableDatabase } from "./lib/disposableDatabase.js";

const ADMIN_URL = process.env.DATABASE_URL;
const RUNTIME_URL = process.env.RUNTIME_DATABASE_URL;
const OUT = process.env.OUT ?? "rls-equivalence.json";
const MIGRATION = process.env.MIGRATION_FILE ?? "migrations/220_rls_selected_helpers_once_per_statement.sql";
const ROLLBACK = process.env.ROLLBACK_FILE ?? "ops/220_rls_selected_helpers_once_per_statement.rollback.sql";
// The policies migration 220 is allowed to change (one line per policy in the migration: "SELECT pg_temp.rls220_set('public.<t>', '<p>', ...").
const SELECTED = new Set([...readFileSync(MIGRATION, "utf8").matchAll(/rls220_set\('public\.([a-z_]+)', '([^']+)'/g)].map((m) => `${m[1]}.${m[2]}`));
assertDisposableDatabase(ADMIN_URL);
if (!RUNTIME_URL) throw new Error("RUNTIME_DATABASE_URL (app_runtime) is required");

const HELPERS = [
  "app_is_superadmin", "app_is_org_manager", "app_is_org_admin", "app_has_active_membership",
  "app_is_org_manager_definer", "app_profile_owner_worker_id", "app_family_only_member",
  "app_residential_family_only", "app_photo_is_manager", "app_smartmatch_is_active_worker",
  "app_can_review_shift_reports", "app_is_shift_report_admin", "app_is_any_establishment_admin",
];

type Ctx = { label: string; userId: string; orgId: string; superadmin: boolean };

async function fixtures(db: Client) {
  const one = async (q: string, p: unknown[] = []) => (await db.query(q, p)).rows[0];
  if ((await db.query(`SELECT 1 FROM organizations WHERE name LIKE 'Verif RLS %'`)).rowCount) throw new Error("fixtures already present: use a fresh database");
  await db.query("BEGIN");
  const org = async (n: string, status: string) =>
    (await one(`INSERT INTO organizations (name, organization_type, status) VALUES ($1,'HOME_CARE_AGENCY',$2::organization_status_enum) RETURNING id`, [`Verif RLS ${n}`, status])).id as string;
  const A = await org("A", "active"), B = await org("B", "active"), C = await org("C", "active");
  for (const o of [A, B, C]) await db.query(`INSERT INTO organization_care_event_types (organization_id, care_event_type_id, is_enabled) SELECT $1, id, true FROM care_event_types ON CONFLICT DO NOTHING`, [o]);
  const method = (await one(`SELECT id FROM verification_methods WHERE code='CAREGIVER_SESSION'`)).id;
  const types = new Map((await db.query(`SELECT id, code FROM care_event_types`)).rows.map((r) => [r.code, r.id]));
  const recipient = async (o: string, n: string) => (await one(`INSERT INTO care_recipients (organization_id, first_name, last_name) VALUES ($1,$2,'Verif') RETURNING id`, [o, n])).id as string;
  const R = { A1: await recipient(A, "A1"), A2: await recipient(A, "A2"), B1: await recipient(B, "B1"), C1: await recipient(C, "C1") };
  const user = async (key: string) => (await one(`INSERT INTO users (email, password_hash, status) VALUES ($1,'x','active') RETURNING id`, [`${key}@rls.invalid`])).id as string;
  const member = async (u: string, o: string, status = "active") =>
    (await one(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1,$2,$3::membership_status_enum) RETURNING id`, [u, o, status])).id as string;
  const role = (m: string, o: string, code: string) => db.query(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1,$2,id FROM roles WHERE code=$3`, [m, o, code]);
  const workerIn = async (u: string, o: string, r: string, response: string, owmStatus = "active") => {
    let w = (await db.query(`SELECT id FROM workers WHERE user_id=$1`, [u])).rows[0]?.id;
    if (!w) w = (await one(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Verif') RETURNING id`, [u])).id;
    const owm = (await one(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,$3::worker_membership_status_enum,'HHA') RETURNING id`, [w, o, owmStatus])).id;
    const s = (await one(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status) VALUES ($1,$2, now() - interval '1 hour', now() + interval '7 hours', 'in_progress') RETURNING id`, [o, r])).id;
    await db.query(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status) VALUES ($1,$2,$3,$4,$5)`, [o, s, owm, r, response]);
    await db.query(`INSERT INTO verification_events (organization_id, shift_id, organization_worker_membership_id, verification_method_id, event_type, actor_user_id) VALUES ($1,$2,$3,$4,'check_in',$5)`, [o, s, owm, method, u]);
    await db.query(`INSERT INTO care_events (organization_id, shift_id, care_recipient_id, organization_worker_membership_id, care_event_type_id, structured_data) VALUES ($1,$2,$3,$4,$5,'{"amount":"Vaso"}')`, [o, s, r, owm, types.get("HYDRATION")]);
  };
  const family = async (u: string, o: string, r: string, status = "active") => {
    await db.query(`INSERT INTO family_relationships (user_id, organization_id, care_recipient_id, relationship_type, status, can_view_photos) VALUES ($1,$2,$3,'son',$4::family_relationship_status_enum,true)`, [u, o, r, status]);
    const t = (await one(`INSERT INTO message_threads (organization_id, care_recipient_id, thread_type) VALUES ($1,$2,'family_agency') RETURNING id`, [o, r])).id;
    await db.query(`INSERT INTO message_thread_participants (organization_id, message_thread_id, user_id, can_write) VALUES ($1,$2,$3,true)`, [o, t, u]);
    await db.query(`INSERT INTO messages (organization_id, message_thread_id, sender_user_id, body) VALUES ($1,$2,$3,'Verif')`, [o, t, u]);
  };

  const U: Record<string, string> = {};
  const mk = async (k: string) => (U[k] = await user(k));
  await mk("adminA"); await role(await member(U.adminA, A), A, "ORGANIZATION_ADMIN");
  await mk("supervisorA"); await role(await member(U.supervisorA, A), A, "SUPERVISOR");
  await mk("workerA_accepted"); await role(await member(U.workerA_accepted, A), A, "WORKER"); await workerIn(U.workerA_accepted, A, R.A1, "accepted");
  await mk("workerA_pending"); await role(await member(U.workerA_pending, A), A, "WORKER"); await workerIn(U.workerA_pending, A, R.A2, "pending");
  await mk("workerA_inactiveOwm"); await role(await member(U.workerA_inactiveOwm, A), A, "WORKER"); await workerIn(U.workerA_inactiveOwm, A, R.A1, "accepted", "inactive");
  await mk("adminA_workerB"); await role(await member(U.adminA_workerB, A), A, "ORGANIZATION_ADMIN");
  await role(await member(U.adminA_workerB, B), B, "WORKER"); await workerIn(U.adminA_workerB, B, R.B1, "accepted");
  await mk("familyA_workerA"); { const m = await member(U.familyA_workerA, A); await role(m, A, "FAMILY"); await role(m, A, "WORKER"); }
  await family(U.familyA_workerA, A, R.A1); await workerIn(U.familyA_workerA, A, R.A2, "accepted");
  await mk("familyA"); await role(await member(U.familyA, A), A, "FAMILY"); await family(U.familyA, A, R.A1);
  await mk("familyA_revokedRel"); await role(await member(U.familyA_revokedRel, A), A, "FAMILY"); await family(U.familyA_revokedRel, A, R.A2, "revoked");
  await mk("familyAB"); await role(await member(U.familyAB, A), A, "FAMILY"); await family(U.familyAB, A, R.A2);
  await role(await member(U.familyAB, B), B, "FAMILY"); await family(U.familyAB, B, R.B1);
  await mk("adminA_revokedMembership"); await role(await member(U.adminA_revokedMembership, A, "revoked"), A, "ORGANIZATION_ADMIN");
  await mk("adminA_invited"); await role(await member(U.adminA_invited, A, "invited"), A, "ORGANIZATION_ADMIN");
  await mk("memberA_noRole"); await member(U.memberA_noRole, A);
  await mk("adminC_suspended"); await role(await member(U.adminC_suspended, C), C, "ORGANIZATION_ADMIN");
  await mk("platformAdmin"); await db.query(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [U.platformAdmin]);
  await mk("platformAdminRevoked"); await db.query(`INSERT INTO platform_admins (user_id, revoked_at) VALUES ($1, now())`, [U.platformAdminRevoked]);
  // C is suspended AFTER its data exists (as it would happen in real life).
  await db.query(`UPDATE organizations SET status='suspended' WHERE id=$1`, [C]);
  await db.query("COMMIT");
  return { orgs: { A, B, C }, users: U };
}

function contexts(f: Awaited<ReturnType<typeof fixtures>>, extra: { userId: string; orgId: string; label: string }[]): Ctx[] {
  const out: Ctx[] = [];
  const orgs: [string, string][] = [["A", f.orgs.A], ["B", f.orgs.B], ["C", f.orgs.C], ["none", ""]];
  for (const [label, userId] of Object.entries(f.users)) {
    for (const [on, orgId] of orgs) {
      out.push({ label: `${label}@${on}`, userId, orgId, superadmin: false });
      if (label.startsWith("platformAdmin")) out.push({ label: `${label}@${on}+superadmin`, userId, orgId, superadmin: true });
    }
  }
  for (const e of extra) out.push({ ...e, superadmin: false });
  return out;
}

async function rlsTables(db: Client) {
  return (await db.query(`
    SELECT c.oid::regclass::text AS t, (SELECT a.attname FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated='' ORDER BY a.attnum LIMIT 1) AS col,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped) AS has_org
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relrowsecurity ORDER BY 1`)).rows as { t: string; col: string; has_org: boolean }[];
}

async function sampleRows(db: Client, tables: { t: string; has_org: boolean }[]) {
  const s: Record<string, unknown[]> = {};
  for (const { t, has_org } of tables) {
    const q = has_org
      ? `SELECT to_jsonb(x) j FROM (SELECT DISTINCT ON (organization_id) * FROM ${t} ORDER BY organization_id, ctid) x LIMIT 3`
      : `SELECT to_jsonb(x) j FROM (SELECT * FROM ${t} ORDER BY ctid LIMIT 3) x`;
    s[t] = (await db.query(q)).rows.map((r) => r.j);
  }
  return s;
}

const policyCatalog = async (db: Client) => (await db.query(`
  SELECT c.oid::regclass::text || '.' || p.polname AS k, p.polcmd::text AS cmd, p.polpermissive AS perm,
         array(SELECT rolname FROM pg_roles WHERE oid = ANY(p.polroles) ORDER BY 1)::text AS roles,
         pg_get_expr(p.polqual, p.polrelid) AS q, pg_get_expr(p.polwithcheck, p.polrelid) AS c
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid ORDER BY 1`)).rows as { k: string; cmd: string; perm: boolean; roles: string; q: string | null; c: string | null }[];

function unwrap(e: string | null) {
  if (e === null) return null;
  let r = e;
  for (const h of HELPERS) r = r.replace(new RegExp(`\\(\\s*SELECT ${h}\\(\\)(\\s+AS\\s+${h})?\\)`, "g"), `${h}()`);
  return r;
}

async function probe(rt: Client, ctxs: Ctx[], tables: { t: string; col: string }[], samples: Record<string, unknown[]>) {
  const res: Record<string, string> = {};
  const run = async (key: string, q: string, p: unknown[] = []) => {
    await rt.query("SAVEPOINT p");
    try {
      const r = await rt.query(q, p);
      res[key] = `ok:${r.rows[0] ? Object.values(r.rows[0]).join(":") : r.rowCount}`;
      await rt.query("ROLLBACK TO SAVEPOINT p");
    } catch (e) {
      res[key] = `err:${(e as { code?: string }).code ?? "?"}`;
      await rt.query("ROLLBACK TO SAVEPOINT p");
    }
  };
  for (const c of ctxs) {
    await rt.query("BEGIN");
    await rt.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true), set_config('app.is_superadmin', $3, true)`, [c.userId, c.orgId, String(c.superadmin)]);
    await rt.query(`SET LOCAL statement_timeout = '30s'`);
    for (const { t, col } of tables) {
      await run(`${c.label}|${t}|select`, `SELECT count(*) n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) h FROM ${t} x`);
      if (["public.shifts", "shifts", "public.assignments", "assignments", "public.care_events", "care_events", "public.care_recipients", "care_recipients"].includes(t)) {
        await run(`${c.label}|${t}|foreign`, `SELECT count(*) n FROM ${t} x WHERE x.organization_id IS DISTINCT FROM NULLIF($1, '')::uuid`, [c.orgId]);
      }
      await run(`${c.label}|${t}|update`, `WITH u AS (UPDATE ${t} SET "${col}" = "${col}" RETURNING 1) SELECT count(*) n FROM u`);
      await run(`${c.label}|${t}|delete`, `WITH d AS (DELETE FROM ${t} RETURNING 1) SELECT count(*) n FROM d`);
      let i = 0;
      for (const row of samples[t] ?? []) await run(`${c.label}|${t}|insert#${i++}`, `INSERT INTO ${t} SELECT * FROM jsonb_populate_record(NULL::${t}, $1::jsonb)`, [JSON.stringify(row)]);
    }
    await rt.query("ROLLBACK");
  }
  return res;
}

// Clinical tables used by the role checks: 220 changes shifts and assignments; care_events and care_recipients are
// included because their policies and the app read them through shifts/assignments.
const AFFECTED = ["shifts", "assignments", "care_events", "care_recipients"];

type Check = { name: string; pass: boolean; detail: string };
/**
 * Absolute positive/negative checks, evaluated on BOTH states (each must hold before and after):
 * a regression would show as a check that holds before and fails after; a wrong assumption would fail on both.
 */
function expectations(f: { orgs: Record<string, string>; users: Record<string, string> }, before: Record<string, string>, after: Record<string, string>, truth: Record<string, Record<string, number>>): Check[] {
  const out: Check[] = [];
  // A probe refused with 42501 (insufficient privilege, e.g. RESIDENTIAL_ORG_NOT_VISIBLE) sees nothing: counted as 0.
  const n = (p: Record<string, string>, ctx: string, t: string) => { const v = p[`${ctx}|public.${t}|select`] ?? p[`${ctx}|${t}|select`]; return v?.startsWith("ok:") ? Number(v.split(":")[1]) : v === "err:42501" ? 0 : NaN; };
  const both = (name: string, ok: (p: Record<string, string>) => boolean, detail: (p: Record<string, string>) => string) => {
    const b = ok(before), a = ok(after);
    out.push({ name, pass: b && a, detail: `before ${b ? "ok" : "FAIL"} (${detail(before)}), after ${a ? "ok" : "FAIL"} (${detail(after)})` });
  };
  const A = f.orgs.A, B = f.orgs.B;
  const own = (t: string, o: string) => truth[t]?.[o] ?? 0;
  // Positive: admin and supervisor of A see every row of A in the clinical/operational tables.
  for (const who of ["adminA", "supervisorA", "adminA_workerB"]) for (const t of ["shifts", "assignments", "care_events", "care_recipients"]) {
    both(`+ ${who}@A sees all ${t} of A`, (p) => n(p, `${who}@A`, t) === own(t, A), (p) => `${n(p, `${who}@A`, t)}/${own(t, A)}`);
  }
  // Positive + negative: caregiver sees some but not all shifts of A (only assigned).
  both("+ workerA_accepted@A sees its assigned shifts", (p) => n(p, "workerA_accepted@A", "shifts") >= 1, (p) => String(n(p, "workerA_accepted@A", "shifts")));
  both("- workerA_accepted@A does not see every shift of A", (p) => n(p, "workerA_accepted@A", "shifts") < own("shifts", A), (p) => `${n(p, "workerA_accepted@A", "shifts")}/${own("shifts", A)}`);
  both("- adminA_workerB@B (worker there) does not see every shift of B", (p) => n(p, "adminA_workerB@B", "shifts") < own("shifts", B) || own("shifts", B) <= 1, (p) => `${n(p, "adminA_workerB@B", "shifts")}/${own("shifts", B)}`);
  // Family: some care events/recipients of A (linked recipient), never all.
  both("+ familyA@A sees its relative's record", (p) => n(p, "familyA@A", "care_recipients") >= 1, (p) => String(n(p, "familyA@A", "care_recipients")));
  both("- familyA@A does not see every resident of A", (p) => n(p, "familyA@A", "care_recipients") < own("care_recipients", A), (p) => `${n(p, "familyA@A", "care_recipients")}/${own("care_recipients", A)}`);
  // Negative: revoked / invited / no role / revoked family link see nothing clinical in A.
  // memberA_noRole is excluded for assignments: on main an active member with no role reads the org's assignments
  // (assignments_member_read); recorded as a separate pre-existing finding, unchanged by 220 (equivalence covers it).
  for (const who of ["adminA_revokedMembership", "adminA_invited", "memberA_noRole"]) for (const t of ["shifts", "assignments", "care_events", "care_recipients"]) {
    if (who === "memberA_noRole" && t === "assignments") continue;
    both(`- ${who}@A sees no ${t}`, (p) => n(p, `${who}@A`, t) === 0, (p) => String(n(p, `${who}@A`, t)));
  }
  for (const t of ["care_events", "care_recipients"]) both(`- familyA_revokedRel@A sees no ${t}`, (p) => n(p, "familyA_revokedRel@A", t) === 0, (p) => String(n(p, "familyA_revokedRel@A", t)));
  // Negative: platform superadmin never sees clinical data (platform_phi_deny).
  for (const t of ["shifts", "assignments", "care_events", "care_recipients"]) for (const o of ["A", "none"]) {
    both(`- platformAdmin@${o}+superadmin sees no ${t}`, (p) => n(p, `platformAdmin@${o}+superadmin`, t) === 0, (p) => String(n(p, `platformAdmin@${o}+superadmin`, t)));
  }
  // Isolation: in the clinical tables, no context (but a platform superadmin, who sees none at all) sees a row of
  // another organization than the one in its context — for every fixture user in A, B, C and with no organization.
  const foreign = (p: Record<string, string>, ctx: string, t: string) => { const v = p[`${ctx}|public.${t}|foreign`] ?? p[`${ctx}|${t}|foreign`]; return v?.startsWith("ok:") ? Number(v.split(":")[1]) : v === "err:42501" ? 0 : NaN; };
  for (const u of Object.keys(f.users)) for (const o of ["A", "B", "C", "none"]) for (const t of ["shifts", "assignments", "care_events", "care_recipients"]) {
    const ctx = `${u}@${o}`;
    both(`- ${ctx} sees no ${t} of another organization`, (p) => foreign(p, ctx, t) === 0, (p) => String(foreign(p, ctx, t)));
  }
  return out;
}

async function main() {
  const db = new Client({ connectionString: ADMIN_URL }); await db.connect();
  const f = await fixtures(db);
  // A few seeded users too (one per role), when the database was seeded with the synthetic lab data or the demo.
  const extra = (await db.query(`
    SELECT DISTINCT ON (r.code) u.id AS "userId", om.organization_id AS "orgId", 'seeded-' || r.code AS label
      FROM users u JOIN organization_memberships om ON om.user_id=u.id AND om.status='active'
      JOIN user_roles ur ON ur.organization_membership_id=om.id JOIN roles r ON r.id=ur.role_id
      JOIN organizations o ON o.id=om.organization_id
     WHERE o.name NOT LIKE 'Verif RLS %' ORDER BY r.code, u.email`)).rows;
  const tables = await rlsTables(db);
  const samples = await sampleRows(db, tables);
  const ctxs = contexts(f, extra);
  // Ground truth with the superuser: rows per organization in the affected tables (for the role checks).
  const truth: Record<string, Record<string, number>> = {};
  for (const t of AFFECTED) {
    truth[t] = Object.fromEntries((await db.query(`SELECT coalesce(organization_id::text, 'none') o, count(*)::int n FROM public.${t} GROUP BY 1`)).rows.map((r) => [r.o, r.n]));
  }

  db.query("SELECT 1");
  await db.query(readFileSync(ROLLBACK, "utf8"));
  const before = await policyCatalog(db);
  const flagsBefore = await (async () => (await db.query(`SELECT string_agg(c.oid::regclass::text || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity, ',' ORDER BY 1) f FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')`)).rows[0].f as string)();
  const rt = new Client({ connectionString: RUNTIME_URL }); await rt.connect();
  const t0 = Date.now();
  const pBefore = await probe(rt, ctxs, tables, samples);
  const tBefore = Date.now() - t0;

  await db.query(readFileSync(MIGRATION, "utf8"));
  const after = await policyCatalog(db);
  const t1 = Date.now();
  const pAfter = await probe(rt, ctxs, tables, samples);
  const tAfter = Date.now() - t1;
  await rt.end();

  // Structural equivalence: only the selected policies change, and only by the wrapper.
  const structural: string[] = [];
  if (before.length !== after.length) structural.push(`policy count ${before.length} → ${after.length}`);
  const am = new Map(after.map((p) => [p.k, p]));
  let wrapped = 0;
  for (const b of before) {
    const a = am.get(b.k);
    if (!a) { structural.push(`missing ${b.k}`); continue; }
    if (a.cmd !== b.cmd || a.perm !== b.perm || a.roles !== b.roles) structural.push(`attrs changed ${b.k}`);
    const changed = a.q !== b.q || a.c !== b.c;
    const key = b.k.replace(/^public\./, "");
    if (changed && !SELECTED.has(key)) structural.push(`changed but not selected ${b.k}`);
    if (!changed && SELECTED.has(key)) structural.push(`selected but unchanged ${b.k}`);
    if (unwrap(a.q) !== b.q) structural.push(`USING differs beyond the wrapper ${b.k}`);
    if (unwrap(a.c) !== b.c) structural.push(`WITH CHECK differs beyond the wrapper ${b.k}`);
    if (changed) wrapped++;
  }
  const stillPerRow = after.filter((p) => SELECTED.has(p.k.replace(/^public\./, "")) && HELPERS.some((h) => new RegExp(`(?<!SELECT )\\b${h}\\(\\)`).test(`${p.q ?? ""} ${p.c ?? ""}`))).map((p) => p.k);
  // RLS switched on/forced exactly as before; app_runtime never bypasses RLS.
  const rlsFlags = async () => (await db.query(`SELECT string_agg(c.oid::regclass::text || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity, ',' ORDER BY 1) f FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')`)).rows[0].f as string;
  const flagsAfter = await rlsFlags();
  if (flagsAfter !== flagsBefore) structural.push("RLS enabled/forced flags changed");
  const bypass = (await db.query(`SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname='app_runtime'`)).rows[0];
  if (bypass.rolbypassrls || bypass.rolsuper) structural.push("app_runtime can bypass RLS");

  // Empirical equivalence.
  const diffs = Object.keys(pBefore).filter((k) => pBefore[k] !== pAfter[k]).map((k) => ({ k, before: pBefore[k], after: pAfter[k] }));
  // Denial form: the context gets nothing either way, but the form differs (error 42501 ↔ zero rows, zero hash).
  const isDenial = (v: string) => v === "err:42501" || v === "ok:0" || v === "ok:0:d41d8cd98f00b204e9800998ecf8427e";
  const denialForm = diffs.filter((d) => isDenial(d.before) && isDenial(d.after));
  const exact = diffs.filter((d) => !(isDenial(d.before) && isDenial(d.after)));
  const keys = Object.keys(pBefore);
  const ops = (o: string) => keys.filter((k) => k.endsWith(`|${o}`) || k.includes(`|${o}#`));
  const summary = {
    contexts: ctxs.length, rlsTables: tables.length,
    tablesWithRows: Object.values(samples).filter((s) => s.length > 0).length,
    probes: keys.length, select: ops("select").length, update: ops("update").length, delete: ops("delete").length, insert: ops("insert").length,
    visibleRowsBefore: keys.filter((k) => k.endsWith("|select")).reduce((n, k) => n + (Number(pBefore[k].split(":")[1]) || 0), 0),
    policies: before.length, selected: SELECTED.size, policiesWrapped: wrapped, selectedStillPerRow: stillPerRow.length,
    structuralDifferences: structural.length, empiricalDifferences: diffs.length,
    differencesInRowsVisibleOrAffected: exact.length, differencesOnlyInDenialForm: denialForm.length,
    denialFormByTableOp: Object.entries(denialForm.reduce((m: Record<string, number>, d) => { const [, t, op] = d.k.split("|"); const k = `${t} ${op} ${d.before}→${d.after}`; m[k] = (m[k] ?? 0) + 1; return m; }, {})),
    secondsBefore: Math.round(tBefore / 1000), secondsAfter: Math.round(tAfter / 1000),
    probesHash: createHash("sha256").update(JSON.stringify(keys.sort().map((k) => [k, pBefore[k]]))).digest("hex"),
  };
  const regressions = expectations(f, pBefore, pAfter, truth);
  (summary as Record<string, unknown>).roleRegressionChecks = regressions.length;
  (summary as Record<string, unknown>).roleRegressionFailures = regressions.filter((r) => !r.pass).length;
  writeFileSync(OUT, JSON.stringify({ summary, structural, stillPerRow, regressions, diffs: diffs.slice(0, 200), contexts: ctxs.map((c) => c.label) }, null, 1));
  for (const r of regressions) if (!r.pass) console.error(`ROLE CHECK FAILED ${r.name}: ${r.detail}`);
  console.log(JSON.stringify(summary, null, 1));
  await db.end();
  if (structural.length || diffs.length || regressions.some((r) => !r.pass)) { console.error("NOT EQUIVALENT / ROLE CHECK FAILED"); process.exit(1); }
  console.log("EQUIVALENT");
}

main().catch((e) => { console.error(e); process.exit(2); });
