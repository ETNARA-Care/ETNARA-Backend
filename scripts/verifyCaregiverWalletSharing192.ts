/**
 * 192 · ETNARA Perfil Profesional, PR 3a: consentimiento, acceso de la organización y revocación. 6-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable, S3 local (moto, nunca un servicio alojado), ningún correo real. App real
 * por HTTP como app_runtime, más consultas directas como app_runtime para la RLS y las funciones.
 *
 * Cubre: permisos y valores por defecto (todo apagado, texto WALLET_SHARING sin aprobación legal, Ley 300 y
 * antecedentes apagados); interruptor apagado (conceder, ver y descargar se niegan; consultar y revocar funcionan);
 * la aprobación legal bloquea conceder; versión de consentimiento; solo organizaciones con relación laboral activa;
 * personas autorizadas (solo ORGANIZATION_ADMIN autoriza, solo administración o supervisión activas, auditado,
 * avisado); matriz de acceso (autorizadas, no autorizadas, trabajadora, familia, otra organización, ETNARA
 * Plataforma, otra cuidadora, la propia cuidadora); alcance METADATA frente a DOCUMENT y solo la versión vigente;
 * descarga de 60 s en modo attachment; trazabilidad (organización, persona y rol en cada vista y descarga; registro
 * para el cuidador sin datos de la persona); avisos al conceder y al revocar sin tipo de credencial; revocación
 * inmediata sin tocar membresías ni turnos; historial; restablecer con la versión vigente; cambio de alcance; revocar
 * todo; revocación al terminar la relación laboral (reactivarla no devuelve nada); organización suspendida o archivada; nombre
 * profesional de quien mira en el registro; pérdida del rol o de la membresía;
 * borrado de la credencial; cierre de cuenta; tipos restringidos; concurrencia; ningún 500; control negativo.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyCaregiverWalletSharing192.ts
 *   opcional: WALLET_TEST_S3_PORT (4572), PHOTO_TEST_PYTHON (python con moto[server]).
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { closeHttpServer, endPoolFully, startLocalS3, stopChildProcess, TestCleanup, startS3HoldProxy, withDeadline } from "./lib/closeTestResources.js";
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
/** Cada recurso se registra al crearse y se cierra también si una prueba falla (scripts/lib/closeTestResources.ts). */
const cleanup = new TestCleanup();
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
  const s3Port = Number(process.env.WALLET_TEST_S3_PORT ?? 4572);
  const { child: moto, endpoint } = await startLocalS3(s3Port);
  cleanup.add("procesos", "S3 local (moto)", () => stopChildProcess(moto));
  // Proxy de prueba delante de moto: permite retener una lectura de S3 a mitad de la transmisión (X4, X5).
  const s3Proxy = await startS3HoldProxy(endpoint);
  cleanup.add("conexiones", "proxy de S3", () => closeHttpServer(s3Proxy.server));
  const bucket = `etnara-w192-${randomBytes(4).toString("hex")}`;
  const s3 = new S3Client({ endpoint, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
  cleanup.add("conexiones", "cliente S3 de la prueba", async () => { s3.destroy(); });
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  Object.assign(process.env, {
    STORAGE_ENDPOINT: s3Proxy.endpoint, STORAGE_REGION: "us-east-1", STORAGE_BUCKET: bucket,
    STORAGE_ACCESS_KEY_ID: "test", STORAGE_SECRET_ACCESS_KEY: "test", STORAGE_FORCE_PATH_STYLE: "true",
  });

  // ------------------------------------------------------------ base propia
  const own = `etnara_w192_${randomBytes(4).toString("hex")}`;
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  let ownDbCreated = false;
  cleanup.add("bases", "base ficticia", async () => { if (ownDbCreated) await srv.query(`DROP DATABASE IF EXISTS ${own} WITH (FORCE)`); await srv.end(); });
  await srv.query(`CREATE DATABASE ${own}`);
  ownDbCreated = true;
  const ownUrl = new URL(serverUrl!); ownUrl.pathname = `/${own}`; const adminUrl = ownUrl.toString();
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  cleanup.add("conexiones", "cliente de administración", () => db.end());
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  const rt = new pg.Client({ connectionString: u.toString() }); await rt.connect();
  cleanup.add("conexiones", "cliente app_runtime", () => rt.end());
  const rtPool = new pg.Pool({ connectionString: u.toString(), max: 20 });
  cleanup.add("conexiones", "pool app_runtime", () => endPoolFully(rtPool));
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
  cleanup.add("conexiones", "pool de la app", () => endPoolFully(pool).catch(() => undefined));
  const server = createApp().listen(0);
  cleanup.add("conexiones", "servidor HTTP", () => closeHttpServer(server));
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const errors500: string[] = [];
  async function call(method: string, path: string, token: string, body?: Json | Buffer, contentType?: string) {
    const isBuf = Buffer.isBuffer(body);
    const res = await realFetch(base + path, { method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": contentType ?? "application/json" } : {}) },
      body: body === undefined ? undefined : isBuf ? new Uint8Array(body as Buffer) : JSON.stringify(body) });
    let json: Json = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
    if (res.status >= 500) errors500.push(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} ${res.status}`);
    return { status: res.status, body: json, cache: res.headers.get("cache-control") };
  }
  const email = (k: string) => `w192-${k}-${tag}@example.invalid`;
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

  // Agencia A: administración autorizada (adminA), otra administración NO autorizada (adminA2), supervisión que se
  // autoriza (supA) y otra que no (supA2), una trabajadora sin rol de gestión (wrkA) y una familia.
  // Agencia B: administración autorizada (adminB). Agencia C: sin relación con Ana.
  // Ana: cuidadora con relación laboral activa en A y B. Bea: otra cuidadora en A. Dora: cuidadora para el cierre.
  const A = await org(`Agencia Ficticia A ${tag}`), B = await org(`Agencia Ficticia B ${tag}`), C = await org(`Agencia Ficticia C ${tag}`);
  const adminA = await user("admina"); const adminAm = await member(adminA, A, ["ORGANIZATION_ADMIN"]);
  const adminA2 = await user("admina2"); await member(adminA2, A, ["ORGANIZATION_ADMIN"]);
  const supA = await user("supa"); const supAm = await member(supA, A, ["SUPERVISOR"]);
  const supA2 = await user("supa2"); await member(supA2, A, ["SUPERVISOR"]);
  const wrkA = await user("wrka"); const wrkAm = await member(wrkA, A, ["WORKER"]);
  const fam = await user("familia"); await member(fam, A, ["FAMILY"]);
  const adminB = await user("adminb"); const adminBm = await member(adminB, B, ["ORGANIZATION_ADMIN"]);
  const adminC = await user("adminc"); const adminCm = await member(adminC, C, ["ORGANIZATION_ADMIN"]);
  const ana = await user("ana"); const anaAm = await member(ana, A, ["WORKER"]);
  const anaW = await worker(ana, "Ana Ficticia"); const anaOwmA = await owm(anaW, A); await owm(anaW, B);
  const bea = await user("bea"); await member(bea, A, ["WORKER"]); const beaW = await worker(bea, "Bea Ficticia"); await owm(beaW, A);
  const dora = await user("dora"); const doraW = await worker(dora, "Dora Ficticia"); const doraOwm = await owm(doraW, A);
  const platform = await user("plataforma");
  // Un turno existente de Ana (la revocación no debe tocarlo).
  const shiftsBefore = (await q<{ n: string }>(`SELECT count(*) n FROM assignments`)).rows[0].n;

  // ------------------------------------------------------------------------------- 1. Permisos y valores por defecto
  const sw = (await q<{ n: string }>(`SELECT count(*) n FROM platform_feature_switches WHERE enabled`)).rows[0].n;
  const legal = (await q<{ version: string; is_current: boolean; legal_approved: boolean }>(`SELECT version, is_current, legal_approved FROM caregiver_legal_document_versions WHERE document_kind='WALLET_SHARING'`)).rows;
  const restr = (await q<{ n: string }>(`SELECT count(*) n FROM credential_types WHERE code IN ('LEY_300','BACKGROUND_CHECK') AND NOT wallet_enabled AND wallet_sensitivity='restricted'`)).rows[0].n;
  check("D1. Todo apagado: ningún interruptor encendido; WALLET_SHARING vigente SIN aprobación legal; Ley 300 y antecedentes apagados",
    sw === "0" && legal.length === 1 && legal[0].is_current && !legal[0].legal_approved && restr === "2", { sw, legal, restr });
  const priv = [
    await asUserErr(ana.id, `INSERT INTO caregiver_wallet_grants (worker_id, credential_id, organization_id, scope, consent_version, granted_by_user_id) VALUES ($1,$1,$2,'DOCUMENT','x',$3)`, [anaW, A, ana.id]),
    await asUserErr(ana.id, `UPDATE caregiver_wallet_grants SET revoked_at = NULL`), await asUserErr(ana.id, `DELETE FROM caregiver_wallet_grants`),
    await asUserErr(ana.id, `SELECT worker_id FROM caregiver_wallet_grants`), await asUserErr(ana.id, `SELECT granted_by_user_id FROM caregiver_wallet_grants`),
    await asUserErr(adminA.id, `INSERT INTO caregiver_wallet_org_viewers (organization_id, organization_membership_id, granted_by_user_id) VALUES ($1,$2,$3)`, [A, adminAm, adminA.id], A),
    await asUserErr(adminA.id, `UPDATE caregiver_wallet_org_viewers SET revoked_at = NULL`, [], A), await asUserErr(adminA.id, `DELETE FROM caregiver_wallet_org_viewers`, [], A),
    await asUserErr(ana.id, `SELECT organization_id FROM caregiver_wallet_events`), await asUserErr(ana.id, `SELECT actor_role FROM caregiver_wallet_events`),
    await asUserErr(adminA.id, `SELECT public.app_wallet_org_actor_role()`, [], A), await asUserErr(ana.id, `SELECT public.app_wallet_revoke_grant_internal($1,'CAREGIVER','CAREGIVER')`, [randomUUID()]),
    await asUserErr(ana.id, `SELECT public.app_wallet_grant_notify($1,'WALLET_GRANT_CREATED')`, [randomUUID()]), await asUserErr(ana.id, `SELECT public.app_wallet_owner_locked()`),
    await asUserErr(ana.id, `SELECT * FROM public.app_wallet_org_notify_users($1)`, [A]),
    await asUserErr(ana.id, `SELECT actor_name FROM caregiver_wallet_events`), await asUserErr(ana.id, `SELECT public.app_wallet_org_operational($1)`, [A]),
    await asUserErr(adminA.id, `SELECT public.app_wallet_org_actor_name()`, [], A),
    await asUserErr(ana.id, `UPDATE caregiver_legal_document_versions SET legal_approved = true`),
  ];
  check("D2. app_runtime no escribe concesiones ni autorizaciones, no ve dueño ni autor de una concesión, ni organización/rol del evento, ni funciones internas, ni puede aprobar el texto legal",
    priv.every((m) => /permission denied/.test(m)), priv);
  const fnSec = (await q<{ name: string; definer: boolean; cfg: string | null; pub: boolean }>(`
    SELECT p.proname name, p.prosecdef definer, array_to_string(p.proconfig, ',') cfg, has_function_privilege('public', p.oid, 'EXECUTE') pub
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname='public'
       AND p.proname IN ('app_wallet_org_actor_role','app_wallet_org_notify_users','app_wallet_grant_notify','app_wallet_grant_log','app_wallet_revoke_grant_internal',
                         'app_wallet_owner_locked','app_wallet_sharing_organizations','app_wallet_grant','app_wallet_revoke_grant','app_wallet_revoke_organization',
                         'app_wallet_access_log','app_wallet_my_grants','app_wallet_org_shared_credentials','app_wallet_org_issue_download','app_wallet_set_org_viewer',
                         'app_wallet_org_viewers','app_wallet_revoke_org_viewer_on_loss','app_wallet_revoke_grants_on_credential_delete','app_wallet_revoke_grants_on_closure',
                         'app_wallet_org_operational','app_wallet_org_actor_name','app_wallet_revoke_grants_on_work_end')`)).rows;
  check("D3. Las 22 funciones nuevas: SECURITY DEFINER, search_path fijo y sin EXECUTE para PUBLIC",
    fnSec.length === 22 && fnSec.every((f) => f.definer && (f.cfg ?? "").includes("search_path=pg_catalog, public") && !f.pub), fnSec.filter((f) => !f.definer || f.pub));
  const rls = (await q<{ relname: string; f: boolean }>(`SELECT relname, relforcerowsecurity f FROM pg_class WHERE relname IN ('caregiver_wallet_grants','caregiver_wallet_org_viewers')`)).rows;
  const pols = (await q<{ t: string; p: string }>(`SELECT polrelid::regclass::text t, polname || ':' || coalesce(pg_get_expr(polqual, polrelid),'') p FROM pg_policy WHERE polrelid::regclass::text IN ('caregiver_wallet_grants','caregiver_wallet_org_viewers','caregiver_wallet_credentials','caregiver_wallet_files')`)).rows;
  const walletPols = pols.filter((p) => p.t !== "caregiver_wallet_org_viewers");
  check("D4. RLS forzada; las tablas de la cartera (credenciales, archivos, concesiones) solo tienen políticas del dueño: ninguna rama de organización ni plataforma",
    rls.length === 2 && rls.every((r) => r.f) && walletPols.length === 3 && walletPols.every((p) => p.p.includes("app_profile_owner_worker_id()") && !/org|superadmin|manager/i.test(p.p)), pols);

  // ------------------------------------------------------------------------------- 2. Interruptor apagado
  const tAna = await login(ana.email), tAdminA = await login(adminA.email), tAdminA2 = await login(adminA2.email), tSupA = await login(supA.email),
    tSupA2 = await login(supA2.email), tWrkA = await login(wrkA.email), tFam = await login(fam.email), tAdminB = await login(adminB.email),
    tBea = await login(bea.email), tAdminC = await login(adminC.email);
  const fakeGrant = randomUUID();
  const off = [
    await call("POST", "/me/wallet/grants", tAna, { credentialId: randomUUID(), organizationId: A, scope: "DOCUMENT", consentVersion: "2026-12-borrador" }),
    await call("GET", `/organizations/${A}/workers/${anaW}/shared-credentials`, tAdminA),
    await call("GET", `/organizations/${A}/workers/${anaW}/shared-credentials/${fakeGrant}/download`, tAdminA),
    await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: supAm, authorized: true, professionalName: "Sup. Pedro Ficticio" }),
  ];
  const offDb = [await asUserErr(adminA.id, `SELECT * FROM public.app_wallet_org_shared_credentials($1)`, [anaW], A),
    await asUserErr(adminA.id, `SELECT * FROM public.app_wallet_org_issue_download($1,$2)`, [anaW, fakeGrant], A),
    await asUserErr(ana.id, `SELECT * FROM public.app_wallet_grant($1,$2,'DOCUMENT','2026-12-borrador')`, [randomUUID(), A])];
  const offOk = [await call("GET", "/me/wallet/grants", tAna), await call("GET", "/me/wallet/access-log", tAna), await call("DELETE", `/me/wallet/grants/${fakeGrant}`, tAna),
    await call("DELETE", `/me/wallet/grants?organizationId=${A}`, tAna)];
  check("S1. Apagada: conceder, ver, descargar y autorizar responden 404 NOT_AVAILABLE y la base también se niega; consultar, el registro y revocar siguen disponibles",
    off.every((r) => r.status === 404 && r.body.error === "NOT_AVAILABLE") && offDb.every((m) => m === "WALLET_NOT_AVAILABLE")
      && offOk[0].status === 200 && offOk[0].body.sharingAvailable === false && offOk[1].status === 200 && offOk[2].status === 404 && offOk[2].body.error === "WALLET_GRANT_NOT_FOUND"
      && offOk[3].status === 200 && offOk[3].body.revoked === 0, { off: off.map((r) => r.status), offDb, offOk: offOk.map((r) => r.status) });

  // ------------------------------------------------------------------------------- 3. Cartera de Ana y personas autorizadas
  await setWallet(true);
  const cred1 = (await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "CPR", expiresAt: "2030-01-01" })).body.id as string;
  const cred2 = (await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "BLS", issuingEntityName: "Emisor Ficticio" })).body.id as string;
  const v1 = pdf("v1"), v2 = pdf("v2-vigente");
  const f1 = (await call("POST", `/me/wallet/credentials/${cred1}/files?filename=cpr-v1.pdf`, tAna, v1, "application/pdf")).body.id as string;
  const f2 = (await call("POST", `/me/wallet/credentials/${cred1}/files?filename=cpr-v2.pdf`, tAna, v2, "application/pdf")).body.id as string;
  const beaCred = (await call("POST", "/me/wallet/credentials", tBea, { credentialTypeCode: "CPR" })).body.id as string;
  check("S2. Preparación: Ana tiene CPR con 2 versiones y BLS; Bea tiene su CPR", !!cred1 && !!cred2 && !!f1 && !!f2 && !!beaCred, { cred1, cred2, f1, f2, beaCred });

  const vSup2 = await call("POST", `/organizations/${A}/wallet-viewers`, tSupA2, { membershipId: supA2.id, authorized: true, professionalName: "Sup Dos Ficticia" });
  const vSupA = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: supAm, authorized: true, professionalName: "Sup. Pedro Ficticio" });
  const vSupAagain = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: supAm, authorized: true, professionalName: "Sup. Pedro Ficticio" });
  const vSelf = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: adminAm, authorized: true, professionalName: "Lcda. Ana Admin Ficticia" });
  const vWrk = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: wrkAm, authorized: true, professionalName: "Trabajadora Ficticia" });
  const vOther = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: adminBm, authorized: true, professionalName: "Admin B Ficticia" });
  const vB = await call("POST", `/organizations/${B}/wallet-viewers`, tAdminB, { membershipId: adminBm, authorized: true, professionalName: "Admin B Ficticia" });
  await call("POST", `/organizations/${C}/wallet-viewers`, tAdminC, { membershipId: adminCm, authorized: true, professionalName: "Admin C Ficticia" });
  const vPlat = await asUserErr(platform.id, `SELECT * FROM public.app_wallet_set_org_viewer($1, true, 'Plataforma')`, [supAm], A, true);
  const vNoName = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: supA2.id, authorized: true });
  const vBadName = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: adminAm, authorized: true, professionalName: "correo@ejemplo.com" });
  const vNoNameDb = await asUserErr(adminA.id, `SELECT * FROM public.app_wallet_set_org_viewer($1, true, '  ')`, [adminAm], A);
  const listA = await call("GET", `/organizations/${A}/wallet-viewers`, tAdminA);
  const listSup = await call("GET", `/organizations/${A}/wallet-viewers`, tSupA);
  const auditV = (await q<{ n: string }>(`SELECT count(*) n FROM audit_log WHERE action='CAREGIVER_WALLET_VIEWER_GRANTED' AND organization_id=$1`, [A])).rows[0].n;
  check("V1. Solo ORGANIZATION_ADMIN autoriza; solo administración o supervisión activas de LA MISMA organización; idempotente; ETNARA Plataforma no puede",
    vSup2.status === 403 && vSupA.status === 200 && vSupA.body.changed === true && vSupAagain.body.changed === false && vSelf.body.changed === true
      && vWrk.status === 404 && vWrk.body.error === "WALLET_VIEWER_NOT_MANAGER" && vOther.status === 404 && vB.body.changed === true && /WALLET_VIEWER_FORBIDDEN/.test(vPlat),
    [vSup2.status, vSupA.status, vSupAagain.body.changed, vSelf.body.changed, vWrk.status, vOther.status, vB.status, vPlat]);
  check("V0. Autorizar exige un nombre profesional seguro (sin correo, enlaces ni marcado): API 400 y base WALLET_VIEWER_NAME_REQUIRED",
    vNoName.status === 400 && vBadName.status === 400 && vNoNameDb === "WALLET_VIEWER_NAME_REQUIRED", [vNoName.status, vBadName.status, vNoNameDb]);
  check("V2. Lista de personas autorizadas solo para administración (2 en A, con su nombre profesional); autorización auditada y avisada a la persona",
    listA.status === 200 && (listA.body.items ?? []).length === 2 && (listA.body.items as Json[]).some((v) => v.professionalName === "Sup. Pedro Ficticio") && listSup.status === 403 && auditV === "2" && (await notes(supA.id, "WALLET_VIEWER_GRANTED")) === "1",
    { list: listA.body.items?.length, sup: listSup.status, auditV });

  // ------------------------------------------------------------------------------- 4. Consentimiento y aprobación legal
  const g0 = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "2026-12-borrador" });
  const g0db = await asUserErr(ana.id, `SELECT * FROM public.app_wallet_grant($1,$2,'DOCUMENT','2026-12-borrador')`, [cred1, A]);
  const mine0 = await call("GET", "/me/wallet/grants", tAna);
  check("L1. Sin aprobación legal del texto WALLET_SHARING nadie puede conceder (409 WALLET_CONSENT_NOT_APPROVED, también directo en la base)",
    g0.status === 409 && g0.body.error === "WALLET_CONSENT_NOT_APPROVED" && g0db === "WALLET_CONSENT_NOT_APPROVED" && mine0.body.sharingAvailable === false && mine0.body.consentVersion === null && mine0.body.consentUrl === null,
    { g0: g0.status, g0db, mine0: mine0.body.sharingAvailable });
  // Solo en esta base desechable: se simula la aprobación legal para poder probar el resto.
  await q(`UPDATE caregiver_legal_document_versions SET published_url = 'https://legal.example.invalid/wallet', legal_approved = true, approved_by = 'Prueba automatizada', approved_at = now() WHERE document_kind='WALLET_SHARING'`);
  const mine1 = await call("GET", "/me/wallet/grants", tAna);
  const gMismatch = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "otra-version" });
  const gScope = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "TODO", consentVersion: "2026-12-borrador" });
  const gScopeDb = await asUserErr(ana.id, `SELECT * FROM public.app_wallet_grant($1,$2,'TODO','2026-12-borrador')`, [cred1, A]);
  const gNoLink = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: C, scope: "DOCUMENT", consentVersion: "2026-12-borrador" });
  const gForeign = await call("POST", "/me/wallet/grants", tAna, { credentialId: beaCred, organizationId: A, scope: "DOCUMENT", consentVersion: "2026-12-borrador" });
  check("L2. Exige la versión vigente, un alcance válido, una organización con relación laboral activa y una credencial propia",
    mine1.body.sharingAvailable === true && mine1.body.consentVersion === "2026-12-borrador" && mine1.body.consentUrl === "https://legal.example.invalid/wallet"
      && (mine1.body.organizations ?? []).length === 2
      && gMismatch.status === 409 && gMismatch.body.error === "WALLET_CONSENT_VERSION_MISMATCH" && gScope.status === 400 && gScopeDb === "WALLET_GRANT_SCOPE_INVALID"
      && gNoLink.status === 404 && gNoLink.body.error === "WALLET_GRANT_ORG_NOT_LINKED" && gForeign.status === 404 && gForeign.body.error === "WALLET_CREDENTIAL_NOT_FOUND",
    [mine1.body.organizations?.length, gMismatch.status, gScope.status, gScopeDb, gNoLink.status, gForeign.status]);

  // Ley 300 de Ana (insertada directamente: hoy no se puede crear) — no se puede conceder.
  const leyCred = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, expires_at) SELECT $1, id, '2030-01-01' FROM credential_types WHERE code='LEY_300' RETURNING id`, [anaW])).rows[0].id;
  const gLey = await call("POST", "/me/wallet/grants", tAna, { credentialId: leyCred, organizationId: A, scope: "METADATA", consentVersion: "2026-12-borrador" });
  check("L3. Ley 300 y antecedentes siguen apagados: no se pueden compartir (422 WALLET_TYPE_NOT_AVAILABLE)", gLey.status === 422 && gLey.body.error === "WALLET_TYPE_NOT_AVAILABLE", gLey);

  const gA1 = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "2026-12-borrador" });
  const gA1again = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "2026-12-borrador" });
  const gA2 = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred2, organizationId: A, scope: "METADATA", consentVersion: "2026-12-borrador" });
  const gB1 = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: B, scope: "METADATA", consentVersion: "2026-12-borrador" });
  const grantA1 = gA1.body.id as string, grantA2 = gA2.body.id as string, grantB1 = gB1.body.id as string;
  check("G1. Conceder: 201; repetir lo mismo no duplica (200, created=false); una concesión por credencial y organización",
    gA1.status === 201 && gA1again.status === 200 && gA1again.body.id === grantA1 && gA1again.body.created === false && gA2.status === 201 && gB1.status === 201
      && (await q(`SELECT 1 FROM caregiver_wallet_grants WHERE credential_id=$1 AND organization_id=$2`, [cred1, A])).rowCount === 1,
    [gA1.status, gA1again.status, gA2.status, gB1.status]);
  const created = await allNotes("WALLET_GRANT_CREATED");
  const toA = created.filter((n) => n.organization_id === A).map((n) => n.user_id);
  check("G2. Aviso al conceder: administración activa y supervisión autorizada de A (una vez por concesión); nunca supervisión no autorizada, trabajadora, familia, la cuidadora ni otra organización; sin tipo de credencial",
    toA.filter((x) => x === adminA.id).length === 2 && toA.filter((x) => x === adminA2.id).length === 2 && toA.filter((x) => x === supA.id).length === 2
      && ![supA2.id, wrkA.id, fam.id, ana.id, adminB.id].some((x) => toA.includes(x))
      && created.filter((n) => n.organization_id === B).every((n) => n.user_id === adminB.id) && created.every((n) => n.related_entity_type === "caregiver_wallet_grant"),
    { toA: toA.length, b: created.filter((n) => n.organization_id === B).length });

  // ------------------------------------------------------------------------------- 5. Matriz de acceso
  const listPath = (o: string, w = anaW) => `/organizations/${o}/workers/${w}/shared-credentials`;
  async function matrix() {
    const r = {
      adminA: await call("GET", listPath(A), tAdminA), supA: await call("GET", listPath(A), tSupA),
      adminA2: await call("GET", listPath(A), tAdminA2), supA2: await call("GET", listPath(A), tSupA2),
      wrkA: await call("GET", listPath(A), tWrkA), fam: await call("GET", listPath(A), tFam),
      ana: await call("GET", listPath(A), tAna), bea: await call("GET", listPath(A), tBea),
      adminBinA: await call("GET", listPath(A), tAdminB), adminB: await call("GET", listPath(B), tAdminB), adminC: await call("GET", listPath(C), tAdminC),
      plat: await asUserErr(platform.id, `SELECT * FROM public.app_wallet_org_shared_credentials($1)`, [anaW], A, true),
      sqlA: await asUser(adminA.id, `SELECT (SELECT count(*) FROM caregiver_wallet_grants) g, (SELECT count(*) FROM caregiver_wallet_credentials) c, (SELECT count(*) FROM caregiver_wallet_files) f`, [], A),
    };
    const denied = (x: { status: number }) => x.status === 403;
    return {
      authorized: r.adminA.status === 200 && r.supA.status === 200 && (r.adminA.body.items ?? []).length === 2 && (r.supA.body.items ?? []).length === 2,
      unauthorizedManagers: denied(r.adminA2) && r.adminA2.body.error === "WALLET_ORG_VIEWER_REQUIRED" && denied(r.supA2),
      nonManagers: denied(r.wrkA) && denied(r.fam) && denied(r.ana) && denied(r.bea),
      otherOrgs: denied(r.adminBinA) && r.adminB.status === 200 && (r.adminB.body.items ?? []).length === 1 && r.adminC.status === 200 && (r.adminC.body.items ?? []).length === 0,
      platform: /WALLET_ORG_VIEWER_REQUIRED/.test(r.plat),
      noDirectSql: Object.values(r.sqlA.rows[0]).every((v) => String(v) === "0"),
      raw: r,
    };
  }
  const m = await matrix();
  check("A1. Administración y supervisión AUTORIZADAS de A ven las 2 credenciales compartidas", m.authorized, { a: m.raw.adminA.status, s: m.raw.supA.status });
  check("A2. Administración y supervisión NO autorizadas de A: 403 WALLET_ORG_VIEWER_REQUIRED", m.unauthorizedManagers, { a2: m.raw.adminA2.status, s2: m.raw.supA2.status });
  check("A3. Trabajadora, familia, la propia cuidadora y otra cuidadora: 403", m.nonManagers, [m.raw.wrkA.status, m.raw.fam.status, m.raw.ana.status, m.raw.bea.status]);
  check("A4. Aislamiento entre organizaciones: B no entra por A; B ve solo lo concedido a B (1); C (sin relación) no ve nada", m.otherOrgs,
    [m.raw.adminBinA.status, m.raw.adminB.body.items?.length, m.raw.adminC.body.items?.length]);
  check("A5. ETNARA Plataforma (superadmin) no ve nada", m.platform, m.raw.plat);
  check("A6. Ni con SQL directo en el contexto de A: 0 concesiones, 0 credenciales y 0 archivos de la cartera", m.noDirectSql, m.raw.sqlA.rows[0]);
  const items = m.raw.adminA.body.items as Json[];
  const doc = items.find((i) => i.credentialId === cred1), meta = items.find((i) => i.credentialId === cred2);
  const bItem = (m.raw.adminB.body.items as Json[])[0];
  check("A7. Alcance: DOCUMENT muestra SOLO la versión vigente (v2); METADATA muestra tipo, emisor, fechas y estado sin documento; nunca la clave del almacenamiento",
    doc?.scope === "DOCUMENT" && doc.document?.version === 2 && doc.document?.filename === "cpr-v2.pdf" && meta?.scope === "METADATA" && meta.document === null
      && meta.issuingEntityName === "Emisor Ficticio" && meta.type?.code === "BLS" && bItem?.scope === "METADATA" && bItem.document === null
      && !JSON.stringify(m.raw.adminA.body).includes("wallet/") && m.raw.adminA.cache === "no-store", { doc, meta, bItem });

  const dlRes = await realFetch(`${base}${listPath(A)}/${grantA1}/download`, { headers: { Authorization: `Bearer ${tAdminA}` } });
  const dlBody = Buffer.from(await dlRes.arrayBuffer());
  const h = (k: string) => dlRes.headers.get(k) ?? "";
  const oldRoute = await call("GET", `${listPath(A)}/${grantA1}/download-url`, tAdminA);
  const dlMeta = await call("GET", `${listPath(A)}/${grantA2}/download`, tAdminA);
  const dlB = await call("GET", `${listPath(B)}/${grantB1}/download`, tAdminB);
  const dlCross = await call("GET", `${listPath(B)}/${grantA1}/download`, tAdminB);
  const dlUnauth = await call("GET", `${listPath(A)}/${grantA1}/download`, tAdminA2);
  const dlWrongWorker = await call("GET", `${listPath(A, beaW)}/${grantA1}/download`, tAdminA);
  check("D5. Descarga A TRAVÉS DEL BACKEND: 200 con el archivo exacto de la versión vigente, attachment; sin URL firmada, sin clave del almacenamiento; la ruta antigua /download-url no existe",
    dlRes.status === 200 && dlBody.equals(v2) && /^attachment; filename="cpr-v2\.pdf"; filename\*=UTF-8''cpr-v2\.pdf$/.test(h("content-disposition"))
      && h("content-type").startsWith("application/pdf") && h("content-length") === String(v2.length)
      && ![...dlRes.headers.values()].some((v) => /X-Amz|wallet\/|https?:\/\/127\.0\.0\.1:\d+\/etnara/i.test(v)) && oldRoute.status === 404,
    { status: dlRes.status, cd: h("content-disposition"), ct: h("content-type"), old: oldRoute.status });
  check("D6. Sin caché: no-store/no-cache/private/max-age=0, Pragma, Expires, nosniff, CSP sandbox y sin Referer",
    /no-store/.test(h("cache-control")) && /no-cache/.test(h("cache-control")) && /private/.test(h("cache-control")) && /max-age=0/.test(h("cache-control"))
      && h("pragma") === "no-cache" && h("expires") === "0" && h("x-content-type-options") === "nosniff" && /sandbox/.test(h("content-security-policy"))
      && h("referrer-policy") === "no-referrer" && /Content-Disposition/.test(h("access-control-expose-headers")),
    { cc: h("cache-control"), pragma: h("pragma"), expires: h("expires"), csp: h("content-security-policy") });
  check("D7. METADATA 403; otra organización o cuidadora 404; no autorizada 403 (todas en JSON, antes de transmitir nada)",
    dlMeta.status === 403 && dlMeta.body.error === "WALLET_GRANT_SCOPE_METADATA" && dlB.status === 403 && dlCross.status === 404 && dlUnauth.status === 403 && dlWrongWorker.status === 404,
    [dlMeta.status, dlB.status, dlCross.status, dlUnauth.status, dlWrongWorker.status]);

  // ------------------------------------------------------------------------------- 6. Trazabilidad
  const ev = (await q<{ event: string; actor_user_id: string; organization_id: string; actor_role: string; actor_name: string; credential_id: string; file_id: string | null }>(
    `SELECT event, actor_user_id, organization_id, actor_role, actor_name, credential_id, file_id FROM caregiver_wallet_events WHERE worker_id=$1 AND event IN ('ORG_VIEWED','ORG_DOWNLOADED')`, [anaW])).rows;
  const viewedA = ev.filter((e) => e.event === "ORG_VIEWED" && e.organization_id === A);
  const downloads = ev.filter((e) => e.event === "ORG_DOWNLOADED");
  check("T1. Cada vista queda registrada por credencial con organización, persona y rol; nada se registra para quien fue rechazado",
    viewedA.filter((e) => e.actor_user_id === adminA.id && e.actor_role === "ORGANIZATION_ADMIN" && e.actor_name === "Lcda. Ana Admin Ficticia").length === 2
      && viewedA.filter((e) => e.actor_user_id === supA.id && e.actor_role === "SUPERVISOR" && e.actor_name === "Sup. Pedro Ficticio").length === 2
      && !ev.some((e) => [adminA2.id, supA2.id, wrkA.id, fam.id, ana.id, bea.id, platform.id].includes(e.actor_user_id)), { viewedA: viewedA.length });
  check("T2. Cada descarga queda registrada con el archivo exacto (v2), organización, persona y rol",
    downloads.length === 1 && downloads[0].file_id === f2 && downloads[0].actor_user_id === adminA.id && downloads[0].organization_id === A && downloads[0].actor_role === "ORGANIZATION_ADMIN" && downloads[0].actor_name === "Lcda. Ana Admin Ficticia", downloads);
  const log1 = await call("GET", "/me/wallet/access-log", tAna);
  const logItems = (log1.body.items ?? []) as Json[];
  check("T3. Registro para la cuidadora: nombre profesional, organización, rol, acción y fecha de cada vista y descarga; sin correo ni identificador de la persona",
    log1.status === 200 && logItems.some((e) => e.action === "ORG_DOWNLOADED" && e.organizationName?.includes("Agencia Ficticia A") && e.actorRole === "ORGANIZATION_ADMIN" && e.actorName === "Lcda. Ana Admin Ficticia")
      && logItems.some((e) => e.action === "ORG_VIEWED" && e.actorRole === "SUPERVISOR" && e.actorName === "Sup. Pedro Ficticio") && logItems.filter((e) => e.action === "GRANT_CREATED").length === 3
      && !JSON.stringify(log1.body).includes(adminA.id) && !JSON.stringify(log1.body).includes(adminA.email), { n: logItems.length });

  const ren = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: supAm, authorized: true, professionalName: "Sup. Pedro Ficticio Rivera" });
  await call("GET", listPath(A), tSupA);
  const names = (await q<{ actor_name: string }>(`SELECT DISTINCT actor_name FROM caregiver_wallet_events WHERE actor_user_id=$1 AND event='ORG_VIEWED'`, [supA.id])).rows.map((r) => r.actor_name).sort();
  const renAudit = (await q(`SELECT 1 FROM audit_log WHERE action='CAREGIVER_WALLET_VIEWER_RENAMED' AND entity_id=$1`, [supAm])).rowCount;
  check("T4. Corregir el nombre profesional queda auditado; los accesos anteriores conservan el nombre que tenían (evidencia), los nuevos usan el corregido",
    ren.body.changed === true && renAudit === 1 && JSON.stringify(names) === JSON.stringify(["Sup. Pedro Ficticio", "Sup. Pedro Ficticio Rivera"]), { names, renAudit });

  // ------------------------------------------------------------------------------- 7. Revocación
  const revokedBefore = (await allNotes("WALLET_GRANT_REVOKED")).length;
  const beaRevoke = await call("DELETE", `/me/wallet/grants/${grantA1}`, tBea);
  const rv = await call("DELETE", `/me/wallet/grants/${grantA1}`, tAna);
  const afterList = await call("GET", listPath(A), tAdminA);
  const afterDl = await call("GET", `${listPath(A)}/${grantA1}/download`, tAdminA);
  const rvAgain = await call("DELETE", `/me/wallet/grants/${grantA1}`, tAna);
  const revNotes = (await allNotes("WALLET_GRANT_REVOKED")).slice(revokedBefore);
  const row = (await q<{ revoked_at: Date | null; revoke_reason: string; revoked_by_user_id: string }>(`SELECT revoked_at, revoke_reason, revoked_by_user_id FROM caregiver_wallet_grants WHERE id=$1`, [grantA1])).rows[0];
  const memb = (await q<{ om: string; owm: string }>(`SELECT (SELECT status::text FROM organization_memberships WHERE id=$1) om, (SELECT status::text FROM organization_worker_memberships WHERE id=$2) owm`, [anaAm, anaOwmA])).rows[0];
  const shiftsAfter = (await q<{ n: string }>(`SELECT count(*) n FROM assignments`)).rows[0].n;
  check("R1. Otra cuidadora no puede revocar lo de Ana (404)", beaRevoke.status === 404, beaRevoke.status);
  check("R2. Revocación inmediata: la siguiente consulta ya no la devuelve y la descarga se niega (404); repetir no falla",
    rv.status === 204 && afterList.status === 200 && (afterList.body.items ?? []).length === 1 && afterDl.status === 404 && rvAgain.status === 204,
    [rv.status, afterList.body.items?.length, afterDl.status, rvAgain.status]);
  check("R3. Historial conservado (fila con fecha, motivo CAREGIVER y autora); membresía y relación laboral intactas; ningún turno tocado",
    row?.revoked_at !== null && row.revoke_reason === "CAREGIVER" && row.revoked_by_user_id === ana.id && memb.om === "active" && memb.owm === "active" && shiftsAfter === shiftsBefore,
    { row, memb, shiftsBefore, shiftsAfter });
  check("R4. Aviso al revocar a la administración activa y a la supervisión autorizada de A, sin tipo de credencial (3 avisos)",
    revNotes.length === 3 && revNotes.every((n) => n.organization_id === A && n.related_entity_type === "caregiver_wallet_grant" && n.related_entity_id === grantA1)
      && [adminA.id, adminA2.id, supA.id].every((x) => revNotes.some((n) => n.user_id === x)), revNotes.length);

  // Restablecer: nueva fila; si cambia el texto vigente, exige la nueva versión.
  await q(`UPDATE caregiver_legal_document_versions SET is_current = false WHERE document_kind='WALLET_SHARING'`);
  await q(`INSERT INTO caregiver_legal_document_versions (document_kind, version, is_current, legal_approved, approved_by, approved_at, published_url) VALUES ('WALLET_SHARING','2027-01-v2', true, true, 'Prueba automatizada', now(), 'https://legal.example.invalid/wallet-v2')`);
  const reOld = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "2026-12-borrador" });
  const reNew = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "2027-01-v2" });
  const hist = (await q<{ n: string }>(`SELECT count(*) n FROM caregiver_wallet_grants WHERE credential_id=$1 AND organization_id=$2`, [cred1, A])).rows[0].n;
  check("R5. Restablecer exige la versión VIGENTE del consentimiento y crea una fila nueva (historial de 2)",
    reOld.status === 409 && reOld.body.error === "WALLET_CONSENT_VERSION_MISMATCH" && reNew.status === 201 && reNew.body.id !== grantA1 && hist === "2"
      && (await q(`SELECT 1 FROM caregiver_wallet_grants WHERE id=$1 AND consent_version='2027-01-v2'`, [reNew.body.id])).rowCount === 1, [reOld.status, reNew.status, hist]);
  const grantA1b = reNew.body.id as string;
  const mineV2 = await call("GET", "/me/wallet/grants", tAna);
  check("R5b. 196: la dirección del consentimiento sigue a la versión vigente (la app enlaza exactamente el texto que se acepta)",
    mineV2.body.consentVersion === "2027-01-v2" && mineV2.body.consentUrl === "https://legal.example.invalid/wallet-v2", [mineV2.body.consentVersion, mineV2.body.consentUrl]);

  // Cambio de alcance DOCUMENT → METADATA.
  const sc = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "METADATA", consentVersion: "2027-01-v2" });
  const old = (await q<{ revoke_reason: string }>(`SELECT revoke_reason FROM caregiver_wallet_grants WHERE id=$1`, [grantA1b])).rows[0];
  const scDl = await call("GET", `${listPath(A)}/${sc.body.id}/download`, tAdminA);
  check("R6. Cambiar el alcance a METADATA revoca la concesión anterior (SCOPE_CHANGED) y deja de permitir la descarga al instante",
    sc.status === 201 && old?.revoke_reason === "SCOPE_CHANGED" && scDl.status === 403, [sc.status, old, scDl.status]);

  // Revocar todo lo de una organización.
  const all = await call("DELETE", `/me/wallet/grants?organizationId=${A}`, tAna);
  const allList = await call("GET", listPath(A), tAdminA);
  const stillB = await call("GET", listPath(B), tAdminB);
  check("R7. Revocar todo lo de A: 2 concesiones; A ya no ve nada y B conserva lo suyo",
    all.status === 200 && all.body.revoked === 2 && (allList.body.items ?? []).length === 0 && (stillB.body.items ?? []).length === 1, [all.body, allList.body.items?.length, stillB.body.items?.length]);

  // Fin de la relación laboral con A: revoca (no suspende). Reactivarla no devuelve nada: hace falta conceder de nuevo.
  const revBeforeEnd = (await allNotes("WALLET_GRANT_REVOKED")).length;
  const gS0 = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "2027-01-v2" });
  await q(`UPDATE organization_worker_memberships SET status='inactive' WHERE id=$1`, [anaOwmA]);
  const endRow = (await q<{ revoke_reason: string; revoked_at: Date | null }>(`SELECT revoke_reason, revoked_at FROM caregiver_wallet_grants WHERE id=$1`, [gS0.body.id])).rows[0];
  const endList = await call("GET", listPath(A), tAdminA);
  const endDl = await call("GET", `${listPath(A)}/${gS0.body.id}/download`, tAdminA);
  const endGrant = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred2, organizationId: A, scope: "METADATA", consentVersion: "2027-01-v2" });
  const endNotes = (await allNotes("WALLET_GRANT_REVOKED")).slice(revBeforeEnd).filter((n) => n.related_entity_id === gS0.body.id).length;
  await q(`UPDATE organization_worker_memberships SET status='active' WHERE id=$1`, [anaOwmA]);
  const reactList = await call("GET", listPath(A), tAdminA);
  const reactDl = await call("GET", `${listPath(A)}/${gS0.body.id}/download`, tAdminA);
  const gS = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "2027-01-v2" });
  const newList = await call("GET", listPath(A), tAdminA);
  const endEvent = (await q<{ actor_role: string }>(`SELECT actor_role FROM caregiver_wallet_events WHERE event='GRANT_REVOKED' AND detail->>'grantId'=$1`, [gS0.body.id])).rows[0];
  check("R8. Fin de la relación laboral: la concesión se REVOCA (WORK_RELATIONSHIP_ENDED, SYSTEM, avisada); sin acceso ni nuevas concesiones mientras no esté activa",
    gS0.status === 201 && endRow?.revoke_reason === "WORK_RELATIONSHIP_ENDED" && endRow.revoked_at !== null && endEvent?.actor_role === "SYSTEM" && endNotes === 3
      && (endList.body.items ?? []).length === 0 && endDl.status === 404 && endGrant.status === 404, [endRow, endEvent, endNotes, endList.body.items?.length, endDl.status, endGrant.status]);
  check("R8b. Reactivar la relación NO restablece el acceso; solo un consentimiento nuevo del cuidador lo vuelve a abrir (fila nueva)",
    (reactList.body.items ?? []).length === 0 && reactDl.status === 404 && gS.status === 201 && gS.body.id !== gS0.body.id && (newList.body.items ?? []).length === 1,
    [reactList.body.items?.length, reactDl.status, gS.status, newList.body.items?.length]);
  const beaGrant = await call("POST", "/me/wallet/grants", tBea, { credentialId: beaCred, organizationId: A, scope: "METADATA", consentVersion: "2027-01-v2" });
  await q(`DELETE FROM organization_worker_memberships WHERE worker_id=$1 AND organization_id=$2`, [beaW, A]);
  const beaRow = (await q<{ revoke_reason: string }>(`SELECT revoke_reason FROM caregiver_wallet_grants WHERE id=$1`, [beaGrant.body.id])).rows[0];
  check("R8c. Borrar la relación laboral también revoca (WORK_RELATIONSHIP_ENDED)", beaGrant.status === 201 && beaRow?.revoke_reason === "WORK_RELATIONSHIP_ENDED", [beaGrant.status, beaRow]);

  // Organización suspendida o archivada: bloqueo total sin revocar; al reactivarla vuelve lo concedido.
  const gSusp = gS.body.id as string;
  await q(`UPDATE organizations SET status='suspended' WHERE id=$1`, [A]);
  const suspList = await call("GET", listPath(A), tAdminA);
  const suspListDb = await asUserErr(adminA.id, `SELECT * FROM public.app_wallet_org_shared_credentials($1)`, [anaW], A);
  const suspDlDb = await asUserErr(adminA.id, `SELECT * FROM public.app_wallet_org_issue_download($1,$2)`, [anaW, gSusp], A);
  const suspDl = await call("GET", `${listPath(A)}/${gSusp}/download`, tAdminA);
  const suspGrantDb = await asUserErr(ana.id, `SELECT * FROM public.app_wallet_grant($1,$2,'METADATA','2027-01-v2')`, [cred2, A]);
  const suspViewerDb = await asUserErr(adminA.id, `SELECT * FROM public.app_wallet_set_org_viewer($1, true, 'Otra Persona')`, [supAm], A);
  const suspOrgs = await call("GET", "/me/wallet/grants", tAna);
  const suspStill = (await q(`SELECT 1 FROM caregiver_wallet_grants WHERE id=$1 AND revoked_at IS NULL`, [gSusp])).rowCount;
  await q(`UPDATE organizations SET status='active' WHERE id=$1`, [A]);
  await q(`UPDATE organizations SET archived_at=now() WHERE id=$1`, [A]);
  const archDb = await asUserErr(adminA.id, `SELECT * FROM public.app_wallet_org_shared_credentials($1)`, [anaW], A);
  await q(`UPDATE organizations SET archived_at=NULL WHERE id=$1`, [A]);
  const backOrg = await call("GET", listPath(A), tAdminA);
  check("O1. Organización suspendida: no ve, no descarga, no recibe concesiones ni autoriza personas (WALLET_ORG_INACTIVE en la base; 403 por la API) y desaparece de la lista del cuidador",
    suspList.status === 403 && suspDl.status === 403 && suspListDb === "WALLET_ORG_INACTIVE" && suspDlDb === "WALLET_ORG_INACTIVE" && suspGrantDb === "WALLET_ORG_INACTIVE"
      && suspViewerDb === "WALLET_ORG_INACTIVE" && !(suspOrgs.body.organizations ?? []).some((o: Json) => o.id === A),
    [suspList.status, suspDl.status, suspListDb, suspDlDb, suspGrantDb, suspViewerDb]);
  check("O2. Organización archivada: mismo bloqueo; la suspensión no revoca (vuelve a verse al reactivarla)",
    archDb === "WALLET_ORG_INACTIVE" && suspStill === 1 && backOrg.status === 200 && (backOrg.body.items ?? []).length === 1, [archDb, suspStill, backOrg.status, backOrg.body.items?.length]);

  // Pérdida del rol / de la membresía de quien mira.
  await q(`DELETE FROM user_roles WHERE organization_membership_id=$1`, [supAm]);
  const lostRole = await call("GET", listPath(A), tSupA);
  const vRow = (await q<{ revoke_reason: string }>(`SELECT revoke_reason FROM caregiver_wallet_org_viewers WHERE organization_membership_id=$1 ORDER BY granted_at DESC LIMIT 1`, [supAm])).rows[0];
  await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code='SUPERVISOR'`, [supAm, A]);
  const roleBack = await call("GET", listPath(A), tSupA);
  await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: supAm, authorized: true, professionalName: "Sup. Pedro Ficticio" });
  await q(`UPDATE organization_memberships SET status='revoked' WHERE id=$1`, [supAm]);
  const vRow2 = (await q<{ revoke_reason: string }>(`SELECT revoke_reason FROM caregiver_wallet_org_viewers WHERE organization_membership_id=$1 ORDER BY granted_at DESC LIMIT 1`, [supAm])).rows[0];
  const lostMemb = await call("GET", listPath(A), tSupA);
  await q(`UPDATE organization_memberships SET status='active' WHERE id=$1`, [supAm]);
  const membBack = await call("GET", listPath(A), tSupA);
  const auditR = (await q<{ n: string }>(`SELECT count(*) n FROM audit_log WHERE action='CAREGIVER_WALLET_VIEWER_REVOKED' AND entity_id=$1`, [supAm])).rows[0].n;
  check("R9. Perder el rol o la membresía revoca la autorización (ROLE_REMOVED / MEMBERSHIP_INACTIVE, auditado) y NO vuelve sola al recuperarlos",
    lostRole.status === 403 && vRow?.revoke_reason === "ROLE_REMOVED" && roleBack.status === 403 && vRow2?.revoke_reason === "MEMBERSHIP_INACTIVE" && lostMemb.status === 403
      && membBack.status === 403 && auditR === "2", [lostRole.status, vRow, roleBack.status, vRow2, lostMemb.status, membBack.status, auditR]);
  const adminRevoke = await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: adminAm, authorized: false });
  const selfAfter = await call("GET", listPath(A), tAdminA);
  check("R10. La administración puede retirar autorizaciones (incluida la suya): deja de ver al instante y recibe el aviso",
    adminRevoke.body.changed === true && selfAfter.status === 403 && (await notes(adminA.id, "WALLET_VIEWER_REVOKED")) === "1", [adminRevoke.body, selfAfter.status]);
  await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: adminAm, authorized: true, professionalName: "Lcda. Ana Admin Ficticia" });

  // Borrar la credencial revoca sus concesiones (la evidencia queda).
  const gDel = await call("POST", "/me/wallet/grants", tAna, { credentialId: cred2, organizationId: A, scope: "METADATA", consentVersion: "2027-01-v2" });
  const del = await call("DELETE", `/me/wallet/credentials/${cred2}`, tAna);
  const delRow = (await q<{ revoke_reason: string }>(`SELECT revoke_reason FROM caregiver_wallet_grants WHERE id=$1`, [gDel.body.id])).rows[0];
  const mine2 = await call("GET", "/me/wallet/grants", tAna);
  check("R11. Borrar la credencial revoca sus concesiones (CREDENTIAL_DELETED) y la fila se conserva como historial",
    gDel.status === 201 && del.status === 204 && delRow?.revoke_reason === "CREDENTIAL_DELETED"
      && (mine2.body.grants ?? []).some((g: Json) => g.id === gDel.body.id && !g.active && g.credentialType === null), [gDel.status, del.status, delRow]);

  // Cierre de cuenta (Dora): concede, termina su relación laboral, pide el cierre → revocado.
  const tDora = await login(dora.email);
  const doraCred = (await call("POST", "/me/wallet/credentials", tDora, { credentialTypeCode: "CPR" })).body.id as string;
  const gDora = await call("POST", "/me/wallet/grants", tDora, { credentialId: doraCred, organizationId: A, scope: "METADATA", consentVersion: "2027-01-v2" });
  await q(`UPDATE organization_worker_memberships SET status='inactive' WHERE id=$1`, [doraOwm]);
  const closure = await call("POST", "/me/account-closure", tDora, { password });
  const doraRow = (await q<{ revoke_reason: string }>(`SELECT revoke_reason FROM caregiver_wallet_grants WHERE id=$1`, [gDora.body.id])).rows[0];
  const eva = await user("eva"); const evaW = await worker(eva, "Eva Ficticia"); await owm(evaW, A);
  const tEva = await login(eva.email);
  const evaCred = (await call("POST", "/me/wallet/credentials", tEva, { credentialTypeCode: "CPR" })).body.id as string;
  const gEva = await call("POST", "/me/wallet/grants", tEva, { credentialId: evaCred, organizationId: A, scope: "METADATA", consentVersion: "2027-01-v2" });
  await q(`INSERT INTO caregiver_account_closures (worker_id, user_id, status, purge_after) VALUES ($1,$2,'pending', now() + interval '30 days')`, [evaW, eva.id]);
  const evaRow = (await q<{ revoke_reason: string }>(`SELECT revoke_reason FROM caregiver_wallet_grants WHERE id=$1`, [gEva.body.id])).rows[0];
  check("R12. Cierre de cuenta: terminar la relación ya revoca (WORK_RELATIONSHIP_ENDED) y el cierre procede; si quedara una concesión activa, el cierre la revoca (ACCOUNT_CLOSURE)",
    gDora.status === 201 && closure.status === 202 && doraRow?.revoke_reason === "WORK_RELATIONSHIP_ENDED" && gEva.status === 201 && evaRow?.revoke_reason === "ACCOUNT_CLOSURE",
    [gDora.status, closure.status, doraRow, gEva.status, evaRow]);

  // Tipo restringido: una concesión heredada sobre Ley 300 (insertada directamente) no se ve ni se descarga.
  const leyGrant = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_grants (worker_id, credential_id, organization_id, scope, consent_version, granted_by_user_id) VALUES ($1,$2,$3,'DOCUMENT','2027-01-v2',$4) RETURNING id`, [anaW, leyCred, A, ana.id])).rows[0].id;
  const leyList = await call("GET", listPath(A), tAdminA);
  const leyDl = await call("GET", `${listPath(A)}/${leyGrant}/download`, tAdminA);
  check("R13. Mientras Ley 300 y antecedentes estén apagados, ni una concesión existente sobre ellos se ve ni se descarga",
    !(leyList.body.items ?? []).some((i: Json) => i.credentialId === leyCred) && leyDl.status === 404, [leyList.body.items?.length, leyDl.status]);
  await q(`DELETE FROM caregiver_wallet_grants WHERE id=$1`, [leyGrant]);

  // Interruptor apagado con concesiones activas.
  await setWallet(false);
  const offList = await call("GET", listPath(A), tAdminA);
  const offRevoke = await call("DELETE", `/me/wallet/grants/${gS.body.id}`, tAna);
  await setWallet(true);
  const onList = await call("GET", listPath(A), tAdminA);
  check("R14. Apagar la cartera corta el acceso de las organizaciones al instante; revocar sigue funcionando apagada",
    offList.status === 404 && offRevoke.status === 204 && (onList.body.items ?? []).length === 0, [offList.status, offRevoke.status, onList.body.items?.length]);

  // ------------------------------------------------------------------------------- 8. Concurrencia
  const par = await Promise.all(Array.from({ length: 10 }, async () => {
    const c = await rtPool.connect();
    try { await asCtx(c, ana.id, `SELECT * FROM public.app_wallet_grant($1,$2,'DOCUMENT','2027-01-v2')`, [cred1, A]); return "OK"; } catch (e) { return (e as Error).message; } finally { c.release(); }
  }));
  const activeAfter = (await q<{ n: string }>(`SELECT count(*) n FROM caregiver_wallet_grants WHERE credential_id=$1 AND organization_id=$2 AND revoked_at IS NULL`, [cred1, A])).rows[0].n;
  check("X1. 10 concesiones simultáneas de la misma credencial: exactamente 1 activa, sin errores", par.every((x) => x === "OK") && activeAfter === "1", { par, activeAfter });

  // Carrera revocación ↔ descarga: ninguna descarga puede quedar emitida DESPUÉS de una revocación confirmada.
  const races: Json[] = [];
  for (let i = 0; i < 12; i++) {
    const g = (await asUser<{ grant_id: string }>(ana.id, `SELECT grant_id FROM public.app_wallet_grant($1,$2,'DOCUMENT','2027-01-v2')`, [cred1, A])).rows[0].grant_id;
    const end: { at: Date | null } = { at: null };
    const [dlR, rvR] = await Promise.all([
      (async () => { const c = await rtPool.connect(); try { await asCtx(c, adminA.id, `SELECT * FROM public.app_wallet_org_issue_download($1,$2)`, [anaW, g], A); return "OK"; } catch (e) { return (e as Error).message; } finally { c.release(); } })(),
      (async () => { const c = await rtPool.connect(); try {
        const r = await asCtx<{ done: Date }>(c, ana.id, `SELECT public.app_wallet_revoke_grant($1) AS ok, clock_timestamp() AS done`, [g]); end.at = r.rows[0].done; return "OK";
      } catch (e) { return (e as Error).message; } finally { c.release(); } })(),
    ]);
    const t = (await q<{ dl: Date | null }>(`SELECT (SELECT max(created_at) FROM caregiver_wallet_events WHERE event='ORG_DOWNLOADED' AND detail->>'grantId'=$1::text) dl`, [g])).rows[0];
    const after = await asUserErr(adminA.id, `SELECT * FROM public.app_wallet_org_issue_download($1,$2)`, [anaW, g], A);
    // Una descarga autorizada tiene que haber empezado antes de que la revocación terminara; después, nunca.
    races.push({ dlR, rvR, after, ok: rvR === "OK" && end.at !== null && after === "WALLET_GRANT_NOT_FOUND"
      && (dlR === "OK" ? t.dl !== null && end.at !== null && t.dl <= end.at : dlR === "WALLET_GRANT_NOT_FOUND") });
  }
  check("X2. 12 carreras revocación ↔ descarga en la base: toda autorización concedida empezó antes de que la revocación terminara; después, siempre WALLET_GRANT_NOT_FOUND",
    races.every((r) => r.ok), races.filter((r) => !r.ok));

  // ------------------------------------------------------------------------------- 8b. Streaming: memoria, cupos, revocación a mitad
  // Documento grande (8 MiB) para que la transmisión dure y se pueda observar. Relleno ASCII seguro.
  const bigPdf = Buffer.concat([Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n% ", "latin1"),
    Buffer.alloc(8 * 1024 * 1024, "relleno-ficticio-0123456789 ", "latin1"), Buffer.from("\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1")]);
  const bigSha = (await import("node:crypto")).createHash("sha256").update(bigPdf).digest("hex");
  const bigCred = (await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "PROFESSIONAL_LICENSE", expiresAt: "2031-01-01" })).body.id as string;
  const bigUp = await call("POST", `/me/wallet/credentials/${bigCred}/files?filename=grande.pdf`, tAna, bigPdf, "application/pdf");
  const bigGrant = (await call("POST", "/me/wallet/grants", tAna, { credentialId: bigCred, organizationId: A, scope: "DOCUMENT", consentVersion: "2027-01-v2" })).body.id as string;
  await call("POST", `/organizations/${A}/wallet-viewers`, tAdminA, { membershipId: supAm, authorized: true, professionalName: "Sup. Pedro Ficticio Rivera" });
  const bigPath = `${base}${listPath(A)}/${bigGrant}/download`;
  type Pull = { status: number; bytes: number; sha: string; error: string | null };
  async function pull(token: string): Promise<Pull> {
    const res = await realFetch(bigPath, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status !== 200 || !res.body) { await res.text().catch(() => ""); return { status: res.status, bytes: 0, sha: "", error: null }; }
    const reader = res.body.getReader(); const hh = (await import("node:crypto")).createHash("sha256");
    let bytes = 0; let error: string | null = null;
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        bytes += value.length; hh.update(value); // se descarta cada fragmento: el cliente no acumula el archivo
      }
    } catch (e) { error = (e as Error).message; }
    return { status: 200, bytes, sha: hh.digest("hex"), error };
  }
  check("S3. Preparación del streaming: documento de 8 MiB subido y compartido con alcance DOCUMENT", bigUp.status === 201 && !!bigGrant, { up: bigUp.status });

  // Memoria: 4 descargas simultáneas (2 personas × 2) completas e íntegras; el pico de memoria del proceso crece muy por
  // debajo del tamaño total transmitido (32 MiB), prueba de que no se carga el archivo entero.
  global.gc?.();
  const mem0 = process.memoryUsage(); let peak = 0;
  const sampler = setInterval(() => { const m2 = process.memoryUsage(); peak = Math.max(peak, (m2.heapUsed + m2.arrayBuffers) - (mem0.heapUsed + mem0.arrayBuffers)); }, 5);
  const four = await Promise.all([pull(tAdminA), pull(tAdminA), pull(tSupA), pull(tSupA)]);
  clearInterval(sampler);
  check("X3. 4 descargas simultáneas completas e íntegras (sha256 = original) de 8 MiB cada una",
    four.every((r) => r.status === 200 && r.bytes === bigPdf.length && r.sha === bigSha && r.error === null),
    { results: four.map((r) => [r.status, r.bytes, r.error]), processPeakMiB_informativo: (peak / 1048576).toFixed(1) });

  // Cupo por persona (2): con 2 transmisiones ACTIVAS en el backend, una tercera recibe 429 con Retry-After; luego todo
  // termina bien. Determinista, sin esperas fijas: el proxy de S3 retiene ambas lecturas tras su primer fragmento (el
  // backend sigue transmitiendo, con su cupo ocupado) y el limitador real confirma 2 transmisiones activas.
  const { walletDownloadLimiter } = await import("../src/modules/caregiverWallet/walletDownloadLimiter.js");
  const holdTwo = s3Proxy.holdNext(2, bigPdf.length);
  const held = [pull(tAdminA), pull(tAdminA)];
  await withDeadline(holdTwo.held, 30_000, "X4: las 2 transmisiones no llegaron a quedar retenidas en el origen");
  const activeWhileHeld = walletDownloadLimiter.stats().active;
  const third = await realFetch(bigPath, { headers: { Authorization: `Bearer ${tAdminA}` } });
  const thirdBody = await third.json().catch(() => ({})) as Json;
  const otherUser = await pull(tSupA);
  holdTwo.release();
  const heldDone = await Promise.all(held);
  check("X4. Cupo de 2 transmisiones por persona: con 2 transmisiones activas (comprobado en el limitador), la tercera responde 429 WALLET_DOWNLOAD_BUSY con Retry-After; otra persona no se ve afectada; las retenidas terminan íntegras",
    activeWhileHeld === 2 && third.status === 429 && thirdBody.error === "WALLET_DOWNLOAD_BUSY" && third.headers.get("retry-after") === "5" && otherUser.sha === bigSha
      && heldDone.every((r) => r.bytes === bigPdf.length && r.sha === bigSha), { activeWhileHeld, third: third.status, other: otherUser.bytes, held: heldDone.map((r) => r.bytes) });

  // Revocación DURANTE una descarga: con la transmisión ACTIVA en el backend (lectura de S3 retenida tras su primer
  // fragmento y 1 transmisión activa en el limitador), la cuidadora revoca; al reanudar, la transmisión se corta y el
  // archivo nunca llega completo. Determinista, sin esperas fijas.
  const logMark = logged.length;
  const holdMid = s3Proxy.holdNext(1, bigPdf.length);
  const midP = pull(tAdminA);
  await withDeadline(holdMid.held, 30_000, "X5: la transmisión no llegó a quedar retenida en el origen");
  const activeAtRevoke = walletDownloadLimiter.stats().active;
  const revokeMid = await call("DELETE", `/me/wallet/grants/${bigGrant}`, tAna);
  if (revokeMid.status !== 204) throw new Error("revoke failed");
  holdMid.release();
  const mid = await midP;
  const interrupted = logged.slice(logMark).some((l) => l.includes("wallet_shared_stream_interrupted") && l.includes("REVOKED"));
  check("X5. Revocar durante una descarga activa (comprobado en el limitador) corta la transmisión: el archivo NO llega completo y queda registrado el corte (REVOKED)",
    activeAtRevoke === 1 && mid.status === 200 && mid.bytes < bigPdf.length && mid.sha !== bigSha && interrupted, { activeAtRevoke, bytes: mid.bytes, of: bigPdf.length, error: mid.error, interrupted });
  const afterMid = await call("GET", `${listPath(A)}/${bigGrant}/download`, tAdminA);
  check("X6. Tras la revocación, una nueva solicitud se niega antes de transmitir (404)", afterMid.status === 404, afterMid.status);
  // Tope de costo: 60 descargas por persona y hora (se simulan 60 registros recientes de supA).
  const gRate = (await call("POST", "/me/wallet/grants", tAna, { credentialId: cred1, organizationId: A, scope: "DOCUMENT", consentVersion: "2027-01-v2" })).body.id as string;
  const recent = (await q<{ n: string }>(`SELECT count(*) n FROM caregiver_wallet_events WHERE actor_user_id=$1 AND event='ORG_DOWNLOADED' AND created_at > now() - interval '1 hour'`, [supA.id])).rows[0].n;
  await q(`INSERT INTO caregiver_wallet_events (worker_id, actor_user_id, event, organization_id, actor_role, detail)
           SELECT $1, $2, 'ORG_DOWNLOADED', $3, 'SUPERVISOR', '{}'::jsonb FROM generate_series(1, $4::int)`, [anaW, supA.id, A, 60 - Number(recent)]);
  const rate = await realFetch(`${base}${listPath(A)}/${gRate}/download`, { headers: { Authorization: `Bearer ${tSupA}` } });
  const rateBody = await rate.json().catch(() => ({})) as Json;
  const otherOk = await realFetch(`${base}${listPath(A)}/${gRate}/download`, { headers: { Authorization: `Bearer ${tAdminA}` } });
  await otherOk.arrayBuffer();
  check("X9. Tope de costo: con 60 descargas en la última hora, la siguiente de esa persona responde 429 WALLET_DOWNLOAD_RATE_LIMIT (Retry-After 3600); otra persona sigue pudiendo",
    rate.status === 429 && rateBody.error === "WALLET_DOWNLOAD_RATE_LIMIT" && rate.headers.get("retry-after") === "3600" && otherOk.status === 200, [rate.status, rateBody.error, otherOk.status]);
  // Carga en PostgreSQL del monitoreo durante la transmisión: comprobaciones por descarga y costo de cada una.
  const guardMod = (await import("../src/modules/caregiverWallet/walletStreamGuard.js")).GuardedStream;
  const gLoad = (await call("POST", "/me/wallet/grants", tAna, { credentialId: bigCred, organizationId: A, scope: "DOCUMENT", consentVersion: "2027-01-v2" })).body.id as string;
  const fileLoad = (await q<{ id: string }>(`SELECT id FROM caregiver_wallet_files WHERE credential_id=$1 AND status='active' ORDER BY version DESC LIMIT 1`, [bigCred])).rows[0].id;
  const c0 = guardMod.recheckCount; const t0 = Date.now();
  const slow = await (async () => {
    const res = await realFetch(`${base}${listPath(A)}/${gLoad}/download`, { headers: { Authorization: `Bearer ${tAdminA}` } });
    const reader = res.body!.getReader(); let bytes = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; await new Promise((r) => setTimeout(r, 15)); }
    return bytes;
  })();
  const secs = (Date.now() - t0) / 1000; const checks = guardMod.recheckCount - c0;
  const N = 300; const lat: number[] = [];
  const cl = await rtPool.connect();
  try {
    for (let i = 0; i < N; i++) {
      const s0 = process.hrtime.bigint();
      await cl.query("BEGIN");
      await cl.query(`SELECT set_config('app.current_user_id', $1, true)`, [adminA.id]);
      await cl.query(`SELECT set_config('app.current_org_id', $1, true)`, [A]);
      await cl.query(`SELECT set_config('app.is_superadmin', 'false', true)`);
      await cl.query(`SELECT 1 FROM organization_memberships WHERE user_id=$1 AND organization_id=$2 AND status='active'`, [adminA.id, A]);
      await cl.query(`SELECT public.app_wallet_org_download_allowed($1,$2,$3)`, [anaW, gLoad, fileLoad]);
      await cl.query("COMMIT");
      lat.push(Number(process.hrtime.bigint() - s0) / 1e6);
    }
  } finally { cl.release(); }
  lat.sort((a, b) => a - b);
  const p50 = lat[Math.floor(N * 0.5)], p95 = lat[Math.floor(N * 0.95)];
  const exp = (await q<{ plan: Json }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT public.app_wallet_org_download_allowed($1,$2,$3)`, [anaW, gLoad, fileLoad])).rows[0];
  const execMs = Number(((exp as unknown as { "QUERY PLAN": Json[] })["QUERY PLAN"][0])["Execution Time"]);
  const perStreamPerSec = checks / secs;
  const worstTxPerSec = 8 * Math.max(perStreamPerSec, 4);
  const poolShare = (worstTxPerSec * p95) / 1000 / 10;
  check(`X10. Carga en PostgreSQL: ${checks} comprobaciones en una descarga lenta de ${secs.toFixed(1)} s (${perStreamPerSec.toFixed(2)}/s, tope 4/s); cada una p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms (función ${execMs.toFixed(2)} ms); peor caso con 8 transmisiones ≈ ${worstTxPerSec} tx/s ≈ ${(poolShare * 100).toFixed(1)}% del pool de 10`,
    slow === bigPdf.length && perStreamPerSec <= 4.5 && p95 < 25 && poolShare < 0.25, { checks, secs, p50, p95, execMs, poolShare });
  const maxBuf = (await import("../src/modules/caregiverWallet/walletStreamGuard.js")).GuardedStream.maxBufferedBytes;
  check(`X8. Memoria acotada: el backend nunca retiene más de 1 MiB por transmisión (con clientes rápidos, detenidos y cortados), frente a 8 MiB por archivo — medido: ${Math.round(maxBuf / 1024)} KiB`,
    maxBuf > 0 && maxBuf < 1024 * 1024, { maxBufferedKiB: Math.round(maxBuf / 1024) });
  const slots = (await import("../src/modules/caregiverWallet/walletDownloadLimiter.js")).walletDownloadLimiter.stats();
  check("X7. Todos los cupos se liberan al terminar, al cortarse o al negarse (0 transmisiones activas)", slots.active === 0 && slots.users === 0, slots);

  // ------------------------------------------------------------------------------- 9. Control negativo
  // Sabotaje: la función que decide quién mira devuelve SIEMPRE un rol. La matriz debe detectarlo.
  const original = (await q<{ def: string }>(`SELECT pg_get_functiondef('public.app_wallet_org_actor_role()'::regprocedure) def`)).rows[0].def;
  await q(`CREATE OR REPLACE FUNCTION public.app_wallet_org_actor_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$ SELECT 'SUPERVISOR'::text $$`);
  const sab = await matrix();
  await q(original);
  const restored = await matrix();
  check("N1. Control negativo: con la comprobación de la persona autorizada saboteada, la matriz FALLA (no autorizadas, no gestoras, otra organización y plataforma entran); restaurada, vuelve a pasar",
    !sab.unauthorizedManagers && !sab.nonManagers && !sab.platform && restored.unauthorizedManagers && restored.nonManagers && restored.platform && restored.otherOrgs,
    { sab: { u: sab.unauthorizedManagers, n: sab.nonManagers, p: sab.platform }, restored: { u: restored.unauthorizedManagers, n: restored.nonManagers } });

  // ------------------------------------------------------------------------------- 10. Higiene
  check("H1. Ningún 500 en todo el recorrido", errors500.length === 0, errors500);
  const leak = logged.filter((l) => /wallet\/[0-9a-f-]{36}/.test(l) || l.includes(ana.email) || /X-Amz-Signature/.test(l));
  check("H2. Los logs no contienen claves del almacenamiento, URLs firmadas ni correos", leak.length === 0, leak.slice(0, 3));

  // ------------------------------------------------------------------------------- resultado
  await cleanup.run();
  const failed = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"}  ${r.check}${r.pass ? "" : `\n      ${r.detail.slice(0, 600)}`}\n`);
  process.stdout.write(`\n192 caregiver wallet sharing: ${results.length - failed.length}/${results.length} passed\n`);
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (e) => {
  process.stdout.write(`FATAL ${(e as Error).stack}\n`);
  await cleanup.run().catch((c) => process.stdout.write(`${(c as Error).message}\n`));
  process.exit(1);
});
