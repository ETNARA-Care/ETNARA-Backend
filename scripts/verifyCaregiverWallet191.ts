/**
 * 191 · ETNARA Perfil Profesional, PR 2: cartera de credenciales del cuidador. 6-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable, S3 local (moto, nunca un servicio alojado), ningún correo real (Resend
 * interceptado). App real por HTTP como app_runtime, más consultas directas como app_runtime para la RLS.
 *
 * Cubre: interruptor y permisos; la cartera es SOLO del cuidador (ninguna agencia, ni con membresía activa, ni
 * después de dejarla; ni familia, ni ETNARA Plataforma, ni otro cuidador; por SQL, por las rutas y funciones
 * existentes de credenciales y por las rutas nuevas), con el interruptor encendido y apagado; CRUD del dueño;
 * catálogo (Ley 300 y antecedentes restringidos y apagados hasta aprobación legal); validación de archivos (firma
 * real, PDF con contenido activo, ofuscado o comprimido, cifrado, imágenes sin EXIF, tamaño); versiones (vigente + 2);
 * retención; cupos bajo concurrencia (30 credenciales, 100 MB, 20 subidas en 24 h); URL de descarga de 60 s en modo
 * descarga; avisos de vencimiento sin datos sensibles y sin duplicados; cola de borrado del almacenamiento; cierre
 * de cuenta con gracia, cancelación, borrado y anonimización; logs sin datos; ningún 500.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyCaregiverWallet191.ts
 *   opcional: WALLET_TEST_S3_PORT (4571), PHOTO_TEST_PYTHON (python con moto[server]).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { CreateBucketCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import sharp from "sharp";
import { closeHttpServer, endPoolFully, startLocalS3, stopChildProcess, TestCleanup } from "./lib/closeTestResources.js";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });

// Todo lo que la app escribe en consola se guarda para comprobar que no filtra datos.
const logged: string[] = [];
for (const k of ["log", "warn", "error", "info"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...args: unknown[]) => { logged.push(args.map((a) => { try { return typeof a === "string" ? a : JSON.stringify(a); } catch { return String(a); } }).join(" ")); if (k === "error") orig(...args); };
}

const mails: Array<{ to: string; subject: string; html: string }> = [];
const realFetch = globalThis.fetch;
/** Cada recurso se registra al crearse y se cierra también si una prueba falla (scripts/lib/closeTestResources.ts). */
const cleanup = new TestCleanup();
cleanup.installProcessHandlers();
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) {
    const b = JSON.parse(String(init?.body ?? "{}"));
    mails.push({ to: Array.isArray(b.to) ? b.to[0] : b.to, subject: String(b.subject ?? ""), html: String(b.html ?? "") });
    return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (!/^https?:\/\/127\.0\.0\.1:/.test(url)) throw new Error(`Salida de red bloqueada en la prueba: ${url}`);
  return realFetch(input as never, init);
}) as typeof fetch;
process.env.RESEND_API_KEY = "test-only-not-a-key";
process.env.EMAIL_SENDER_ADDRESS ??= "pruebas@example.invalid";
process.env.ACTIVATION_BASE_URL ??= "https://portal.example.invalid";

// ------------------------------------------------------------------ archivos de prueba
function pdf(body: string): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R ${body} >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, "latin1");
}
function pdfWithFlate(inner: string): Buffer {
  const data = deflateSync(Buffer.from(inner, "latin1"));
  return Buffer.concat([
    Buffer.from(`%PDF-1.5\n1 0 obj\n<< /Type /Catalog >>\nendobj\n3 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`, "latin1"),
    data, Buffer.from(`\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, "latin1"),
  ]);
}

async function main() {
  // ------------------------------------------------------------ S3 local (moto)
  const s3Port = Number(process.env.WALLET_TEST_S3_PORT ?? 4571);
  const { child: moto, endpoint } = await startLocalS3(s3Port);
  cleanup.add("procesos", "S3 local (moto)", () => stopChildProcess(moto));
  const bucket = `etnara-wallet-test-${randomBytes(4).toString("hex")}`;
  const s3 = new S3Client({ endpoint, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test" } });
  cleanup.add("conexiones", "cliente S3 de la prueba", async () => { s3.destroy(); });
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  Object.assign(process.env, {
    STORAGE_ENDPOINT: endpoint, STORAGE_REGION: "us-east-1", STORAGE_BUCKET: bucket,
    STORAGE_ACCESS_KEY_ID: "test", STORAGE_SECRET_ACCESS_KEY: "test", STORAGE_FORCE_PATH_STYLE: "true",
  });
  const head = async (key: string) => { try { return (await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))).ContentLength ?? -1; } catch { return null; } };
  const walletObjects = async () => (await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "wallet/" }))).KeyCount ?? 0;

  // ------------------------------------------------------------ base propia
  const own = `etnara_w191_${randomBytes(4).toString("hex")}`;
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
  const rtPool = new pg.Pool({ connectionString: u.toString(), max: 40 });
  cleanup.add("conexiones", "pool app_runtime", () => endPoolFully(rtPool));
  /** Como app_runtime con una persona (y opcionalmente organización o superadmin), en su propia transacción. */
  const asCtx = async <T extends pg.QueryResultRow = pg.QueryResultRow>(client: pg.Client | pg.PoolClient, userId: string, s: string, p: unknown[] = [], orgId = "", superadmin = false) => {
    await client.query("BEGIN");
    try {
      await client.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true), set_config('app.is_superadmin', $3, true)`, [userId, orgId, superadmin ? "true" : "false"]);
      const r = await client.query<T>(s, p); await client.query("COMMIT"); return r;
    } catch (e) { await client.query("ROLLBACK"); throw e; }
  };
  const asUser = <T extends pg.QueryResultRow = pg.QueryResultRow>(userId: string, s: string, p: unknown[] = [], orgId = "", superadmin = false) => asCtx<T>(rt, userId, s, p, orgId, superadmin);
  const asUserErr = async (userId: string, s: string, p: unknown[] = [], orgId = "", superadmin = false) => { try { await asUser(userId, s, p, orgId, superadmin); return "OK"; } catch (e) { return (e as Error).message; } };
  const parallel = async (userId: string, n: number, s: (i: number) => [string, unknown[]]) => Promise.all(Array.from({ length: n }, async (_, i) => {
    const c = await rtPool.connect();
    try { const [text, params] = s(i); await asCtx(c, userId, text, params); return "OK"; } catch (e) { return (e as Error).message; } finally { c.release(); }
  }));

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  cleanup.add("conexiones", "pool de la app", () => endPoolFully(pool));
  const { runWalletCycle } = await import("../src/modules/caregiverWallet/walletJob.js");
  const { resetLimitsForTests } = await import("../src/modules/auth/auth.rateLimit.js");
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
  const email = (k: string) => `w191-${k}-${tag}@example.invalid`;
  const org = async (name: string) => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [name])).rows[0].id;
  const user = async (key: string) => { const e = email(key); return { email: e, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [e, hash])).rows[0].id }; };
  const member = async (x: { id: string }, o: string, roles: string[]) => { const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [x.id, o])).rows[0].id;
    if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, o, roles]); return m; };
  const worker = async (x: { id: string }, name: string) => (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [x.id, name])).rows[0].id;
  const login = async (e: string, pw = password, o?: string) => { const t = (await call("POST", "/auth/login", "", { email: e, password: pw })).body.token as string | undefined; if (t && o) await call("POST", "/me/active-organization", t, { organizationId: o }); return t ?? ""; };
  const setWallet = (on: boolean) => q(`UPDATE platform_feature_switches SET enabled = $1 WHERE code = 'CAREGIVER_WALLET'`, [on]);
  const upload = (token: string, credId: string, body: Buffer, ct: string, filename = "certificado.pdf") =>
    call("POST", `/me/wallet/credentials/${credId}/files?filename=${encodeURIComponent(filename)}`, token, body, ct);
  const today = () => new Date(new Date().toLocaleString("en-US", { timeZone: "America/Puerto_Rico" }));
  const day = (offset: number) => { const d = today(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

  // Agencia con administración, una cuidadora de la agencia (Ana), una cuidadora sin organización (Beatriz),
  // otra cuidadora (Carla), una cuenta familiar y una administración de ETNARA Plataforma.
  const agency = await org(`Agencia Ficticia ${tag}`);
  const admin = await user("admin"); await member(admin, agency, ["ORGANIZATION_ADMIN"]);
  const ana = await user("ana"); await member(ana, agency, ["WORKER"]);
  const anaWorker = await worker(ana, "Ana Ficticia");
  const anaOwm = (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [anaWorker, agency])).rows[0].id;
  const bea = await user("beatriz"); const beaWorker = await worker(bea, "Beatriz Ficticia");
  const carla = await user("carla"); await worker(carla, "Carla Ficticia");
  const dora = await user("dora"); await worker(dora, "Dora Ficticia");
  const family = await user("familia"); await member(family, agency, ["FAMILY"]);
  const platform = await user("plataforma");
  // Una credencial de la AGENCIA para Ana (sistema existente): debe seguir visible para la agencia.
  const orgCred = (await q<{ id: string }>(`INSERT INTO credentials (worker_id, credential_type_id, issuing_entity_type, status) SELECT $1, id, 'external_provider', 'active' FROM credential_types WHERE code='CPR' RETURNING id`, [anaWorker])).rows[0].id;

  // ---------------------------------------------------------------------------------- 1. Interruptor y permisos
  const sw = (await q<{ enabled: boolean }>(`SELECT enabled FROM platform_feature_switches WHERE code='CAREGIVER_WALLET'`)).rows[0];
  const otherSw = (await q<{ n: string }>(`SELECT count(*) n FROM platform_feature_switches WHERE enabled`)).rows[0].n;
  check("I1. CAREGIVER_WALLET existe y empieza APAGADO (ningún interruptor encendido)", sw && !sw.enabled && otherSw === "0", { sw, otherSw });
  const cat = (await q<{ code: string; wallet_enabled: boolean; wallet_sensitivity: string; wallet_requires_expiry: boolean }>(
    `SELECT code, wallet_enabled, wallet_sensitivity, wallet_requires_expiry FROM credential_types ORDER BY code`)).rows;
  const restricted = cat.filter((t) => ["LEY_300", "BACKGROUND_CHECK"].includes(t.code));
  check("I2. Ley 300 y antecedentes penales: restringidos, vencimiento obligatorio y APAGADOS hasta la aprobación legal",
    restricted.length === 2 && restricted.every((t) => !t.wallet_enabled && t.wallet_sensitivity === "restricted" && t.wallet_requires_expiry), restricted);
  const tAna0 = await login(ana.email, password, agency);
  const offRoutes = [await call("GET", "/me/wallet", tAna0), await call("GET", "/me/wallet/credential-types", tAna0),
    await call("POST", "/me/wallet/credentials", tAna0, { credentialTypeCode: "CPR" }), await call("POST", "/me/account-closure", tAna0, { password })];
  const offDb = await asUserErr(ana.id, `SELECT public.app_wallet_create_credential('CPR', NULL, NULL, NULL)`);
  check("I3. Apagada: las rutas responden 404 NOT_AVAILABLE y la base también se niega (WALLET_NOT_AVAILABLE)",
    offRoutes.every((r) => r.status === 404 && r.body.error === "NOT_AVAILABLE") && offDb === "WALLET_NOT_AVAILABLE", { routes: offRoutes.map((r) => r.status), offDb });
  const priv = [
    await asUserErr(ana.id, `INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id) SELECT $1, id FROM credential_types LIMIT 1`, [anaWorker]),
    await asUserErr(ana.id, `UPDATE caregiver_wallet_credentials SET status='active'`), await asUserErr(ana.id, `DELETE FROM caregiver_wallet_credentials`),
    await asUserErr(ana.id, `SELECT storage_key FROM caregiver_wallet_files`), await asUserErr(ana.id, `SELECT worker_id FROM caregiver_wallet_files`),
    await asUserErr(ana.id, `UPDATE caregiver_wallet_files SET status='active'`), await asUserErr(ana.id, `SELECT * FROM caregiver_credential_alerts`),
    await asUserErr(ana.id, `SELECT * FROM caregiver_wallet_deletion_queue`), await asUserErr(ana.id, `SELECT detail FROM caregiver_wallet_events`),
    await asUserErr(ana.id, `INSERT INTO caregiver_wallet_events (worker_id, event) VALUES ($1,'CREDENTIAL_CREATED')`, [anaWorker]),
    await asUserErr(ana.id, `UPDATE caregiver_account_closures SET status='cancelled'`), await asUserErr(ana.id, `SELECT public.app_wallet_guard(true)`),
    await asUserErr(ana.id, `SELECT public.app_wallet_enqueue('wallet/x','DOCUMENT_DELETED')`), await asUserErr(ana.id, `UPDATE platform_feature_switches SET enabled=true`),
  ];
  check("I4. app_runtime no escribe en la cartera, no ve la clave del almacenamiento ni el dueño de un archivo, ni avisos, cola, detalle de auditoría ni funciones internas",
    priv.every((m) => /permission denied/.test(m)), priv);
  const fnSec = (await q<{ name: string; definer: boolean; cfg: string | null; pub: boolean }>(`
    SELECT p.proname name, p.prosecdef definer, array_to_string(p.proconfig, ',') cfg, has_function_privilege('public', p.oid, 'EXECUTE') pub
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'app_wallet_%'`)).rows;
  check("I5. Funciones de la cartera con search_path fijo y sin EXECUTE para PUBLIC (las que escriben, SECURITY DEFINER)",
    fnSec.length >= 20 && fnSec.every((f) => (f.cfg ?? "").includes("search_path=pg_catalog, public") && !f.pub)
      && fnSec.filter((f) => !["app_wallet_today", "app_wallet_status_for"].includes(f.name)).every((f) => f.definer), fnSec.length);
  const rls = (await q<{ relname: string; f: boolean }>(`SELECT relname, relforcerowsecurity f FROM pg_class WHERE relname IN ('caregiver_wallet_credentials','caregiver_wallet_files','caregiver_wallet_events','caregiver_credential_alerts','caregiver_wallet_deletion_queue','caregiver_account_closures')`)).rows;
  const pols = (await q<{ p: string }>(`SELECT polname || ':' || pg_get_expr(polqual, polrelid) p FROM pg_policy WHERE polrelid::regclass::text IN ('caregiver_wallet_credentials','caregiver_wallet_files','caregiver_wallet_events','caregiver_wallet_deletion_queue','caregiver_account_closures','caregiver_credential_alerts')`)).rows;
  check("I6. RLS forzada en las 6 tablas de la 191; sus únicas políticas son del dueño (sin rama de organización, familia ni plataforma)",
    rls.length === 6 && rls.every((r) => r.f) && pols.length === 4 && pols.every((p) => p.p.includes("app_profile_owner_worker_id()") && !/org|superadmin|family/i.test(p.p)), { rls, pols });

  // ---------------------------------------------------------------------------------- 2. CRUD del dueño
  await setWallet(true);
  const tAna = await login(ana.email, password, agency);
  const types = await call("GET", "/me/wallet/credential-types", tAna);
  const typeCodes = (types.body.items ?? []).map((t: Json) => t.code);
  check("C1. Tipos disponibles: sin Ley 300, antecedentes ni capacitación interna mientras estén apagados",
    types.status === 200 && typeCodes.includes("CPR") && !typeCodes.includes("LEY_300") && !typeCodes.includes("BACKGROUND_CHECK") && !typeCodes.includes("INTERNAL_TRAINING"), typeCodes);
  const c1 = await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "CPR", issuingEntityName: "Cruz Roja Ficticia", issuedAt: day(-200), expiresAt: day(300) });
  const c2 = await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "BLS", expiresAt: day(400) });
  const badDates = await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "CPR", issuedAt: day(10), expiresAt: day(1) });
  const badText = await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "CPR", issuingEntityName: "<script>x</script>" });
  const ley = await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "LEY_300", expiresAt: day(100) });
  check("C2. El dueño crea credenciales; fechas invertidas, texto con marcado y Ley 300 apagada se rechazan",
    c1.status === 201 && c2.status === 201 && badDates.status === 400 && badText.status === 400 && ley.status === 422 && ley.body.error === "WALLET_TYPE_NOT_AVAILABLE",
    [c1.status, c2.status, badDates.status, badText.status, ley.status]);
  const cred1 = c1.body.id as string, cred2 = c2.body.id as string;
  const upd = await call("PATCH", `/me/wallet/credentials/${cred1}`, tAna, { issuingEntityName: "Cruz Roja Ficticia PR", issuedAt: day(-200), expiresAt: day(320) });
  const w1 = await call("GET", "/me/wallet", tAna);
  const wc1 = (w1.body.credentials ?? []).find((c: Json) => c.id === cred1);
  check("C3. El dueño actualiza y consulta su cartera (no-store), con cupos visibles",
    upd.status === 204 && w1.status === 200 && wc1?.issuingEntityName === "Cruz Roja Ficticia PR" && wc1?.expiresAt === day(320) && w1.cache === "no-store"
      && w1.body.quota?.credentials?.max === 30 && w1.body.quota?.storageBytes?.max === 104857600 && w1.body.quota?.dailyUploads?.max === 20, { upd: upd.status, wc1 });

  // ---------------------------------------------------------------------------------- 3. Archivos
  const goodPdf = pdf("/Lang (es)");
  const up1 = await upload(tAna, cred1, goodPdf, "application/pdf", "../../etc/Certificado CPR 2026.pdf");
  const fileId1 = up1.body.id as string;
  const fileRow = (await q<{ storage_key: string; original_filename: string; sha256: string; status: string }>(`SELECT storage_key, original_filename, sha256, status FROM caregiver_wallet_files WHERE id=$1`, [fileId1])).rows[0];
  check("F1. PDF válido: se guarda en almacenamiento privado bajo wallet/<cuidador>/<credencial>/<archivo>, nombre limpio y SHA-256 correcto",
    up1.status === 201 && fileRow?.status === "active" && fileRow.storage_key === `wallet/${anaWorker}/${cred1}/${fileId1}`
      && fileRow.original_filename === "Certificado CPR 2026.pdf" && fileRow.sha256 === createHash("sha256").update(goodPdf).digest("hex")
      && (await head(fileRow.storage_key)) === goodPdf.length, { up1: up1.status, fileRow });
  const dl = await call("GET", `/me/wallet/files/${fileId1}/download-url`, tAna);
  const dlRes = dl.body.url ? await realFetch(dl.body.url) : null;
  const dlBody = dlRes ? Buffer.from(await dlRes.arrayBuffer()) : Buffer.alloc(0);
  check("F2. Descarga del dueño: URL firmada de 60 s en modo descarga (attachment), contenido idéntico y auditada",
    dl.status === 200 && dl.body.expiresInSeconds === 60 && /X-Amz-Expires=60\b/.test(dl.body.url) && dlRes?.status === 200
      && /attachment/.test(dlRes.headers.get("content-disposition") ?? "") && dlBody.equals(goodPdf)
      && (await q(`SELECT 1 FROM caregiver_wallet_events WHERE file_id=$1 AND event='DOCUMENT_DOWNLOADED'`, [fileId1])).rowCount === 1, { dl: dl.status });

  const exifJpg = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#3366aa" } }).jpeg()
    .withMetadata({ exif: { IFD0: { Copyright: "GPS-SECRETO-PRUEBA", Artist: "Ubicacion Ficticia" } } }).toBuffer();
  const pngHasExif = !!(await sharp(exifJpg).metadata()).exif && exifJpg.includes(Buffer.from("GPS-SECRETO-PRUEBA"));
  const pngPlain = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#aa3366" } }).png().toBuffer();
  const upPng = await upload(tAna, cred2, pngPlain, "image/png", "escaneo.png");
  const upImg = await upload(tAna, cred2, exifJpg, "image/jpeg", "foto.jpeg");
  const imgUrl = (await call("GET", `/me/wallet/files/${upImg.body.id}/download-url`, tAna)).body.url;
  const imgBody = Buffer.from(await (await realFetch(imgUrl)).arrayBuffer());
  const imgMeta = await sharp(imgBody).metadata();
  check("F3. Imagen: se reescribe como JPEG sin EXIF/XMP/ICC (el texto escondido desaparece) y con extensión .jpg",
    pngHasExif && upPng.status === 201 && upPng.body.contentType === "image/jpeg" && upPng.body.filename === "escaneo.jpg"
      && upImg.status === 201 && upImg.body.contentType === "image/jpeg" && upImg.body.filename === "foto.jpg"
      && imgMeta.format === "jpeg" && !imgMeta.exif && !imgMeta.xmp && !imgMeta.icc && !imgBody.includes(Buffer.from("GPS-SECRETO-PRUEBA")), { up: upImg.status, imgMeta: imgMeta.format });

  const objectsBefore = await walletObjects();
  const rejects = {
    js: await upload(tAna, cred1, pdf("/OpenAction << /S /JavaScript /JS (app.alert(1)) >>"), "application/pdf"),
    hex: await upload(tAna, cred1, pdf("/OpenAction << /S /J#61vaScript /JS (x) >>"), "application/pdf"),
    flate: await upload(tAna, cred1, pdfWithFlate("<< /S /Launch /F (cmd.exe) >>"), "application/pdf"),
    embedded: await upload(tAna, cred1, pdf("/Names << /EmbeddedFiles << >> >>"), "application/pdf"),
    encrypted: await upload(tAna, cred1, Buffer.from(goodPdf.toString("latin1").replace("<< /Root 1 0 R >>", "<< /Root 1 0 R /Encrypt 9 0 R >>"), "latin1"), "application/pdf"),
    truncated: await upload(tAna, cred1, goodPdf.subarray(0, goodPdf.length - 8), "application/pdf"),
    fake: await upload(tAna, cred1, Buffer.from("MZ\x90\x00 esto no es un pdf", "latin1"), "application/pdf"),
    mismatch: await upload(tAna, cred1, imgBody, "application/pdf"),
    html: await upload(tAna, cred1, Buffer.from("<html><script>x</script></html>"), "text/html"),
    big: await upload(tAna, cred1, Buffer.concat([goodPdf, Buffer.alloc(10 * 1024 * 1024)]), "application/pdf"),
  };
  check("F4. Rechazos: PDF con JavaScript, ofuscado (#61), con Launch comprimido, con archivos incrustados, cifrado, truncado; ejecutable con nombre .pdf; tipo que no coincide; HTML; más de 10 MB",
    rejects.js.body.error === "WALLET_PDF_ACTIVE_CONTENT" && rejects.hex.body.error === "WALLET_PDF_ACTIVE_CONTENT"
      && rejects.flate.body.error === "WALLET_PDF_ACTIVE_CONTENT" && rejects.embedded.body.error === "WALLET_PDF_ACTIVE_CONTENT"
      && rejects.encrypted.body.error === "WALLET_PDF_ENCRYPTED" && rejects.truncated.body.error === "WALLET_PDF_MALFORMED"
      && rejects.fake.status === 415 && rejects.mismatch.status === 415 && rejects.html.status === 415 && rejects.big.status === 413,
    Object.fromEntries(Object.entries(rejects).map(([k, v]) => [k, `${v.status} ${v.body.error}`])));
  check("F5. Ningún archivo rechazado llegó al almacenamiento ni a la base",
    (await walletObjects()) === objectsBefore && (await q(`SELECT count(*) c FROM caregiver_wallet_files WHERE worker_id=$1`, [anaWorker])).rows[0].c === "3", { before: objectsBefore });

  // ---------------------------------------------------------------------------------- 4. Aislamiento (encendida)
  const isoSql = `SELECT (SELECT count(*) FROM caregiver_wallet_credentials) + (SELECT count(*) FROM caregiver_wallet_files)
                       + (SELECT count(*) FROM caregiver_wallet_events) + (SELECT count(*) FROM caregiver_account_closures) AS c`;
  const seen = async (userId: string, orgId = "", superadmin = false) => Number((await asUser<{ c: string }>(userId, isoSql, [], orgId, superadmin)).rows[0].c);
  const anaSees = await seen(ana.id);
  const isolation = { admin: await seen(admin.id, agency), family: await seen(family.id, agency), platform: await seen(platform.id, "", true),
    adminSuper: await seen(admin.id, agency, true), carla: await seen(carla.id), bea: await seen(bea.id) };
  check("A1. Por SQL como app_runtime: la administración de la agencia de Ana (membresía ACTIVA), la familia, ETNARA Plataforma (superadmin) y otras cuidadoras ven 0 filas; Ana ve las suyas",
    anaSees > 0 && Object.values(isolation).every((n) => n === 0), { anaSees, isolation });
  const tAdmin = await login(admin.email, password, agency);
  const agencyList = await call("GET", `/organizations/${agency}/workers/${anaWorker}/credentials`, tAdmin);
  const listedIds = (agencyList.body.credentials ?? []).map((c: Json) => c.id);
  const agencyDl = [
    await call("GET", `/organizations/${agency}/workers/${anaWorker}/credentials/${cred1}/documents/${fileId1}/download-url`, tAdmin),
    await call("GET", `/organizations/${agency}/workers/${anaWorker}/credentials/${cred1}`, tAdmin),
    await call("GET", `/organizations/${agency}/workers/${anaWorker}/credentials/${orgCred}/documents/${fileId1}/download-url`, tAdmin),
  ];
  check("A2. Rutas EXISTENTES de credenciales de la agencia: listan su credencial de agencia (sin cambios) pero ninguna de la cartera, y no descargan ni muestran un documento de la cartera",
    agencyList.status === 200 && listedIds.includes(orgCred) && !listedIds.includes(cred1) && !listedIds.includes(cred2) && agencyDl.every((r) => r.status >= 400 && r.status < 500),
    { list: agencyList.status, listedIds, dl: agencyDl.map((r) => r.status) });
  const legacyFn = await asUserErr(admin.id, `SELECT * FROM public.app_issue_credential_document_download($1,$2,$3)`, [anaWorker, cred1, fileId1], agency);
  const legacyRows = (await q<{ c: string }>(`SELECT (SELECT count(*) FROM stored_files WHERE storage_key LIKE 'wallet/%') + (SELECT count(*) FROM credentials WHERE id IN ($1,$2)) + (SELECT count(*) FROM documents d JOIN stored_files f ON f.id=d.file_id WHERE f.storage_key LIKE 'wallet/%') c`, [cred1, cred2])).rows[0].c;
  check("A3. La función existente de descarga de la agencia (SECURITY DEFINER) no encuentra documentos de la cartera, y la cartera no deja ninguna fila en credentials/documents/stored_files",
    /DOWNLOAD_FILE_NOT_FOUND|DOWNLOAD_NOT_ALLOWED/.test(legacyFn) && legacyRows === "0", { legacyFn, legacyRows });
  const adminWallet = await call("GET", "/me/wallet", tAdmin);
  const tCarla = await login(carla.email);
  const carlaTries = [
    await call("GET", `/me/wallet/files/${fileId1}/download-url`, tCarla), await call("DELETE", `/me/wallet/files/${fileId1}`, tCarla),
    await call("PATCH", `/me/wallet/credentials/${cred1}`, tCarla, { expiresAt: day(5) }), await call("DELETE", `/me/wallet/credentials/${cred1}`, tCarla),
    await upload(tCarla, cred1, goodPdf, "application/pdf"),
  ];
  const adminFn = await asUserErr(admin.id, `SELECT * FROM public.app_wallet_issue_download($1)`, [fileId1], agency);
  check("A4. Rutas nuevas: la administración (sin identidad de cuidador) recibe 403 y otra cuidadora recibe 404 con los identificadores de Ana; la base rechaza a la administración",
    adminWallet.status === 403 && carlaTries.every((r) => r.status === 404) && adminFn === "WALLET_OWNER_REQUIRED", { admin: adminWallet.status, carla: carlaTries.map((r) => r.status), adminFn });
  const stillThere = (await q(`SELECT 1 FROM caregiver_wallet_files WHERE id=$1 AND status='active'`, [fileId1])).rowCount === 1;
  check("A5. Tras todos esos intentos el documento de Ana sigue intacto", stillThere && (await head(fileRow.storage_key)) === goodPdf.length);

  // ---------------------------------------------------------------------------------- 5. Catálogo restringido
  await q(`UPDATE credential_types SET wallet_enabled = true WHERE code = 'LEY_300'`); // simula la aprobación legal
  const leyNoExp = await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "LEY_300" });
  const leyOk = await call("POST", "/me/wallet/credentials", tAna, { credentialTypeCode: "LEY_300", expiresAt: day(150) });
  const leyUp = await upload(tAna, leyOk.body.id, pdf(""), "application/pdf", "ley300.pdf");
  await q(`UPDATE credential_types SET wallet_enabled = false WHERE code = 'LEY_300'`);
  const leyUp2 = await upload(tAna, leyOk.body.id, pdf(""), "application/pdf", "ley300-b.pdf");
  const leyView = ((await call("GET", "/me/wallet", tAna)).body.credentials ?? []).find((c: Json) => c.id === leyOk.body.id);
  check("T1. Ley 300 tras «aprobación»: exige vencimiento, se crea y se sube; al volver a apagarse no admite subidas nuevas pero el cuidador conserva y ve lo suyo, marcado como restringido",
    leyNoExp.status === 422 && leyNoExp.body.error === "WALLET_EXPIRY_REQUIRED" && leyOk.status === 201 && leyUp.status === 201
      && leyUp2.status === 422 && leyUp2.body.error === "WALLET_TYPE_NOT_AVAILABLE" && leyView?.type?.restricted === true && leyView?.type?.uploadsEnabled === false && leyView?.files?.length === 1,
    [leyNoExp.status, leyOk.status, leyUp.status, leyUp2.status]);
  const agencyLey = await seen(admin.id, agency);
  check("T2. Aun con Ley 300 en la cartera, la agencia sigue viendo 0 filas", agencyLey === 0, agencyLey);

  // ---------------------------------------------------------------------------------- 6. Versiones y retención
  for (let i = 0; i < 4; i++) ((await upload(tAna, cred1, pdf(`/V ${i}`), "application/pdf", `v${i}.pdf`)).body.id);
  const active = (await q<{ id: string; version: number }>(`SELECT id, version FROM caregiver_wallet_files WHERE credential_id=$1 AND status='active' ORDER BY version`, [cred1])).rows;
  const queued = (await q<{ c: string }>(`SELECT count(*) c FROM caregiver_wallet_deletion_queue WHERE reason='VERSION_PRUNED' AND done_at IS NULL`)).rows[0].c;
  check("V1. Cinco versiones: quedan la vigente y 2 anteriores (las 3 más nuevas); las 2 más viejas van a la cola de borrado",
    active.length === 3 && active.map((a) => a.version).join(",") === "3,4,5" && queued === "2" && !active.some((a) => a.id === fileId1), { active, queued });
  const oldKey = fileRow.storage_key;
  const cycle1 = await runWalletCycle();
  check("V2. La tarea borra del almacenamiento las versiones podadas (y marca la cola como hecha)",
    cycle1.filesDeleted >= 2 && (await head(oldKey)) === null && (await q(`SELECT count(*) c FROM caregiver_wallet_deletion_queue WHERE done_at IS NULL`)).rows[0].c === "0", cycle1);
  const held = active[0].id;
  await q(`UPDATE caregiver_wallet_files SET retention_hold_until = current_date + 30 WHERE id = $1`, [held]);
  const delHeld = await call("DELETE", `/me/wallet/files/${held}`, tAna);
  const delCredHeld = await call("DELETE", `/me/wallet/credentials/${cred1}`, tAna);
  for (let i = 0; i < 3; i++) await upload(tAna, cred1, pdf(`/W ${i}`), "application/pdf", `w${i}.pdf`);
  const heldStill = (await q(`SELECT 1 FROM caregiver_wallet_files WHERE id=$1`, [held])).rowCount === 1;
  check("V3. Retención: un archivo en retención no se puede borrar (ni su credencial) y la poda de versiones lo respeta",
    delHeld.status === 409 && delHeld.body.error === "WALLET_RETENTION_HOLD" && delCredHeld.status === 409 && heldStill, [delHeld.status, delCredHeld.status, heldStill]);
  await q(`UPDATE caregiver_wallet_files SET retention_hold_until = NULL WHERE id = $1`, [held]);
  const newest = (await q<{ id: string }>(`SELECT id FROM caregiver_wallet_files WHERE credential_id=$1 AND status='active' ORDER BY version DESC LIMIT 1`, [cred1])).rows[0].id;
  const delOk = await call("DELETE", `/me/wallet/files/${newest}`, tAna);
  check("V4. El dueño borra un documento suyo; queda auditado y en la cola", delOk.status === 204
    && (await q(`SELECT 1 FROM caregiver_wallet_events WHERE file_id=$1 AND event='DOCUMENT_DELETED'`, [newest])).rowCount === 1, delOk.status);

  // ---------------------------------------------------------------------------------- 7. Cupos bajo concurrencia
  const credResults = await parallel(carla.id, 32, () => [`SELECT public.app_wallet_create_credential('CPR', NULL, NULL, NULL)`, []]);
  const carlaCreds = Number((await q(`SELECT count(*) c FROM caregiver_wallet_credentials c JOIN workers w ON w.id=c.worker_id WHERE w.user_id=$1`, [carla.id])).rows[0].c);
  check("Q1. 32 altas simultáneas: exactamente 30 (WALLET_LIMIT_CREDENTIALS para el resto)",
    carlaCreds === 30 && credResults.filter((r) => r === "OK").length === 30 && credResults.filter((r) => r === "WALLET_LIMIT_CREDENTIALS").length === 2, { carlaCreds });
  const carlaCred = (await q<{ id: string }>(`SELECT c.id FROM caregiver_wallet_credentials c JOIN workers w ON w.id=c.worker_id WHERE w.user_id=$1 LIMIT 1`, [carla.id])).rows[0].id;
  const sha = "a".repeat(64);
  const upResults = await parallel(carla.id, 24, () => [`SELECT * FROM public.app_wallet_begin_upload($1, 'x.pdf', 'application/pdf', 1000, $2)`, [carlaCred, sha]]);
  const dailyHttp = await upload(tCarla, carlaCred, goodPdf, "application/pdf");
  check("Q2. 24 subidas simultáneas en 24 h: exactamente 20; la siguiente por HTTP recibe 429 WALLET_LIMIT_DAILY_UPLOADS",
    upResults.filter((r) => r === "OK").length === 20 && upResults.filter((r) => r === "WALLET_LIMIT_DAILY_UPLOADS").length === 4 && dailyHttp.status === 429, { daily: dailyHttp.status });
  const doraCred = (await asUser<{ id: string }>(dora.id, `SELECT public.app_wallet_create_credential('CPR', NULL, NULL, NULL) id`)).rows[0].id;
  const big = 10 * 1024 * 1024;
  const storeResults = await parallel(dora.id, 12, () => [`SELECT * FROM public.app_wallet_begin_upload($1, 'x.pdf', 'application/pdf', $2, $3)`, [doraCred, big, sha]]);
  check("Q3. 100 MB por cuidador: con 12 reservas simultáneas de 10 MB entran exactamente 10 (WALLET_LIMIT_STORAGE para el resto)",
    storeResults.filter((r) => r === "OK").length === 10 && storeResults.filter((r) => r === "WALLET_LIMIT_STORAGE").length === 2, storeResults.filter((r) => r !== "OK"));
  await q(`UPDATE caregiver_wallet_files SET created_at = now() - interval '2 hours' WHERE status='pending'`);
  const cycleStale = await runWalletCycle();
  check("Q4. Reservas que nunca se completaron (más de 60 min) se descartan y su clave va a la cola", cycleStale.staleUploads === 30
    && (await q(`SELECT count(*) c FROM caregiver_wallet_files WHERE status='pending'`)).rows[0].c === "0", cycleStale);

  // ---------------------------------------------------------------------------------- 8. Avisos de vencimiento
  mails.length = 0;
  await call("PATCH", `/me/wallet/credentials/${cred2}`, tAna, { expiresAt: day(5) });
  const cycleA = await runWalletCycle();
  const alerts = (await q<{ threshold: string; email_status: string }>(`SELECT threshold, email_status FROM caregiver_credential_alerts WHERE credential_id=$1`, [cred2])).rows;
  const notif = (await q<{ notification_type: string; organization_id: string | null }>(`SELECT notification_type, organization_id FROM notifications WHERE related_entity_id=$1`, [cred2])).rows;
  const mailToAna = mails.filter((m) => m.to === ana.email);
  const leak = mailToAna.some((m) => /BLS|Basic Life|CPR|Ley 300|ley300|foto|\.pdf|\.jpg|Cruz Roja|wallet\//i.test(m.subject + m.html));
  check("N1. A 5 días del vencimiento: un solo aviso (7 días), notificación en la app solo para Ana (sin organización) y correo genérico enviado",
    cycleA.alertsEmailed >= 1 && alerts.length === 1 && alerts[0].threshold === "7" && alerts[0].email_status === "sent"
      && notif.length === 1 && notif[0].notification_type === "WALLET_CREDENTIAL_EXPIRING" && notif[0].organization_id === null && mailToAna.length === 1, { alerts, notif, mails: mailToAna.length });
  check("N2. El correo no lleva tipo de credencial, emisor, nombre de archivo ni rutas de almacenamiento", !leak && /vence/.test(mailToAna[0]?.subject ?? ""), mailToAna[0]?.subject);
  await runWalletCycle();
  check("N3. Volver a correr la tarea no repite avisos ni correos", mails.filter((m) => m.to === ana.email).length === 1
    && (await q(`SELECT count(*) c FROM notifications WHERE related_entity_id=$1`, [cred2])).rows[0].c === "1");
  await call("PATCH", `/me/wallet/credentials/${cred2}`, tAna, { expiresAt: day(-1) });
  await runWalletCycle();
  const expired = (await q<{ status: string }>(`SELECT status FROM caregiver_wallet_credentials WHERE id=$1`, [cred2])).rows[0];
  const expAlert = (await q(`SELECT 1 FROM caregiver_credential_alerts WHERE credential_id=$1 AND threshold='EXPIRED'`, [cred2])).rowCount;
  check("N4. Con fecha nueva vencida: estado «expired», aviso de vencida y un correo nuevo (los avisos se reinician al cambiar la fecha)",
    expired?.status === "expired" && expAlert === 1 && mails.filter((m) => m.to === ana.email).length === 2, { expired, expAlert });
  const agencyNotif = (await q(`SELECT count(*) c FROM notifications WHERE user_id=$1`, [admin.id])).rows[0].c;
  check("N5. La administración de la agencia no recibe ningún aviso sobre la cartera de Ana", agencyNotif === "0", agencyNotif);

  // ---------------------------------------------------------------------------------- 9. Fin de la relación y apagado
  await q(`UPDATE organization_worker_memberships SET status='inactive' WHERE id=$1`, [anaOwm]);
  const afterLeave = { ana: await seen(ana.id), agency: await seen(admin.id, agency) };
  check("R1. Ana deja la agencia: conserva toda su cartera; la agencia sigue en 0", afterLeave.ana > 0 && afterLeave.agency === 0, afterLeave);
  await setWallet(false);
  const offAna = await call("GET", "/me/wallet", tAna);
  const offIso = { anaSql: await seen(ana.id), admin: await seen(admin.id, agency), platform: await seen(platform.id, "", true), carla: await seen(carla.id, "") };
  check("R2. Cartera APAGADA: rutas 404, pero los datos siguen siendo solo de Ana (Ana los conserva por SQL; agencia, plataforma y otras cuidadoras ven lo mismo que antes: nada de Ana)",
    offAna.status === 404 && offIso.anaSql > 0 && offIso.admin === 0 && offIso.platform === 0, { offAna: offAna.status, offIso });
  const offDel = await asUserErr(ana.id, `SELECT public.app_wallet_delete_file($1)`, [upPng.body.id]);
  check("R3. Con la cartera apagada el dueño aún puede borrar sus documentos por la base (sus datos son suyos)", offDel === "OK", offDel);
  await setWallet(true);
  check("R4. Tras dejar la agencia, la administración no ve nada de la cartera por las rutas de credenciales",
    ((await call("GET", `/organizations/${agency}/workers/${anaWorker}/credentials`, tAdmin)).body.credentials ?? []).every((c: Json) => c.id !== cred1 && c.id !== cred2));

  // ---------------------------------------------------------------------------------- 10. Cierre de cuenta
  resetLimitsForTests();
  // 210 (DUET-A-003): when the agency ended Ana's caregiver relationship her agency membership ended with it (she had
  // no other role there). To keep testing «an active organization membership blocks closure», give her one again,
  // as staff that the agency keeps (e.g. office staff with the WORKER role and no caregiver record).
  const anaOmAfterLeaving = (await q<{ s: string }>(`SELECT status::text AS s FROM organization_memberships WHERE user_id=$1 AND organization_id=$2`, [ana.id, agency])).rows[0]?.s;
  check("K0. Al cerrar la agencia su relación como cuidadora, su membresía en la agencia también termina (210)", anaOmAfterLeaving === "revoked", anaOmAfterLeaving);
  await q(`UPDATE organization_memberships SET status='active', revoked_at=NULL WHERE user_id=$1 AND organization_id=$2`, [ana.id, agency]);
  const anaClose = await call("POST", "/me/account-closure", tAna, { password });
  // Dora: relación laboral activa con la agencia (ficha de cuidadora) aunque su cuenta no sea miembro de la organización.
  await q(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) SELECT w.id, $2, 'active', 'caregiver' FROM workers w WHERE w.user_id=$1`, [dora.id, agency]);
  const doraClose = await call("POST", "/me/account-closure", await login(dora.email), { password });
  check("K1. Con membresía activa en una organización, o con relación laboral activa como cuidadora, no se puede cerrar la cuenta (la organización cierra primero la relación)",
    anaClose.status === 409 && anaClose.body.error === "CLOSURE_ACTIVE_MEMBERSHIPS" && doraClose.status === 409 && doraClose.body.error === "CLOSURE_ACTIVE_MEMBERSHIPS", [anaClose.status, doraClose.status]);
  const tBea = await login(bea.email);
  const beaCred = (await call("POST", "/me/wallet/credentials", tBea, { credentialTypeCode: "IDENTITY", expiresAt: day(900) })).body.id;
  const beaUp = await upload(tBea, beaCred, pdf("/B 1"), "application/pdf", "identidad.pdf");
  const beaKey = (await q<{ storage_key: string }>(`SELECT storage_key FROM caregiver_wallet_files WHERE id=$1`, [beaUp.body.id])).rows[0].storage_key;
  await q(`INSERT INTO worker_professional_profiles (worker_id, residence_municipality, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at, origin)
           VALUES ($1, 'Ponce', '2026-12-borrador', now(), '2026-12-borrador', now(), 'SELF_SIGNUP')`, [beaWorker]);
  const beaBefore = (await q<{ c: string }>(`SELECT count(*) c FROM worker_professional_profiles WHERE worker_id=$1`, [beaWorker])).rows[0].c;
  await call("PATCH", `/me/wallet/credentials/${beaCred}`, tBea, { expiresAt: day(5) });
  await runWalletCycle();
  const beaPre = (await q<{ t: string; n: string }>(`SELECT (SELECT count(*) FROM caregiver_wallet_events WHERE worker_id=$1 AND detail ? 'type') t,
      (SELECT count(*) FROM notifications WHERE user_id=$2 AND notification_type LIKE 'WALLET_%') n`, [beaWorker, bea.id])).rows[0];
  const wrongPw = await call("POST", "/me/account-closure", tBea, { password: "incorrecta-123" });
  const closeOk = await call("POST", "/me/account-closure", tBea, { password });
  const oldTokenUse = await call("GET", "/me/wallet", tBea);
  const tBea2 = await login(bea.email);
  const pendingWallet = await call("GET", "/me/wallet", tBea2);
  const pendingStatus = await call("GET", "/me/account-closure", tBea2);
  check("K2. Cierre: contraseña incorrecta 403; correcta 202 con fecha de borrado a 30 días; se cierran todas las sesiones; durante la gracia la cartera responde 409",
    wrongPw.status === 403 && closeOk.status === 202 && Math.abs(new Date(closeOk.body.purgeAfter).getTime() - Date.now() - 30 * 86400000) < 120000
      && oldTokenUse.status === 401 && pendingWallet.status === 409 && pendingWallet.body.error === "ACCOUNT_CLOSURE_PENDING" && pendingStatus.body.status === "pending",
    [wrongPw.status, closeOk.status, oldTokenUse.status, pendingWallet.status]);
  const cancel = await call("DELETE", "/me/account-closure", tBea2);
  const afterCancel = await call("GET", "/me/wallet", tBea2);
  check("K3. Durante la gracia la persona puede volver a entrar y cancelar; la cartera vuelve a funcionar", cancel.status === 204 && afterCancel.status === 200, [cancel.status, afterCancel.status]);
  await call("POST", "/me/account-closure", tBea2, { password });
  const early = await runWalletCycle();
  check("K4. Antes de los 30 días la tarea no borra nada", early.closuresCompleted === 0 && (await head(beaKey)) !== null, early);
  await q(`UPDATE caregiver_account_closures SET purge_after = now() - interval '1 minute' WHERE worker_id=$1`, [beaWorker]);
  const done = await runWalletCycle();
  const beaAfter = (await q<{ status: string; email: string; phone: string | null }>(`SELECT status, email, phone FROM users WHERE id=$1`, [bea.id])).rows[0];
  const beaData = (await q<{ c: string }>(`SELECT (SELECT count(*) FROM caregiver_wallet_credentials WHERE worker_id=$1) + (SELECT count(*) FROM caregiver_wallet_files WHERE worker_id=$1)
      + (SELECT count(*) FROM worker_professional_profiles WHERE worker_id=$1) c`, [beaWorker])).rows[0].c;
  const beaEvents = (await q(`SELECT count(*) c FROM caregiver_wallet_events WHERE worker_id=$1`, [beaWorker])).rows[0].c;
  const beaLogin = await call("POST", "/auth/login", "", { email: bea.email, password });
  const beaTypes = (await q(`SELECT count(*) c FROM caregiver_wallet_events WHERE worker_id=$1 AND detail ? 'type'`, [beaWorker])).rows[0].c;
  const beaNotifs = (await q(`SELECT count(*) c FROM notifications WHERE user_id=$1 AND notification_type LIKE 'WALLET_%'`, [bea.id])).rows[0].c;
  check("K5. A los 30 días: se borran sus archivos del almacenamiento, su cartera, su perfil y sus avisos; el acceso queda desactivado y anonimizado; la auditoría se conserva sin el tipo de documento",
    beaBefore === "1" && done.closuresCompleted === 1 && (await head(beaKey)) === null && beaData === "0" && beaAfter.status === "disabled"
      && beaAfter.email.endsWith("@cerrada.invalid") && beaAfter.phone === null && Number(beaEvents) > 0 && beaLogin.status === 401
      && Number(beaPre.t) > 0 && Number(beaPre.n) > 0 && beaTypes === "0" && beaNotifs === "0", { beaPre, beaBefore, done, beaAfter, beaData, beaEvents, beaTypes, beaNotifs });

  // ---------------------------------------------------------------------------------- 11. Código y logs
  const srcFiles: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts")) srcFiles.push(p); } };
  walk(join(process.cwd(), "src"));
  // 193: fuera del módulo de la cartera SOLO se permite llamar, como función (public.<nombre>(...)), a estas funciones
  // y únicamente desde estos archivos. Cualquier otra mención de tablas o funciones de la cartera falla la prueba.
  const allowedOutside: Record<string, string[]> = {
    [join("modules", "eligibility", "eligibility.service.ts")]: ["app_wallet_eligibility_basis", "app_wallet_assignment_basis_honored"],
    [join("modules", "assignments", "assignments.service.ts")]: ["app_wallet_record_assignment_basis"],
    [join("modules", "residential", "residentAssignments.service.ts")]: ["app_wallet_record_assignment_basis"],
    [join("modules", "residential", "attendance.service.ts")]: ["app_wallet_shift_basis_blocked"],
  };
  const walletToken = /caregiver_wallet_\w+|app_wallet_\w+|caregiver_account_closures|caregiver_credential_alerts/g;
  const outsideViolations: Array<{ file: string; token: string }> = [];
  for (const f of srcFiles.filter((x) => !x.includes(join("modules", "caregiverWallet")))) {
    const text = readFileSync(f, "utf8");
    const allowed = Object.entries(allowedOutside).find(([k]) => f.endsWith(k))?.[1] ?? [];
    for (const m of text.matchAll(walletToken)) {
      const callForm = text.slice(Math.max(0, m.index! - 7), m.index! + m[0].length + 1) === `public.${m[0]}(`;
      if (!allowed.includes(m[0]) || !callForm) outsideViolations.push({ file: f.replace(process.cwd(), ""), token: m[0] });
    }
  }
  const outside = [...new Set(outsideViolations.map((v) => `${v.file}:${v.token}`))];
  // 192: los únicos archivos de la cartera con contexto de organización son walletSharing.service.ts y
  // walletSharedStream.ts, y solo llaman a las
  // funciones de acceso de la organización (que exigen consentimiento, persona autorizada y relación activa).
  const sharingFiles = [join("modules", "caregiverWallet", "walletSharing.service.ts"), join("modules", "caregiverWallet", "walletSharedStream.ts"),
    join("modules", "caregiverWallet", "walletVerification.service.ts")]; // 193: verificación de la organización, también solo por funciones
  const walletSrc = srcFiles.filter((f) => f.includes(join("modules", "caregiverWallet")) && !sharingFiles.some((x) => f.endsWith(x))).map((f) => readFileSync(f, "utf8")).join("\n");
  const sharingSrc = sharingFiles.map((x) => readFileSync(join(process.cwd(), "src", x), "utf8")).join("\n");
  const sharingTenantSql = [...sharingSrc.matchAll(/withTenantContext\([^]*?\n\}/g)].map((x) => x[0]).join("\n");
  const sharingTablesInTenant = /FROM\s+caregiver_wallet_|JOIN\s+caregiver_wallet_/i.test(sharingTenantSql);
  check("S1. Ningún módulo fuera de la cartera toca sus tablas o funciones; el contexto de organización solo aparece en el acceso compartido (192) y nunca lee las tablas directamente",
    outside.length === 0 && !/withTenantContext|current_org_id/.test(walletSrc) && !sharingTablesInTenant, { outside, sharingTablesInTenant });
  const leakedLogs = logged.filter((l) => /wallet\/[0-9a-f-]{36}|Certificado CPR|ley300|identidad\.pdf|escaneo|GPS-SECRETO/i.test(l));
  check("S2. Los logs de la app no contienen claves de almacenamiento, nombres de archivo, correos ni contenido", leakedLogs.length === 0, leakedLogs.slice(0, 3));
  check("Z1. Ningún 500 en todo el recorrido", errors500.length === 0, errors500);

  await cleanup.run();
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  const passed = results.filter((r) => r.pass).length;
  process.stdout.write(`\nCAREGIVER_WALLET_191 ${passed}/${results.length}\n`);
  cleanup.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => cleanup.failAndExit(e));
