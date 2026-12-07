/**
 * 193 · ETNARA Perfil Profesional, PR 3b: verificación documental por la organización y elegibilidad. 7-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable, S3 local (moto), ningún correo real. App real por HTTP como app_runtime.
 *
 * Cubre: valores por defecto y permisos; doble interruptor (plataforma + organización) y exclusión de independientes
 * (D3/D4); quién verifica (solo personas autorizadas con acceso vigente al documento y que abrieron la versión: D2);
 * verificación documental ≠ acreditación oficial (kind y aviso); motor de elegibilidad (cuenta la verificación
 * vigente, la credencial de la agencia mantiene prioridad, aislamiento entre organizaciones, hogares); D1 (la
 * revocación no cancela la asignación ya hecha, avisa a la administración y bloquea asignaciones nuevas;
 * excepciones por vencimiento, fraude confirmado e impedimento legal); D5 (cambio de datos o de archivo); fin de la
 * relación laboral; organización suspendida; sustitución; concurrencia; resultado idéntico con todo apagado;
 * ningún 500; control negativo.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyCaregiverWalletVerification193.ts
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });

const logged: string[] = [];
for (const k of ["log", "warn", "error", "info"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => { logged.push(args.map((a) => { try { return typeof a === "string" ? a : JSON.stringify(a); } catch { return String(a); } }).join(" ")); if (k === "error") orig(...args); };
}
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
  if (!/^https?:\/\/127\.0\.0\.1:/.test(url)) throw new Error(`Salida de red bloqueada en la prueba: ${url}`);
  return realFetch(input as never, init);
}) as typeof fetch;
process.env.RESEND_API_KEY = "test-only-not-a-key";
process.env.EMAIL_SENDER_ADDRESS ??= "pruebas@example.invalid";
process.env.ACTIVATION_BASE_URL ??= "https://portal.example.invalid";

function pdf(tag: string): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Lang (${tag}) >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, "latin1");
}

async function main() {
  // ------------------------------------------------------------ S3 local (moto)
  const s3Port = Number(process.env.WALLET_TEST_S3_PORT ?? 4573);
  const moto: ChildProcess = spawn(process.env.PHOTO_TEST_PYTHON ?? "python3", ["-m", "moto.server", "-H", "127.0.0.1", "-p", String(s3Port)], { stdio: ["ignore", "pipe", "pipe"] });
  const endpoint = `http://127.0.0.1:${s3Port}`;
  let up = false;
  for (let i = 0; i < 360; i++) { try { await realFetch(endpoint); up = true; break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  if (!up) { process.stdout.write("Local S3 (moto) did not start\n"); moto.kill(); process.exit(1); }
  const bucket = `etnara-w193-${randomBytes(4).toString("hex")}`;
  const s3 = new S3Client({ endpoint, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  Object.assign(process.env, {
    STORAGE_ENDPOINT: endpoint, STORAGE_REGION: "us-east-1", STORAGE_BUCKET: bucket,
    STORAGE_ACCESS_KEY_ID: "test", STORAGE_SECRET_ACCESS_KEY: "test", STORAGE_FORCE_PATH_STYLE: "true",
  });

  // ------------------------------------------------------------ base propia
  const own = `etnara_w193_${randomBytes(4).toString("hex")}`;
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  await srv.query(`CREATE DATABASE ${own}`);
  const ownUrl = new URL(serverUrl!); ownUrl.pathname = `/${own}`; const adminUrl = ownUrl.toString();
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  const rt = new pg.Client({ connectionString: u.toString() }); await rt.connect();
  const rtPool = new pg.Pool({ connectionString: u.toString(), max: 20 });
  const asCtx = async <T extends pg.QueryResultRow = pg.QueryResultRow>(client: pg.Client | pg.PoolClient, userId: string, s: string, p: unknown[] = [], orgId = "", superadmin = false) => {
    await client.query("BEGIN");
    try {
      await client.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true), set_config('app.is_superadmin', $3, true)`, [userId, orgId, superadmin ? "true" : "false"]);
      const r = await client.query<T>(s, p); await client.query("COMMIT"); return r;
    } catch (e) { await client.query("ROLLBACK"); throw e; }
  };
  const asUser = <T extends pg.QueryResultRow = pg.QueryResultRow>(userId: string, s: string, p: unknown[] = [], orgId = "", superadmin = false) => asCtx<T>(rt, userId, s, p, orgId, superadmin);
  const asUserErr = async (userId: string, s: string, p: unknown[] = [], orgId = "", superadmin = false) => { try { await asUser(userId, s, p, orgId, superadmin); return "OK"; } catch (e) { return (e as Error).message; } };

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base0 = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const errors500: string[] = [];
  async function call(method: string, path: string, token: string, body?: Json | Buffer, contentType?: string) {
    const isBuf = Buffer.isBuffer(body);
    const res = await realFetch(base0 + path, { method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": contentType ?? "application/json" } : {}) },
      body: body === undefined ? undefined : isBuf ? new Uint8Array(body as Buffer) : JSON.stringify(body) });
    let json: Json = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
    if (res.status >= 500) errors500.push(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} ${res.status}`);
    return { status: res.status, body: json, cache: res.headers.get("cache-control") };
  }
  const email = (k: string) => `w193-${k}-${tag}@example.invalid`;
  const org = async (name: string) => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [name])).rows[0].id;
  const user = async (key: string) => { const e = email(key); return { email: e, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [e, hash])).rows[0].id }; };
  const member = async (x: { id: string }, o: string, roles: string[]) => { const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [x.id, o])).rows[0].id;
    if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, o, roles]); return m; };
  const worker = async (x: { id: string }, name: string) => (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [x.id, name])).rows[0].id;
  const owm = async (w: string, o: string) => (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [w, o])).rows[0].id;
  const login = async (e: string) => ((await call("POST", "/auth/login", "", { email: e, password })).body.token as string | undefined) ?? "";
  const setWallet = (on: boolean) => q(`UPDATE platform_feature_switches SET enabled = $1 WHERE code = 'CAREGIVER_WALLET'`, [on]);
  const notes = async (userId: string, type: string) => (await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE user_id=$1 AND notification_type=$2`, [userId, type])).rows[0].n;
  const allNotes = async (type: string) => (await q<{ user_id: string; organization_id: string; related_entity_type: string; related_entity_id: string }>(
    `SELECT user_id, organization_id, related_entity_type, related_entity_id FROM notifications WHERE notification_type=$1`, [type])).rows;

  const orgT = async (name: string, type: string) => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [name, type])).rows[0].id;
  const setSwitch = (code: string, on: boolean) => q(`UPDATE platform_feature_switches SET enabled = $1 WHERE code = $2`, [on, code]);
  const HOUR = 3600_000;

  // ------------------------------------------------------------------------------- fixtures
  await q(`SELECT app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER','Prueba 193','Prueba ficticia de la verificación documental (193)',5)`);
  await q(`UPDATE platform_modalities SET enabled=true WHERE code='INDEPENDENT_PROVIDER'`);
  const A = await orgT(`Agencia Ficticia A ${tag}`, "HOME_CARE_AGENCY"), B = await orgT(`Agencia Ficticia B ${tag}`, "HOME_CARE_AGENCY");
  const H = await orgT(`Hogar Ficticio H ${tag}`, "RESIDENTIAL_CARE_HOME"), I = await orgT(`Independiente Ficticia ${tag}`, "INDEPENDENT_PROVIDER");
  const cpr = (await q<{ id: string }>(`SELECT id FROM credential_types WHERE code='CPR'`)).rows[0].id;
  for (const o of [A, B, H]) {
    const rs = (await q<{ id: string }>(`INSERT INTO requirement_sets (organization_id,name) VALUES ($1,'R193') RETURNING id`, [o])).rows[0].id;
    await q(`INSERT INTO requirements (requirement_set_id,credential_type_id,is_mandatory,requires_organization_review) VALUES ($1,$2,true,false)`, [rs, cpr]);
  }
  const adminA = await user("admina"); const adminAm = await member(adminA, A, ["ORGANIZATION_ADMIN"]);
  const supA = await user("supa"); const supAm = await member(supA, A, ["SUPERVISOR"]);
  const adminA2 = await user("admina2"); await member(adminA2, A, ["ORGANIZATION_ADMIN"]);
  const wrkA = await user("wrka"); await member(wrkA, A, ["WORKER"]);
  const adminB = await user("adminb"); const adminBm = await member(adminB, B, ["ORGANIZATION_ADMIN"]);
  const adminH = await user("adminh"); const adminHm = await member(adminH, H, ["ORGANIZATION_ADMIN"]);
  const central = await user("central"); await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central.id]);
  const ana = await user("ana"); await member(ana, A, ["WORKER"]); await member(ana, H, ["WORKER"]);
  const anaW = await worker(ana, "Ana Ficticia");
  const anaA = await owm(anaW, A), anaB = await owm(anaW, B), anaH = await owm(anaW, H);
  const bea = await user("bea"); await member(bea, A, ["WORKER"]); const beaW = await worker(bea, "Bea Ficticia"); const beaA = await owm(beaW, A);
  await q(`INSERT INTO credentials (worker_id,credential_type_id,issuing_entity_type,status,expires_at) VALUES ($1,$2,'external_provider','active',current_date+365)`, [beaW, cpr]);
  for (const m of [anaA, beaA]) {
    await q(`INSERT INTO worker_availability_settings (organization_worker_membership_id,organization_id,timezone) VALUES ($1,$2,'America/Puerto_Rico')`, [m, A]);
    for (let d = 0; d < 7; d++) await q(`INSERT INTO worker_weekly_availability (organization_worker_membership_id,organization_id,weekday,start_time,end_time) VALUES ($1,$2,$3,'00:00','23:59')`, [m, A, d]);
  }
  const recipient = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Sintetico',$2,'active') RETURNING id`, [A, `R-${tag}`])).rows[0].id;
  const tAna = await login(ana.email), tBea = await login(bea.email), tAdminA = await login(adminA.email), tSupA = await login(supA.email),
    tAdminA2 = await login(adminA2.email), tWrkA = await login(wrkA.email), tAdminB = await login(adminB.email), tAdminH = await login(adminH.email),
    tCentral = await login(central.email);
  const evalElig = async (token: string, o: string, m: string) => call("POST", `/organizations/${o}/workers/${m}/eligibility/evaluate`, token);
  const cprReq = (r: { body: Json }) => ((r.body.requirements ?? []) as Json[]).find((x) => x.credentialTypeCode === "CPR") ?? {};
  let day = 3;
  async function newShift() {
    const now = new Date();
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + day++, 14);
    const s = await call("POST", `/organizations/${A}/shifts`, tAdminA, { careRecipientId: recipient, scheduledStart: new Date(start).toISOString(), scheduledEnd: new Date(start + 3 * HOUR).toISOString() });
    return s.body.shift?.id as string;
  }
  const assign = (shift: string, m = anaA) => call("POST", `/organizations/${A}/shifts/${shift}/assignments`, tAdminA, { organizationWorkerMembershipId: m });
  const accept = (shift: string) => call("POST", `/organizations/${A}/me/shifts/${shift}/respond`, tAna, { decision: "accepted" });
  const checkIn = (shift: string) => call("POST", `/organizations/${A}/shifts/${shift}/check-in`, tAna, { verificationMethodCode: "CAREGIVER_SESSION" });

  // ------------------------------------------------------------------------------- 1. Valores por defecto y permisos
  const sw = (await q<{ code: string; enabled: boolean }>(`SELECT code, enabled FROM platform_feature_switches ORDER BY code`)).rows;
  check("D1. Interruptor CAREGIVER_WALLET_VERIFICATION creado y apagado; todos los interruptores apagados; ninguna organización con CARTERA_VERIFICACION",
    sw.some((s) => s.code === "CAREGIVER_WALLET_VERIFICATION") && sw.every((s) => !s.enabled)
      && (await q(`SELECT 1 FROM organization_features WHERE feature_code='CARTERA_VERIFICACION' AND enabled`)).rowCount === 0, sw);
  const priv = [
    await asUserErr(adminA.id, `SELECT * FROM caregiver_wallet_org_verifications`, [], A),
    await asUserErr(adminA.id, `SELECT * FROM assignment_wallet_basis`, [], A),
    await asUserErr(adminA.id, `INSERT INTO caregiver_wallet_org_verifications (organization_id) VALUES ($1)`, [A], A),
    await asUserErr(adminA.id, `UPDATE caregiver_wallet_org_verifications SET invalidated_at = NULL`, [], A),
    await asUserErr(adminA.id, `DELETE FROM assignment_wallet_basis`, [], A),
    await asUserErr(adminA.id, `SELECT public.app_wallet_verification_is_current($1)`, [randomUUID()], A),
    await asUserErr(adminA.id, `SELECT public.app_wallet_verification_enabled_for($1)`, [A], A),
    await asUserErr(adminA.id, `SELECT public.app_wallet_invalidate_verifications(ARRAY[$1]::uuid[], 'GRANT_REVOKED', false)`, [randomUUID()], A),
    await asUserErr(adminA.id, `SELECT public.app_wallet_org_actor_is_admin()`, [], A),
    await asUserErr(adminA.id, `UPDATE platform_feature_switches SET enabled = true`, [], A),
  ];
  check("D2. app_runtime no lee ni escribe verificaciones ni bases, no ejecuta funciones internas ni enciende interruptores", priv.every((m) => /permission denied/.test(m)), priv);
  const fnSec = (await q<{ name: string; definer: boolean; cfg: string | null; pub: boolean }>(`
    SELECT p.proname name, p.prosecdef definer, array_to_string(p.proconfig, ',') cfg, has_function_privilege('public', p.oid, 'EXECUTE') pub
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname='public'
       AND p.proname IN ('app_wallet_verification_feature_guard','app_wallet_verification_enabled_for','app_wallet_verification_is_current',
                         'app_wallet_invalidate_verifications','app_wallet_org_actor_is_admin','app_wallet_verifications_on_grant_revoked',
                         'app_wallet_verifications_on_credential_changed','app_wallet_verifications_on_file_changed','app_wallet_org_verify',
                         'app_wallet_org_annul_verification','app_wallet_org_verifications','app_wallet_org_pending_verifications',
                         'app_wallet_eligibility_basis','app_wallet_record_assignment_basis','app_wallet_assignment_basis_honored','app_wallet_my_verifications')`)).rows;
  const rls = (await q<{ f: boolean }>(`SELECT relforcerowsecurity f FROM pg_class WHERE relname IN ('caregiver_wallet_org_verifications','assignment_wallet_basis')`)).rows;
  check("D3. Las 16 funciones nuevas: SECURITY DEFINER, search_path fijo, sin PUBLIC; RLS forzada en las 2 tablas nuevas",
    fnSec.length === 16 && fnSec.every((f) => f.definer && (f.cfg ?? "").includes("search_path=pg_catalog, public") && !f.pub) && rls.length === 2 && rls.every((r) => r.f), fnSec.filter((f) => !f.definer || f.pub));

  // ------------------------------------------------------------------------------- 2. Línea base (todo apagado)
  const base = { anaA: await evalElig(tAdminA, A, anaA), beaA: await evalElig(tAdminA, A, beaA), anaH: await evalElig(tAdminH, H, anaH), anaB: await evalElig(tAdminB, B, anaB) };
  check("S1. Línea base con todo apagado: Ana no elegible en A, B y H (sin CPR de agencia); Bea elegible en A con su credencial de agencia",
    base.anaA.body.eligibilityStatus === "not_eligible" && base.anaB.body.eligibilityStatus === "not_eligible" && base.anaH.body.eligibilityStatus === "not_eligible"
      && base.beaA.body.eligibilityStatus === "eligible" && cprReq(base.beaA).source === undefined, [base.anaA.status, base.anaA.body.eligibilityStatus, base.beaA.body.eligibilityStatus]);

  // Preparación de la cartera (192): consentimiento aprobado solo en esta base, personas autorizadas, concesiones.
  await setSwitch("CAREGIVER_WALLET", true);
  await q(`UPDATE caregiver_legal_document_versions SET legal_approved = true, approved_by = 'Prueba automatizada', approved_at = now() WHERE document_kind='WALLET_SHARING'`);
  for (const [t, o, m, n] of [[tAdminA, A, adminAm, "Lcda. Ana Admin"], [tAdminA, A, supAm, "Sup. Pedro"], [tAdminB, B, adminBm, "Admin B"], [tAdminH, H, adminHm, "Admin Hogar"]] as const) {
    await call("POST", `/organizations/${o}/wallet-viewers`, t, { membershipId: m, authorized: true, professionalName: n });
  }
  const cred = (await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "CPR", expiresAt: "2030-01-01", issuingEntityName: "Emisor Ficticio" })).body.id as string;
  await call("POST", `/me/wallet/credentials/${cred}/files?filename=cpr.pdf`, tAna, pdf("v1"), "application/pdf");
  const bls = (await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "BLS" })).body.id as string;
  const grant = async (c: string, o: string, scope = "DOCUMENT") => (await call("POST", "/me/wallet/grants", tAna, { credentialId: c, organizationId: o, scope, consentVersion: "2026-12-borrador" })).body.id as string;
  let gA = await grant(cred, A); const gB = await grant(cred, B); const gH = await grant(cred, H); const gMeta = await grant(bls, A, "METADATA");
  const download = (t: string, o: string, g: string) => realFetch(`${base0}/organizations/${o}/workers/${anaW}/shared-credentials/${g}/download`, { headers: { Authorization: `Bearer ${t}` } }).then(async (r) => { await r.arrayBuffer(); return r.status; });
  const verify = (t: string, o: string, g: string, body: Json) => call("POST", `/organizations/${o}/workers/${anaW}/shared-credentials/${g}/verification`, t, body);
  check("S2. Preparación: credencial CPR con documento compartida con A, B y H (DOCUMENT) y BLS con A (METADATA)", !!cred && !!gA && !!gB && !!gH && !!gMeta, { gA, gB, gH, gMeta });

  // ------------------------------------------------------------------------------- 3. Doble interruptor e independientes
  const offA = await verify(tAdminA, A, gA, { decision: "approved" });
  await setSwitch("CAREGIVER_WALLET_VERIFICATION", true);
  const offFeature = await verify(tAdminA, A, gA, { decision: "approved" });
  const featA = await call("PUT", `/platform/organizations/${A}/features/CARTERA_VERIFICACION`, tCentral, { enabled: true, reason: "Prueba 193 agencia" });
  const featH = await call("PUT", `/platform/organizations/${H}/features/CARTERA_VERIFICACION`, tCentral, { enabled: true, reason: "Prueba 193 hogar" });
  const featI = await call("PUT", `/platform/organizations/${I}/features/CARTERA_VERIFICACION`, tCentral, { enabled: true, reason: "Prueba 193 independiente" });
  const featIdb = await (async () => { try { await q(`INSERT INTO organization_features (organization_id, feature_code, enabled) VALUES ($1,'CARTERA_VERIFICACION',true)`, [I]); return "OK"; } catch (e) { return (e as Error).message; } })();
  const listI = await call("GET", `/platform/organizations/${I}/features`, tCentral);
  check("V1. Doble interruptor: con solo la cartera encendida o sin la opción de la organización responde 404 NOT_AVAILABLE; Central la enciende en agencia y hogar",
    offA.status === 404 && offA.body.error === "NOT_AVAILABLE" && offFeature.status === 404 && featA.status === 200 && featH.status === 200, [offA.status, offFeature.status, featA.status, featH.status]);
  check("V2. Independientes excluidos (D4): Central no puede encenderla (API y base) y ni siquiera la ve en su lista",
    featI.status >= 400 && /FEATURE_NOT_AVAILABLE_FOR_MODALITY/.test(featIdb) && !((listI.body.features ?? []) as Json[]).some((f) => f.code === "CARTERA_VERIFICACION"), [featI.status, featIdb]);

  // ------------------------------------------------------------------------------- 4. Quién verifica (D2)
  const notOpened = await verify(tAdminA, A, gA, { decision: "approved" });
  const dlA = await download(tAdminA, A, gA);
  const badShape1 = await verify(tAdminA, A, gA, { decision: "approved", rejectionReason: "ILLEGIBLE" });
  const badShape2 = await verify(tAdminA, A, gA, { decision: "rejected" });
  const unauth = await verify(tAdminA2, A, gA, { decision: "approved" });
  const worker403 = await verify(tWrkA, A, gA, { decision: "approved" });
  const caregiverSelf = await verify(tAna, A, gA, { decision: "approved" });
  const cross = await verify(tAdminB, B, gA, { decision: "approved" });
  const meta = await verify(tAdminA, A, gMeta, { decision: "approved" });
  const plat = await asUserErr(central.id, `SELECT public.app_wallet_org_verify($1,$2,'approved',NULL,NULL)`, [anaW, gA], A, true);
  check("V3. Solo verifica quien ABRIÓ la versión vigente (409 WALLET_VERIFICATION_DOCUMENT_NOT_OPENED antes de descargarla)", notOpened.status === 409 && notOpened.body.error === "WALLET_VERIFICATION_DOCUMENT_NOT_OPENED" && dlA === 200, [notOpened.status, dlA]);
  check("V4. No verifican: administración no autorizada, trabajadora, la propia cuidadora (403), otra organización (404), ETNARA Plataforma; con alcance METADATA, 403",
    unauth.status === 403 && worker403.status === 403 && caregiverSelf.status === 403 && cross.status === 404 && /WALLET_ORG_VIEWER_REQUIRED|WALLET_VERIFICATION_NOT_AVAILABLE/.test(plat)
      && meta.status === 403 && meta.body.error === "WALLET_GRANT_SCOPE_METADATA", [unauth.status, worker403.status, caregiverSelf.status, cross.status, plat, meta.status]);
  check("V5. Aprobar no admite motivo de rechazo y rechazar lo exige (400)", badShape1.status === 400 && badShape2.status === 400, [badShape1.status, badShape2.status]);
  const ok = await verify(tAdminA, A, gA, { decision: "approved", notes: "Nota privada de la agencia" });
  check("V6. Verificación aprobada: kind ORGANIZATION_DOCUMENT_REVIEW y aviso explícito de que NO es una acreditación profesional oficial",
    ok.status === 201 && ok.body.kind === "ORGANIZATION_DOCUMENT_REVIEW" && /no es una acreditación profesional oficial/i.test(ok.body.notice ?? ""), ok.body);
  const vA1 = ok.body.id as string;
  const mine = await call("GET", "/me/wallet/verifications", tAna);
  const mineItem = ((mine.body.items ?? []) as Json[]).find((x) => x.id === vA1);
  check("V7. La cuidadora ve organización, decisión, estado CURRENT, quién (nombre profesional y rol) y el aviso; nunca las notas privadas; recibe aviso",
    mine.status === 200 && mineItem?.state === "CURRENT" && mineItem?.verifiedBy?.name === "Lcda. Ana Admin" && !JSON.stringify(mine.body).includes("Nota privada")
      && /acreditación/.test(mine.body.notice ?? "") && (await notes(ana.id, "WALLET_VERIFICATION_APPROVED")) === "1", mineItem);

  // ------------------------------------------------------------------------------- 5. Motor de elegibilidad
  const eA = await evalElig(tAdminA, A, anaA), eB = await evalElig(tAdminB, B, anaB), eBea = await evalElig(tAdminA, A, beaA);
  check("E1. Con la verificación vigente, Ana es elegible en A: CPR cumplido por la cartera (OK_WALLET_VERIFIED, source wallet)",
    eA.body.eligibilityStatus === "eligible" && cprReq(eA).reason === "OK_WALLET_VERIFIED" && cprReq(eA).source === "wallet", cprReq(eA));
  check("E2. Aislamiento: la verificación de A no cuenta en B (Ana sigue no elegible en B, sin campo source)",
    eB.body.eligibilityStatus === "not_eligible" && cprReq(eB).source === undefined, cprReq(eB));
  check("E3. La credencial de la agencia mantiene prioridad: Bea sigue elegible por su credencial (sin source)", eBea.body.eligibilityStatus === "eligible" && cprReq(eBea).source === undefined && cprReq(eBea).reason === "OK", cprReq(eBea));
  const crossBasis = await asUser<{ n: string }>(adminB.id, `SELECT count(*) n FROM public.app_wallet_eligibility_basis($1)`, [anaA], B);
  const directSql = await asUserErr(adminA.id, `SELECT count(*) FROM caregiver_wallet_org_verifications`, [], A);
  check("E4. Ni desde B con la relación de A se obtiene la base, ni A puede leer las verificaciones directamente", crossBasis.rows[0].n === "0" && /permission denied/.test(directSql), [crossBasis.rows[0].n, directSql]);
  const hBefore = await evalElig(tAdminH, H, anaH);
  await download(tAdminH, H, gH);
  const vH = await verify(tAdminH, H, gH, { decision: "approved" });
  const hAfter = await evalElig(tAdminH, H, anaH);
  check("E5. Hogares: el hogar verifica su copia y Ana pasa de no elegible a elegible allí", hBefore.body.eligibilityStatus === "not_eligible" && vH.status === 201 && hAfter.body.eligibilityStatus === "eligible" && cprReq(hAfter).source === "wallet", [hBefore.body.eligibilityStatus, vH.status, hAfter.body.eligibilityStatus]);
  const pend = await call("GET", `/organizations/${B}/wallet-verifications/pending`, tAdminB);
  check("E6. B (sin la opción encendida) no puede listar pendientes (404); su concesión no cuenta", pend.status === 404, pend.status);

  // ------------------------------------------------------------------------------- 6. D1: revocación con asignación existente
  const s1 = await newShift();
  const a1 = await assign(s1);
  const acc1 = await accept(s1);
  const basis1 = (await q<{ verification_id: string }>(`SELECT verification_id FROM assignment_wallet_basis WHERE assignment_id=$1`, [a1.body.assignment?.id ?? a1.body.id])).rows;
  check("R1. Asignar con la verificación vigente funciona y guarda su base (D1)", a1.status === 201 && acc1.status === 200 && basis1.length === 1 && basis1[0].verification_id === vA1, [a1.status, acc1.status, basis1]);
  const affectedBefore = (await allNotes("WALLET_VERIFICATION_ASSIGNMENTS_AFFECTED")).length;
  const rv = await call("DELETE", `/me/wallet/grants/${gA}`, tAna);
  const vRow = (await q<{ invalidation_reason: string; blocks_existing: boolean }>(`SELECT invalidation_reason, blocks_existing FROM caregiver_wallet_org_verifications WHERE id=$1`, [vA1])).rows[0];
  const affected = (await allNotes("WALLET_VERIFICATION_ASSIGNMENTS_AFFECTED")).slice(affectedBefore);
  const weRow = (await q<{ s: string }>(`SELECT eligibility_status::text s FROM worker_eligibility WHERE organization_worker_membership_id=$1`, [anaA])).rows[0];
  const s2 = await newShift();
  const a2 = await assign(s2);
  const eAfter = await evalElig(tAdminA, A, anaA);
  const ci1 = await checkIn(s1);
  const st1 = (await q<{ status: string; rs: string }>(`SELECT s.status, a.response_status rs FROM shifts s JOIN assignments a ON a.shift_id = s.id WHERE s.id=$1`, [s1])).rows[0];
  check("R2. Revocar deja la verificación HISTÓRICA (GRANT_REVOKED) sin bloquear lo existente y marca la elegibilidad guardada como pendiente", rv.status === 204 && vRow.invalidation_reason === "GRANT_REVOKED" && !vRow.blocks_existing && weRow?.s === "pending", [vRow, weRow]);
  check("R3. Aviso a la administración de A: una asignación futura dependía de esa verificación", affected.length >= 1 && affected.every((n) => n.organization_id === A) && affected.some((n) => n.user_id === adminA.id), affected.length);
  check("R4. Asignaciones NUEVAS ya no la usan: Ana no elegible y asignarla de nuevo se rechaza", eAfter.body.eligibilityStatus === "not_eligible" && a2.status >= 400 && a2.status < 500, [eAfter.body.eligibilityStatus, a2.status, a2.body.error]);
  check("R5. D1 · A: la asignación YA HECHA no se cancela y su inicio se acepta con la base guardada", ci1.status === 201 && st1.rs === "accepted" && st1.status !== "cancelled", [ci1.status, ci1.body.error, st1]);

  // ------------------------------------------------------------------------------- 7. Excepciones de D1
  gA = await grant(cred, A);
  await download(tAdminA, A, gA);
  const vA2 = (await verify(tAdminA, A, gA, { decision: "approved" })).body.id as string;
  const sh3 = await newShift(); await assign(sh3); await accept(sh3);
  const s4 = await newShift(); await assign(s4); await accept(s4);
  const supAnnul = await call("POST", `/organizations/${A}/wallet-verifications/${vA2}/annul`, tSupA, { reason: "FRAUD_CONFIRMED" });
  const annul = await call("POST", `/organizations/${A}/wallet-verifications/${vA2}/annul`, tAdminA, { reason: "FRAUD_CONFIRMED" });
  const ci3 = await checkIn(sh3);
  const annulRow = (await q<{ invalidation_reason: string; blocks_existing: boolean }>(`SELECT invalidation_reason, blocks_existing FROM caregiver_wallet_org_verifications WHERE id=$1`, [vA2])).rows[0];
  check("X1. Fraude confirmado: solo ORGANIZATION_ADMIN autorizada anula (supervisión 403); la asignación existente YA NO puede iniciarse",
    supAnnul.status === 403 && annul.status === 200 && annulRow.invalidation_reason === "FRAUD_CONFIRMED" && annulRow.blocks_existing && ci3.status === 409 && ci3.body.error === "WORKER_NOT_ELIGIBLE_NOT_ELIGIBLE",
    [supAnnul.status, annul.status, annulRow, ci3.status, ci3.body.error]);
  check("X2. La anulación queda auditada y la cuidadora recibe el aviso; su vista muestra ANNULLED",
    (await q(`SELECT 1 FROM audit_log WHERE action='CAREGIVER_WALLET_VERIFICATION_ANNULLED' AND entity_id=$1`, [vA2])).rowCount === 1 && (await notes(ana.id, "WALLET_VERIFICATION_ANNULLED")) === "1"
      && ((await call("GET", "/me/wallet/verifications", tAna)).body.items as Json[]).some((x) => x.id === vA2 && x.state === "ANNULLED"), vA2);
  // Impedimento legal sobre una verificación ya histórica por revocación.
  gA = await grant(cred, A);
  await download(tAdminA, A, gA);
  const vA3 = (await verify(tAdminA, A, gA, { decision: "approved" })).body.id as string;
  const s5 = await newShift(); await assign(s5); await accept(s5);
  await call("DELETE", `/me/wallet/grants/${gA}`, tAna);
  const legal = await call("POST", `/organizations/${A}/wallet-verifications/${vA3}/annul`, tAdminA, { reason: "LEGAL_IMPEDIMENT" });
  const ci5 = await checkIn(s5);
  check("X3. Impedimento legal sobre una verificación ya histórica: también deja de valer para la asignación existente", legal.status === 200 && ci5.status === 409, [legal.status, ci5.status]);
  // Vencimiento: la base guardada no vale si la credencial venció (fecha copiada al verificar).
  gA = await grant(cred, A);
  await download(tAdminA, A, gA);
  const vA4 = (await verify(tAdminA, A, gA, { decision: "approved" })).body.id as string;
  const s6 = await newShift(); await assign(s6); await accept(s6);
  await q(`UPDATE caregiver_wallet_org_verifications SET snap_expires_at = current_date - 1 WHERE id=$1`, [vA4]);
  await q(`UPDATE caregiver_wallet_credentials SET expires_at = current_date - 1 WHERE id=$1`, [cred]);
  const ci6 = await checkIn(s6);
  const v4Row = (await q<{ invalidation_reason: string }>(`SELECT invalidation_reason FROM caregiver_wallet_org_verifications WHERE id=$1`, [vA4])).rows[0];
  check("X4. Vencimiento: con la credencial vencida, ni la verificación ni la base guardada valen (inicio 409)", ci6.status === 409 && v4Row.invalidation_reason === "CREDENTIAL_CHANGED", [ci6.status, v4Row]);
  await q(`UPDATE caregiver_wallet_credentials SET expires_at = '2030-01-01' WHERE id=$1`, [cred]);

  // ------------------------------------------------------------------------------- 8. D5, fin de relación, suspensión, sustitución
  await download(tAdminA, A, gA);
  const vA5 = (await verify(tAdminA, A, gA, { decision: "approved" })).body.id as string;
  const e5 = await evalElig(tAdminA, A, anaA);
  const vA6r = await verify(tAdminA, A, gA, { decision: "approved" });
  const openCount = (await q<{ n: string }>(`SELECT count(*) n FROM caregiver_wallet_org_verifications WHERE grant_id=$1 AND invalidated_at IS NULL`, [gA])).rows[0].n;
  const sup5 = (await q<{ invalidation_reason: string }>(`SELECT invalidation_reason FROM caregiver_wallet_org_verifications WHERE id=$1`, [vA5])).rows[0];
  check("C1. Verificar de nuevo sustituye a la anterior (SUPERSEDED): una sola abierta por concesión", e5.body.eligibilityStatus === "eligible" && vA6r.status === 201 && openCount === "1" && sup5.invalidation_reason === "SUPERSEDED", [openCount, sup5]);
  const vA6 = vA6r.body.id as string;
  const patch = await call("PATCH", `/me/wallet/credentials/${cred}`, tAna, { issuingEntityName: "Otro Emisor Ficticio" });
  const r6 = (await q<{ invalidation_reason: string }>(`SELECT invalidation_reason FROM caregiver_wallet_org_verifications WHERE id=$1`, [vA6])).rows[0];
  const e6 = await evalElig(tAdminA, A, anaA);
  check("C2. D5: cambiar el emisor deja la verificación HISTÓRICA (CREDENTIAL_CHANGED) y deja de contar", (patch.status === 200 || patch.status === 204) && r6.invalidation_reason === "CREDENTIAL_CHANGED" && e6.body.eligibilityStatus === "not_eligible", [patch.status, r6, e6.body.eligibilityStatus]);
  await download(tAdminA, A, gA);
  const vA7 = (await verify(tAdminA, A, gA, { decision: "approved" })).body.id as string;
  const upV2 = await call("POST", `/me/wallet/credentials/${cred}/files?filename=cpr-v2.pdf`, tAna, pdf("v2"), "application/pdf");
  const r7 = (await q<{ invalidation_reason: string }>(`SELECT invalidation_reason FROM caregiver_wallet_org_verifications WHERE id=$1`, [vA7])).rows[0];
  const stale = await verify(tAdminA, A, gA, { decision: "approved" });
  check("C3. D5: una versión nueva del documento deja la verificación HISTÓRICA (FILE_REPLACED) y exige abrir la nueva versión antes de verificar",
    upV2.status === 201 && r7.invalidation_reason === "FILE_REPLACED" && stale.status === 409 && stale.body.error === "WALLET_VERIFICATION_DOCUMENT_NOT_OPENED", [upV2.status, r7, stale.status]);
  await download(tAdminA, A, gA);
  const vA8 = (await verify(tAdminA, A, gA, { decision: "approved" })).body.id as string;
  await q(`UPDATE organizations SET status='suspended' WHERE id=$1`, [A]);
  const susp = await asUser<{ n: string }>(adminA.id, `SELECT count(*) n FROM public.app_wallet_eligibility_basis($1)`, [anaA], A);
  const r8s = (await q<{ invalidated_at: Date | null }>(`SELECT invalidated_at FROM caregiver_wallet_org_verifications WHERE id=$1`, [vA8])).rows[0];
  await q(`UPDATE organizations SET status='active' WHERE id=$1`, [A]);
  const back = await evalElig(tAdminA, A, anaA);
  check("C4. Organización suspendida: la verificación no cuenta (sin invalidarla) y vuelve al reactivarla", susp.rows[0].n === "0" && r8s.invalidated_at === null && back.body.eligibilityStatus === "eligible", [susp.rows[0].n, back.body.eligibilityStatus]);
  await q(`UPDATE organization_worker_memberships SET status='inactive' WHERE id=$1`, [anaA]);
  const r8 = (await q<{ invalidation_reason: string }>(`SELECT invalidation_reason FROM caregiver_wallet_org_verifications WHERE id=$1`, [vA8])).rows[0];
  await q(`UPDATE organization_worker_memberships SET status='active' WHERE id=$1`, [anaA]);
  const afterReact = await evalElig(tAdminA, A, anaA);
  check("C5. Fin de la relación laboral: WORK_RELATIONSHIP_ENDED; al reactivarla la verificación no vuelve (hace falta concesión y verificación nuevas)",
    r8.invalidation_reason === "WORK_RELATIONSHIP_ENDED" && afterReact.body.eligibilityStatus === "not_eligible", [r8, afterReact.body.eligibilityStatus]);
  const hist = await call("GET", `/organizations/${A}/workers/${anaW}/wallet-verifications`, tAdminA);
  const states = ((hist.body.items ?? []) as Json[]).map((x) => x.state);
  check("C6. El historial de A conserva TODAS las verificaciones como evidencia (ninguna vigente ahora) con sus notas privadas y el aviso",
    hist.status === 200 && states.length >= 8 && states.every((s) => s === "HISTORICAL") && JSON.stringify(hist.body).includes("Nota privada") && /acreditación/.test(hist.body.notice ?? ""), states);
  const histB = await call("GET", `/organizations/${B}/workers/${anaW}/wallet-verifications`, tAdminB);
  check("C7. B no ve nada de A en su historial", histB.status === 200 && (histB.body.items ?? []).length === 0, histB.body.items?.length);

  // ------------------------------------------------------------------------------- 9. Rechazo, concurrencia
  gA = await grant(cred, A);
  await download(tAdminA, A, gA);
  const rej = await verify(tAdminA, A, gA, { decision: "rejected", rejectionReason: "ILLEGIBLE" });
  const eRej = await evalElig(tAdminA, A, anaA);
  check("K1. Un rechazo nunca cuenta; la cuidadora recibe el aviso con el motivo de la lista cerrada", rej.status === 201 && eRej.body.eligibilityStatus === "not_eligible" && (await notes(ana.id, "WALLET_VERIFICATION_REJECTED")) === "1", [rej.status, eRej.body.eligibilityStatus]);
  const par = await Promise.all(Array.from({ length: 8 }, async () => {
    const c = await rtPool.connect();
    try { await asCtx(c, adminA.id, `SELECT public.app_wallet_org_verify($1,$2,'approved',NULL,NULL)`, [anaW, gA], A); return "OK"; } catch (e) { return (e as Error).message; } finally { c.release(); }
  }));
  const open = (await q<{ n: string }>(`SELECT count(*) n FROM caregiver_wallet_org_verifications WHERE grant_id=$1 AND invalidated_at IS NULL`, [gA])).rows[0].n;
  check("K2. 8 verificaciones simultáneas de la misma concesión: todas correctas y exactamente 1 abierta", par.every((x) => x === "OK") && open === "1", { par, open });
  // Carrera asignación ↔ revocación: ninguna asignación nueva queda apoyada en una verificación revocada antes.
  const races: Json[] = [];
  for (let i = 0; i < 6; i++) {
    const shift = await newShift();
    const [ar, rr] = await Promise.all([assign(shift), call("DELETE", `/me/wallet/grants/${gA}`, tAna)]);
    const rowsB = (await q<{ assigned: Date; inv: Date | null }>(`SELECT a.created_at assigned, v.invalidated_at inv FROM assignment_wallet_basis b
        JOIN assignments a ON a.id = b.assignment_id JOIN caregiver_wallet_org_verifications v ON v.id = b.verification_id WHERE a.shift_id=$1`, [shift])).rows;
    races.push({ ar: ar.status, rr: rr.status, ok: rr.status === 204 && (ar.status === 201 ? rowsB.length === 1 && (rowsB[0].inv === null || rowsB[0].inv >= rowsB[0].assigned) : rowsB.length === 0) });
    gA = await grant(cred, A); await download(tAdminA, A, gA); await verify(tAdminA, A, gA, { decision: "approved" });
  }
  check("K3. 6 carreras asignación ↔ revocación: o se asigna antes (con base) o se rechaza; nunca una base posterior a la revocación", races.every((r) => r.ok), races);

  // ------------------------------------------------------------------------------- 10. Apagado = resultado idéntico
  const strip = (r: { body: Json }) => JSON.stringify({ s: r.body.eligibilityStatus, req: r.body.requirements });
  await setSwitch("CAREGIVER_WALLET_VERIFICATION", false);
  const off1 = { anaA: await evalElig(tAdminA, A, anaA), beaA: await evalElig(tAdminA, A, beaA), anaH: await evalElig(tAdminH, H, anaH), anaB: await evalElig(tAdminB, B, anaB) };
  await setSwitch("CAREGIVER_WALLET_VERIFICATION", true);
  const onAgain = await evalElig(tAdminA, A, anaA);
  await call("PUT", `/platform/organizations/${A}/features/CARTERA_VERIFICACION`, tCentral, { enabled: false, reason: "Prueba 193 apagar" });
  const offOrg = await evalElig(tAdminA, A, anaA);
  check("N1. Con el interruptor de plataforma apagado, la elegibilidad de agencias y hogares es IDÉNTICA a la línea base (aunque haya verificaciones vigentes)",
    strip(off1.anaA) === strip(base.anaA) && strip(off1.beaA) === strip(base.beaA) && strip(off1.anaH) === strip(base.anaH) && strip(off1.anaB) === strip(base.anaB),
    { a: [strip(off1.anaA), strip(base.anaA)] });
  check("N2. Al volver a encenderlo cuenta de nuevo; apagando la opción de la organización vuelve a la línea base", onAgain.body.eligibilityStatus === "eligible" && strip(offOrg) === strip(base.anaA), [onAgain.body.eligibilityStatus, strip(offOrg)]);
  await call("PUT", `/platform/organizations/${A}/features/CARTERA_VERIFICACION`, tCentral, { enabled: true, reason: "Prueba 193 encender" });

  // ------------------------------------------------------------------------------- 11. Control negativo
  const original = (await q<{ def: string }>(`SELECT pg_get_functiondef('public.app_wallet_verification_is_current(uuid)'::regprocedure) def`)).rows[0].def;
  async function revokedNeverCounts() {
    const c = (await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "CPR", expiresAt: "2031-01-01" })).body.id as string;
    await call("POST", `/me/wallet/credentials/${c}/files?filename=n.pdf`, tAna, pdf("n"), "application/pdf");
    const g = await grant(c, B);
    await call("PUT", `/platform/organizations/${B}/features/CARTERA_VERIFICACION`, tCentral, { enabled: true, reason: "Prueba 193 B" });
    await download(tAdminB, B, g); await verify(tAdminB, B, g, { decision: "approved" });
    await call("DELETE", `/me/wallet/grants/${g}`, tAna);
    const e = await evalElig(tAdminB, B, anaB);
    await call("PUT", `/platform/organizations/${B}/features/CARTERA_VERIFICACION`, tCentral, { enabled: false, reason: "Prueba 193 B off" });
    return e.body.eligibilityStatus === "not_eligible";
  }
  const before = await revokedNeverCounts();
  await q(`CREATE OR REPLACE FUNCTION public.app_wallet_verification_is_current(p_verification uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$ SELECT true $$`);
  await q(`CREATE OR REPLACE FUNCTION public.app_wallet_eligibility_basis(p_membership uuid) RETURNS TABLE (credential_type_id uuid, verification_id uuid, credential_id uuid, expires_at date)
           LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
           SELECT v.credential_type_id, v.id, v.credential_id, v.snap_expires_at FROM public.organization_worker_memberships owm
             JOIN public.caregiver_wallet_org_verifications v ON v.worker_id = owm.worker_id AND v.organization_id = owm.organization_id
            WHERE owm.id = p_membership AND v.decision = 'approved' AND public.app_wallet_verification_is_current(v.id) $$`);
  const sabotaged = await revokedNeverCounts();
  await q(original);
  

  check("Z1. Control negativo: con la comprobación de vigencia saboteada, una verificación revocada vuelve a contar (la prueba FALLA); restaurada, pasa",
    before && !sabotaged, { before, sabotaged });

  // ------------------------------------------------------------------------------- 12. Higiene
  check("H1. Ningún 500 en todo el recorrido", errors500.length === 0, errors500);
  const leak = logged.filter((l) => /wallet\/[0-9a-f-]{36}/.test(l) || l.includes(ana.email) || /X-Amz-Signature/.test(l) || l.includes("Nota privada"));
  check("H2. Los logs no contienen claves del almacenamiento, URLs firmadas, correos ni notas privadas", leak.length === 0, leak.slice(0, 3));

  // ------------------------------------------------------------------------------- resultado
  server.close(); await pool.end().catch(() => undefined); await rtPool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE IF EXISTS ${own} WITH (FORCE)`); await srv.end(); moto.kill();
  const failed = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"}  ${r.check}${r.pass ? "" : `\n      ${r.detail.slice(0, 600)}`}\n`);
  process.stdout.write(`\n193 caregiver wallet verification: ${results.length - failed.length}/${results.length} passed\n`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { process.stdout.write(`FATAL ${(e as Error).stack}\n`); process.exit(1); });
