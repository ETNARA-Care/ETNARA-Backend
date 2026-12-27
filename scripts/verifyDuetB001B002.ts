/**
 * 223 verification: DUET-B-001 and DUET-B-002 (membership alone is no longer enough; a current role is required).
 *
 * Disposable database, self-seeding fictitious data (two agencies, .invalid addresses). Database checks run AS
 * app_runtime inside transactions that end in ROLLBACK, the same way as the auditors' 02-pruebas-rls-app-runtime.sql
 * (B-T1, B-T2, B-T4, B-T5). API checks use the real Express app (their 07/07b: the caregiver still gets 403).
 *
 * Run it before 223 to see the findings (it exits 1) and after 223 to see them closed:
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> \
 *   DATABASE_URL=postgres://app_runtime:<pw>@<local>/<db> npx tsx scripts/verifyDuetB001B002.ts
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "pg";

for (const name of ["DATABASE_URL", "MIGRATIONS_DATABASE_URL"] as const) {
  if (!process.env[name]) throw new Error(`${name} is required.`);
}
if (process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(process.env.MIGRATIONS_DATABASE_URL!)) throw new Error("Hosted database refused");

type Json = Record<string, any>;
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ check: name, pass, detail });

async function main() {
  const admin = new Client({ connectionString: process.env.MIGRATIONS_DATABASE_URL });
  const runtime = new Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  await runtime.connect();
  const who = (await runtime.query(`SELECT current_user u, r.rolsuper s, r.rolbypassrls b FROM pg_roles r WHERE r.rolname = current_user`)).rows[0];
  if (who.u !== "app_runtime" || who.s || who.b) throw new Error("DATABASE_URL must connect as app_runtime (no superuser, no BYPASSRLS)");

  const { hashPassword } = await import("../src/security/password.js");
  const password = `Lab-${randomBytes(12).toString("hex")}-Aa1!`;
  const passwordHash = await hashPassword(password);
  const one = async <T = any>(q: string, p: unknown[] = []) => (await admin.query(q, p)).rows[0] as T;
  const tag = randomUUID().slice(0, 8);

  // ------------------------------------------------------------------ fictitious data (as the migrations user)
  const orgA = (await one(`INSERT INTO organizations (name, organization_type, status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`Agencia ficticia B001-A ${tag}`])).id;
  const orgB = (await one(`INSERT INTO organizations (name, organization_type, status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`Agencia ficticia B001-B ${tag}`])).id;
  const orgC = (await one(`INSERT INTO organizations (name, organization_type, status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`Agencia ficticia B001-C ${tag}`])).id;
  async function user(label: string) {
    return (await one(`INSERT INTO users (email, password_hash, status) VALUES ($1,$2,'active') RETURNING id`, [`b001-${label}-${tag}@lab.invalid`, passwordHash])).id as string;
  }
  async function member(userId: string, org: string, roles: string[], status = "active") {
    const m = (await one(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1,$2,$3) RETURNING id`, [userId, org, status])).id;
    for (const r of roles) await admin.query(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1,$2,id FROM roles WHERE code=$3`, [m, org, r]);
    return m as string;
  }
  async function worker(userId: string, label: string) {
    return (await one(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [userId, `Cuidador ficticio ${label}`])).id as string;
  }
  async function owm(workerId: string, org: string, status = "active") {
    return (await one(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,$3,'CAREGIVER') RETURNING id`, [workerId, org, status])).id as string;
  }
  const u = {
    adminA: await user("admin-a"), superA: await user("super-a"), w1: await user("w1"), w2: await user("w2"),
    familyA: await user("familia-a"), noRoleA: await user("sin-rol-a"), exW: await user("ex-cuidador"),
    adminC: await user("admin-c"), adminB: await user("admin-b"), platform: await user("plataforma"),
  };
  await admin.query(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [u.platform]);
  await member(u.adminA, orgA, ["ORGANIZATION_ADMIN"]);
  await member(u.superA, orgA, ["SUPERVISOR"]);
  await member(u.w1, orgA, ["WORKER"]); await member(u.w1, orgB, ["WORKER"]);     // W1: caregiver in two agencies
  await member(u.w2, orgA, ["WORKER"]); await member(u.w2, orgB, ["WORKER"]);     // W2: colleague in both
  await member(u.familyA, orgA, ["FAMILY"]);
  await member(u.noRoleA, orgA, []);                                              // active member, no role
  await member(u.exW, orgA, ["WORKER"]);
  await member(u.adminB, orgB, ["ORGANIZATION_ADMIN"]);
  await member(u.adminC, orgC, ["ORGANIZATION_ADMIN"]);                           // unrelated agency
  const w1 = await worker(u.w1, "W1"); const w2 = await worker(u.w2, "W2"); const exW = await worker(u.exW, "EX");
  await owm(w1, orgA); await owm(w1, orgB); await owm(w2, orgA); await owm(w2, orgB); await owm(exW, orgA, "inactive");
  const ctype = (await one(`SELECT id FROM credential_types WHERE code='CPR'`)).id;
  async function credentialOf(w: string, ownerUser: string, label: string) {
    const file = (await one(`INSERT INTO stored_files (scope_type, owner_worker_id, organization_id, storage_key, content_type, original_filename, size_bytes, uploaded_by_user_id)
      VALUES ('PLATFORM_PROFESSIONAL',$1,NULL,$2,'application/pdf',$3,1234,$4) RETURNING id`, [w, `lab/ficticio/${tag}/${label}.pdf`, `${label}.pdf`, ownerUser])).id;
    const doc = (await one(`INSERT INTO documents (worker_id, credential_type_id, file_id, status) VALUES ($1,$2,$3,'presented') RETURNING id`, [w, ctype, file])).id;
    await admin.query(`INSERT INTO document_versions (document_id, file_id, version) VALUES ($1,$2,1)`, [doc, file]);
    const cred = (await one(`INSERT INTO credentials (worker_id, credential_type_id, document_id, issuing_entity_type, issued_at, expires_at, status)
      VALUES ($1,$2,$3,'external_provider','2026-01-01','2027-01-01','active') RETURNING id`, [w, ctype, doc])).id;
    return { file, doc, cred };
  }
  const c1 = await credentialOf(w1, u.w1, "w1");
  const cEx = await credentialOf(exW, u.exW, "ex");

  // ---------------------------------------------------------------- database checks AS app_runtime (ROLLBACK)
  async function as<T>(userId: string, org: string, fn: () => Promise<T>, superadmin = false): Promise<T> {
    await runtime.query("BEGIN");
    try {
      await runtime.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true), set_config('app.is_superadmin',$3,true)`, [userId, org, superadmin ? "true" : "false"]);
      return await fn();
    } finally { await runtime.query("ROLLBACK"); }
  }
  const count = async (q: string, p: unknown[]) => Number((await runtime.query(q, p)).rows[0].n);
  async function attempt(q: string, p: unknown[]): Promise<string> {
    await runtime.query("SAVEPOINT a");
    try { const r = await runtime.query(q, p); await runtime.query("RELEASE SAVEPOINT a"); return `rows=${r.rowCount}`; }
    catch (e: any) { await runtime.query("ROLLBACK TO SAVEPOINT a"); return `error ${e.code ?? ""} ${String(e.message).slice(0, 60)}`; }
  }
  const visible = async (w: string) => [
    await count(`SELECT count(*) n FROM credentials WHERE worker_id=$1`, [w]),
    await count(`SELECT count(*) n FROM documents WHERE worker_id=$1`, [w]),
    await count(`SELECT count(*) n FROM document_versions WHERE document_id IN (SELECT id FROM documents WHERE worker_id=$1)`, [w]),
    await count(`SELECT count(*) n FROM stored_files WHERE owner_worker_id=$1`, [w]),
  ];
  const seen = (v: number[]) => `credentials=${v[0]} documents=${v[1]} versions=${v[2]} files=${v[3]}`;

  // B-T1/B-T2 (negative): a caregiver colleague, in B and in A.
  for (const [label, org] of [["B", orgB], ["A", orgA]] as const) {
    await as(u.w2, org, async () => {
      const v = await visible(w1);
      check(`B-001 B-T1 colleague W2 (WORKER, agency ${label}) reads nothing of W1`, v.every((n) => n === 0), seen(v));
      const upd = await attempt(`UPDATE documents SET status='verified' WHERE id=$1`, [c1.doc]);
      check(`B-001 B-T2 colleague W2 (agency ${label}) cannot mark W1's document verified`, upd === "rows=0", upd);
      const del = await attempt(`DELETE FROM document_versions WHERE document_id=$1`, [c1.doc]);
      check(`B-001 colleague W2 (agency ${label}) cannot delete W1's document versions`, del === "rows=0", del);
    });
  }
  // Auditor A extension: active member without a role, and a former caregiver.
  for (const [label, uid] of [["member without role", u.noRoleA], ["former caregiver", u.exW]] as const) {
    await as(uid, orgA, async () => {
      const v = await visible(w1);
      check(`B-001 ${label} of A reads nothing of W1`, v.every((n) => n === 0), seen(v));
    });
  }
  // Positive: the holder, in each agency; the agency's management.
  for (const [label, org] of [["A", orgA], ["B", orgB]] as const) {
    await as(u.w1, org, async () => {
      const v = await visible(w1);
      check(`B-001 holder W1 (agency ${label}) still reads her own credential, document, versions and file`, v.every((n) => n === 1), seen(v));
    });
  }
  for (const [label, uid, org] of [["ORGANIZATION_ADMIN of A", u.adminA, orgA], ["SUPERVISOR of A", u.superA, orgA], ["ORGANIZATION_ADMIN of B", u.adminB, orgB]] as const) {
    await as(uid, org, async () => {
      const v = await visible(w1);
      check(`B-001 ${label} still reads W1's credential, document, versions and file`, v.every((n) => n === 1), seen(v));
    });
  }
  // Isolation: management of an unrelated agency (C) and a manager of A reading the former caregiver (inactive).
  await as(u.adminC, orgC, async () => { const v = await visible(w1); check("Isolation: administrator of unrelated agency C reads nothing of W1", v.every((n) => n === 0), seen(v)); });
  await as(u.adminA, orgA, async () => { const v = await visible(exW); check("Unchanged: administrator of A reads nothing of an inactive former caregiver (162)", v.every((n) => n === 0), seen(v)); });
  // Family: nothing (credential not approved for the agency, documents and files denied as before).
  await as(u.familyA, orgA, async () => { const v = await visible(w1); check("Family of A reads nothing of W1 (unchanged)", v.every((n) => n === 0), seen(v)); });
  // Platform: PHI still denied.
  await as(u.platform, orgA, async () => { const v = await visible(w1); check("Platform context still reads no PHI (platform_phi_deny unchanged)", v.every((n) => n === 0), seen(v)); }, true);
  // documents.status: holder may only present; management may review.
  await as(u.w1, orgA, async () => {
    const own = await attempt(`UPDATE documents SET status='verified' WHERE id=$1`, [c1.doc]);
    check("B-001 holder cannot mark her own document verified", /DOCUMENT_REVIEW_MANAGER_REQUIRED/.test(own), own);
    const ins = await attempt(`INSERT INTO documents (worker_id, credential_type_id, file_id, status) VALUES ($1,$2,$3,'verified')`, [w1, ctype, c1.file]);
    check("B-001 holder cannot insert a document already verified", /DOCUMENT_REVIEW_MANAGER_REQUIRED/.test(ins), ins);
    const pres = await attempt(`INSERT INTO documents (worker_id, credential_type_id, file_id, status) VALUES ($1,$2,$3,'presented')`, [w1, ctype, c1.file]);
    check("Holder still presents a new document", pres === "rows=1", pres);
    const same = await attempt(`UPDATE documents SET status=status, updated_at=now() WHERE id=$1`, [c1.doc]);
    check("Holder can still update her document without changing its status", same === "rows=1", same);
  });
  await as(u.superA, orgA, async () => {
    const r = await attempt(`UPDATE documents SET status='verified' WHERE id=$1`, [c1.doc]);
    check("Management (SUPERVISOR) can still review a document", r === "rows=1", r);
  });

  // B-T4/B-T5 (negative): organizations and organization_settings.
  for (const [label, uid, org] of [["WORKER W2 in B", u.w2, orgB], ["FAMILY in A", u.familyA, orgA], ["member without role in A", u.noRoleA, orgA], ["ORGANIZATION_ADMIN of A", u.adminA, orgA]] as const) {
    await as(uid, org, async () => {
      const r = await attempt(`UPDATE organizations SET name='Renombrada', status='suspended', archived_at=now() WHERE id=$1`, [org]);
      check(`B-002 B-T4/T5 ${label} cannot rename, suspend or archive the agency`, r === "rows=0", r);
      const d = await attempt(`DELETE FROM organizations WHERE id=$1`, [org]);
      check(`B-002 ${label} cannot delete the agency`, d === "rows=0" || /^error/.test(d), d);
      const read = await count(`SELECT count(*) n FROM organizations WHERE id=$1`, [org]);
      check(`B-002 ${label} still reads its agency`, read === 1, `rows=${read}`);
    });
  }
  for (const [label, uid, org] of [["WORKER W2 in B", u.w2, orgB], ["FAMILY in A", u.familyA, orgA]] as const) {
    await as(uid, org, async () => {
      const r = await attempt(`INSERT INTO organization_settings (organization_id) VALUES ($1)`, [org]);
      check(`B-002 ${label} cannot write the agency settings`, /^error 42501/.test(r), r);
    });
  }
  await as(u.adminA, orgA, async () => {
    const r = await attempt(`INSERT INTO organization_settings (organization_id) VALUES ($1)`, [orgA]);
    check("B-002 ORGANIZATION_ADMIN of A can still write its own agency settings", r === "rows=1", r);
  });
  await as(u.platform, orgB, async () => {
    const r = await attempt(`UPDATE organizations SET status='suspended' WHERE id=$1`, [orgB]);
    check("B-002 platform context can still suspend an agency", r === "rows=1", r);
  }, true);

  // ------------------------------------------------------------------------------- API (07/07b): unchanged
  const { createApp } = await import("../src/app.js");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  async function call(method: string, path: string, token: string | null) {
    const res = await fetch(base + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const text = await res.text(); let body: Json = {}; try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
    return { status: res.status, body };
  }
  async function login(email: string) {
    const res = await fetch(base + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
    if (res.status !== 200) throw new Error(`login failed ${res.status}`);
    return ((await res.json()) as Json).token as string;
  }
  try {
    const tW2 = await login(`b001-w2-${tag}@lab.invalid`);
    const tW1 = await login(`b001-w1-${tag}@lab.invalid`);
    const tAdminB = await login(`b001-admin-b-${tag}@lab.invalid`);
    const path = `/organizations/${orgB}/workers/${w1}/credentials`;
    const r2 = await call("GET", path, tW2);
    check("API 07: colleague W2 still gets 403 on W1's credentials", r2.status === 403, `${r2.status}`);
    const r1 = await call("GET", `/organizations/${orgB}/me/credentials`, tW1);
    check("API: W1 still lists her own credentials", r1.status === 200 && JSON.stringify(r1.body).includes(c1.cred), `${r1.status}`);
    const rb = await call("GET", path, tAdminB);
    check("API: administrator of B still lists W1's credentials", rb.status === 200 && JSON.stringify(rb.body).includes(c1.cred), `${rb.status}`);
    const rd = await call("GET", `${path}/${c1.cred}/documents`, tAdminB);
    check("API: administrator of B still lists W1's credential documents", rd.status === 200, `${rd.status}`);
  } finally {
    server.close();
  }

  await admin.end(); await runtime.end();
  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.check}${r.detail ? `  (${r.detail})` : ""}`);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
