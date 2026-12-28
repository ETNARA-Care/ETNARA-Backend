/**
 * 212 · ETNARA Network N5A (fase 1): auditoría administrativa de ETNARA Central (A1, A2, A3, A8, A9 y A10). 14-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable (PostgreSQL local), ningún correo real. App real por HTTP como app_runtime y
 * consultas directas como app_runtime y como dueño de las tablas.
 *
 * Cubre: permisos, RLS, SECURITY DEFINER y search_path; solo Central; A1 (motivo y resultado de cada acción, nada si se
 * rechaza o falla); A2 (motivo al mantener y descartar, decisión en bloque, transición sin motivo marcada); A8 (antes,
 * después, motivo y concurrencia optimista); A9 (closedReason y aceptadas); A10 (oferta por id fuera de las 200 más
 * recientes, con su moderación); A3 (cuatro fuentes, cursor estable sin duplicados ni omisiones, filtros, nunca quién
 * reportó ni eventos de cuidadoras, día sin hora para la retención por reportes, sin repetir decisiones); motivos sin
 * datos de contacto; solo se añade (UPDATE, DELETE y TRUNCATE fallan también para el dueño); atomicidad ante un fallo;
 * concurrencia real (moderación, acciones y límites); reversión ordinaria que conserva evidencia y protección, y reaplicar.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyNetworkAudit212.ts
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";
import { reapplyMigrations, revertLaterThan216 } from "./lib/laterThan216Migrations.js";
import { pauseProfilePhoto229 } from "./lib/profilePhotoPause229.js";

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
const mails: Array<{ to: string; html: string }> = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) {
    const b = JSON.parse(String(init?.body ?? "{}"));
    mails.push({ to: Array.isArray(b.to) ? b.to[0] : b.to, html: String(b.html ?? "") });
    return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.startsWith("https://challenges.cloudflare.com/turnstile/")) {
    const params = new URLSearchParams(String(init?.body ?? ""));
    const ok = params.get("secret") === "test-turnstile-secret-only" && params.get("response") === "turnstile-ok";
    return new Response(JSON.stringify({ success: ok }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (!/^https?:\/\/127\.0\.0\.1:/.test(url)) throw new Error(`Salida de red bloqueada en la prueba: ${url}`);
  return realFetch(input as never, init);
}) as typeof fetch;
process.env.RESEND_API_KEY = "test-only-not-a-key";
process.env.EMAIL_SENDER_ADDRESS ??= "pruebas@example.invalid";
process.env.ACTIVATION_BASE_URL ??= "https://portal.example.invalid";
process.env.TURNSTILE_SECRET_KEY = "test-turnstile-secret-only";
process.env.CAREGIVER_SIGNUP_HMAC_SECRET = "test-only-hmac-secret-0123456789abcdef";


async function main() {
  const own = `etnara_p212_${randomBytes(4).toString("hex")}`;
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  await srv.query(`CREATE DATABASE ${own}`);
  const ownUrl = new URL(serverUrl!); ownUrl.pathname = `/${own}`; const adminUrl = ownUrl.toString();
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  // 216 (N5P) retira a propósito las listas de reportes con hora que esta fase prueba: aquí se verifica la fase sin la 216
  // (su propio verificador, verifyNetworkN5P216, prueba la 216 y su reversión). El código N5P funciona sin ella.
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '216_network_privacidad_horas.sql'`)).rowCount) {
    // N5E: la reversión de la 216 exige revertir antes la 218; la 218 no depende de la 216 y se reaplica en seguida para que
    // las acciones de Central funcionen también en PostgreSQL 16 y 17.
    // R5 (229, laboratorio): la reversión de la 216 exige revertir antes toda migración 217+ (procedimiento de #386); la 229 exige además la pausa de mantenimiento.
    await pauseProfilePhoto229(q); const later216 = await revertLaterThan216(q);
    if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '219_caregiver_profile_photo.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "219_caregiver_profile_photo.rollback.sql"), "utf8")); // 219 (foto de perfil) no depende de 212-216: se revierte antes que la 218
    if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '218_network_disparador_auditoria_pg16.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "218_network_disparador_auditoria_pg16.rollback.sql"), "utf8")); // N5E: la 218 primero (guarda de la 216)
    await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "216_network_privacidad_horas.rollback.sql"), "utf8"));
    const m218 = (await import("node:fs")).readFileSync(join(process.cwd(), "migrations", "218_network_disparador_auditoria_pg16.sql"), "utf8");
    await q(m218); await q(`INSERT INTO schema_migrations (filename) VALUES ('218_network_disparador_auditoria_pg16.sql') ON CONFLICT DO NOTHING`);
    { const m219 = (await import("node:fs")).readFileSync(join(process.cwd(), "migrations", "219_caregiver_profile_photo.sql"), "utf8"); await q(m219); await q(`INSERT INTO schema_migrations (filename) VALUES ('219_caregiver_profile_photo.sql') ON CONFLICT DO NOTHING`); } // 219 se reaplica tras la 218
    await reapplyMigrations(q, later216); // 217+ vuelven (Network se prueba con ellas presentes); la 229, después de la 219, de la que depende
  }
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  const rt = new pg.Client({ connectionString: u.toString() }); await rt.connect();
  const asUser = async (userId: string, s: string, p: unknown[] = [], orgId = "", superadmin = false) => {
    await rt.query("BEGIN");
    try {
      await rt.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true), set_config('app.is_superadmin', $3, true)`, [userId, orgId, superadmin ? "true" : "false"]);
      const r = await rt.query(s, p); await rt.query("COMMIT"); return r;
    } catch (e) { await rt.query("ROLLBACK"); throw e; }
  };
  const err = async (fn: () => Promise<unknown>) => { try { await fn(); return "OK"; } catch (e) { return (e as Error).message; } };

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { networkTickOnce } = await import("../src/modules/network/network.worker.js");
  const { pool } = await import("../src/config/db.js");
  // Fase de la auditoría del código (1: transición sin motivo admitida; 2: motivo obligatorio con la 213).
  const { NETWORK_AUDIT_PHASE: PHASE } = await import("../src/modules/network/network.service.js");
  const appInstance = createApp();
  const server = appInstance.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const errors500: string[] = [];
  async function call(method: string, path: string, token: string, body?: Json) {
    const res = await realFetch(base + path, { method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let json: Json = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
    if (res.status >= 500) errors500.push(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")} ${res.status}`);
    return { status: res.status, body: json };
  }
  const email = (k: string) => `p212-${k}-${tag}@example.invalid`;
  const org = async (name: string, type = "HOME_CARE_AGENCY") => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [name, type])).rows[0].id;
  const user = async (key: string) => { const e = email(key); return { email: e, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [e, hash])).rows[0].id }; };
  const member = async (x: { id: string }, o: string, roles: string[]) => { const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [x.id, o])).rows[0].id;
    if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, o, roles]); return m; };
  const login = async (e: string) => ((await call("POST", "/auth/login", "", { email: e, password })).body.token as string | undefined) ?? "";
  // Cuentas FICTICIAS: el teléfono que se comparte es el de contacto del perfil profesional (194); el de la cuenta es otro
  // (939…) y nunca debe salir. Correo verificado (restablecimiento usado) y 3 días de antigüedad salvo que se pida otra cosa.
  const caregiver = async (key: string, name: string, muni = "Ponce", profile = true, opts: { verified?: boolean; ageDays?: number; contactPhone?: boolean } = {}) => {
    const x = await user(key);
    const w = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [x.id, name])).rows[0].id;
    if (profile) await q(`INSERT INTO worker_professional_profiles (worker_id, origin, residence_municipality, headline_role, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at, contact_phone)
                          VALUES ($1,'SELF_SIGNUP',$2,'Cuidador/a','t',now(),'p',now(),$3)`, [w, muni, opts.contactPhone === false ? null : `787555${Math.floor(1000 + Math.random() * 8999)}`]);
    await q(`UPDATE users SET phone = $2, created_at = now() - make_interval(days => $3) WHERE id = $1`, [x.id, `939000${Math.floor(1000 + Math.random() * 8999)}`, opts.ageDays ?? 3]);
    if (opts.verified !== false) await q(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at) VALUES ($1, $2, now() + interval '1 hour', now())`, [x.id, randomBytes(32).toString("hex")]);
    return { ...x, worker: w };
  };
  const setSwitch = (code: string, on: boolean) => q(`UPDATE platform_feature_switches SET enabled = $1 WHERE code = $2`, [on, code]);
  const day = (n: number, hour = 8) => { const d = new Date(Date.now() + n * 86400000); d.setUTCHours(hour + 4, 0, 0, 0); return d.toISOString(); }; // hora de Puerto Rico
  const offerBody = (over: Json = {}) => ({ title: "Cuidado diurno en el hogar", description: "Acompañamiento y apoyo en actividades diarias.",
    role: "Cuidador/a", careSetting: "DOMICILIO", municipality: "Ponce", startsAt: day(3, 8), endsAt: day(3, 16), payType: "HOURLY", payAmountCents: 1500, seats: 1, ...over });

  // --- Escenario (todo FICTICIO) --------------------------------------------------------------------------------------
  const A = await org(`Agencia Auditoría ${tag}`), B = await org(`Agencia Otra ${tag}`);
  const adminA = await user("admina"); await member(adminA, A, ["ORGANIZATION_ADMIN"]);
  const adminB = await user("adminb"); await member(adminB, B, ["ORGANIZATION_ADMIN"]);
  const central = await user("central"); await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central.id]);
  const central2 = await user("central2"); await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central2.id]);
  const cgs = [] as Array<{ email: string; id: string; worker: string }>;
  for (const k of ["ana", "bea", "cora", "dora", "eva", "fe", "gil"]) cgs.push(await caregiver(k, `${k} Ficticia`));
  // Cuidadora que nunca solicita ni reporta: su nombre también se rechaza en un motivo (el rechazo no delata quién reportó).
  const zul = await caregiver("zul", "Zuleika Lejana");
  const [tA, tB, tC, tC2] = [await login(adminA.email), await login(adminB.email), await login(central.email), await login(central2.email)];
  const tCg = [] as string[]; for (const c of cgs) tCg.push(await login(c.email));
  check("D1. Inicios de sesión de prueba", [tA, tB, tC, tC2, ...tCg].every(Boolean));
  await call("PUT", `/platform/organizations/${A}/products`, tC, { care: true, network: true, reason: "Agencia de prueba con Care y Network" });
  await call("PUT", `/platform/organizations/${B}/products`, tC, { care: true, network: true, reason: "Otra agencia de prueba con Network" });
  await setSwitch("SHIFT_BOARD", true);
  const evidence = [{ type: "MERCHANT_REGISTRY", issuer: "Hacienda", refLast4: "1234", expiresOn: "2030-06-30" }, { type: "REPRESENTATIVE_ID", issuer: "DTOP", refLast4: "9876" }];
  await call("POST", `/platform/organizations/${A}/network-identity`, tC, { evidence });
  await call("POST", `/platform/organizations/${B}/network-identity`, tC, { evidence });
  await q(`INSERT INTO caregiver_legal_document_versions (document_kind, version, is_current, legal_approved, approved_by, approved_at, published_url) VALUES ('NETWORK_APPLICATIONS','2027-01', true, true, 'Prueba automatizada', now(), 'https://legal.example.invalid/network')`);
  const publish = async (o: string, t: string, over: Json = {}) => {
    const id = (await call("POST", `/organizations/${o}/network/offers`, t, offerBody(over))).body.id as string;
    const p = await call("POST", `/organizations/${o}/network/offers/${id}/publish`, t, {});
    if (p.status !== 200) throw new Error(`publish ${p.status} ${JSON.stringify(p.body)}`);
    return id;
  };
  const st = async (o: string) => (await q<{ status: string; paused_reason: string | null; closed_reason: string | null }>(`SELECT status, paused_reason, closed_reason FROM network_offers WHERE id = $1`, [o])).rows[0];
  const decisions = async () => (await q<Json>(`SELECT * FROM network_admin_decisions ORDER BY id`)).rows;
  const nDec = async () => Number((await q<{ n: string }>(`SELECT count(*) n FROM network_admin_decisions`)).rows[0].n);
  const R = "Revisión administrativa de prueba (N5A)";
  // Fase 2: los límites exigen la versión leída (expectedUpdatedAt). Se lee justo antes de cada cambio de prueba.
  const putSettings = async (t: string, body: Json) => {
    const cur = (await call("GET", "/platform/network/settings", tC)).body.settings;
    return call("PUT", "/platform/network/settings", t, { ...body, ...(body.expectedUpdatedAt === undefined && body.reason ? { expectedUpdatedAt: cur.updatedAt } : {}) });
  };

  // --- G · permisos, RLS, SECURITY DEFINER y search_path -----------------------------------------------------------------
  const direct = [
    await err(() => asUser(central.id, `SELECT count(*) FROM network_admin_decisions`, [], "", true)),
    await err(() => asUser(adminA.id, `SELECT count(*) FROM network_admin_decisions`, [], A)),
    await err(() => asUser(central.id, `INSERT INTO network_admin_decisions (actor_user_id, kind, action, reason, before_values, after_values) VALUES ($1,'SETTINGS_CHANGE','SET','x','{}','{}')`, [central.id], "", true)),
    await err(() => asUser(central.id, `SELECT nextval('network_admin_decisions_id_seq')`, [], "", true)),
    await err(() => asUser(central.id, `SELECT app_network_review_core($1,'DISMISSED','motivo de prueba larga')`, [randomUUID()], "", true)),
    await err(() => asUser(central.id, `SELECT app_network_settings_core(30,20,3,'motivo de prueba larga',NULL)`, [], "", true)),
    await err(() => asUser(central.id, `SELECT app_network_admin_reason('motivo de prueba larga', NULL, NULL)`, [], "", true)),
  ];
  check("G1. app_runtime no lee, escribe ni usa la secuencia del registro (ni como Central) ni llama a las funciones internas",
    direct.every((d) => d.includes("permission denied")), direct);
  const procs = (await q<{ proname: string; secdef: boolean; cfg: string[] | null; pub: boolean; rt: boolean }>(`
    SELECT p.proname, p.prosecdef secdef, p.proconfig cfg,
           has_function_privilege('public', p.oid, 'EXECUTE') AS pub, has_function_privilege('app_runtime', p.oid, 'EXECUTE') AS rt
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname IN ('app_network_admin_reason','app_network_review_core','app_network_settings_core','app_platform_network_offer_action_v2',
       'app_platform_network_review_report_v2','app_platform_network_review_report_legacy','app_platform_network_set_settings_v2','app_platform_network_set_settings_legacy',
       'app_platform_network_offers_v2','app_platform_network_offer','app_platform_network_reports_v2','app_platform_network_audit')`)).rows;
  // En fase 2 (213) las «_legacy» tampoco son ejecutables.
  const internalNames = ["app_network_admin_reason", "app_network_review_core", "app_network_settings_core",
    ...(PHASE === 2 ? ["app_platform_network_review_report_legacy", "app_platform_network_set_settings_legacy"] : [])];
  check("G2. Las 12 funciones nuevas: SECURITY DEFINER con search_path fijo; ninguna para PUBLIC; app_runtime solo las de las rutas",
    procs.length === 12 && procs.every((p) => p.secdef && (p.cfg ?? []).includes("search_path=pg_catalog, public") && !p.pub)
      && procs.every((p) => p.rt === !internalNames.includes(p.proname)), procs.map((p) => `${p.proname}:${p.secdef}:${p.pub}:${p.rt}`));
  const trig = (await q<{ tgname: string; tgrelid: string }>(`SELECT tgname, tgrelid::regclass::text tgrelid FROM pg_trigger WHERE NOT tgisinternal AND tgname IN
    ('network_admin_decisions_append_only','network_admin_decisions_no_truncate','network_events_no_truncate','network_offer_reports_review_immutable','network_events_append_only')`)).rows;
  const rls = (await q<{ rel: boolean; force: boolean }>(`SELECT relrowsecurity rel, relforcerowsecurity force FROM pg_class WHERE oid = 'public.network_admin_decisions'::regclass`)).rows[0];
  check("G3. Protección: RLS forzada en el registro y triggers contra UPDATE, DELETE y TRUNCATE (también en network_events) y contra reescribir una revisión",
    trig.length === 5 && rls.rel && rls.force, [trig.map((t) => t.tgname), rls]);
  const oldGrants = (await q<{ a: boolean; b: boolean; c: boolean }>(`SELECT has_function_privilege('app_runtime','public.app_platform_network_offer_action(uuid,text,text)','EXECUTE') a,
    has_function_privilege('app_runtime','public.app_platform_network_review_report(uuid,text)','EXECUTE') b, has_function_privilege('app_runtime','public.app_platform_network_set_settings(integer,integer,integer)','EXECUTE') c`)).rows[0];
  check(PHASE === 1 ? "G4. Fase 1: las funciones de 198 conservan su permiso (la vuelta atrás del código sigue funcionando); las rutas ya no las usan"
                   : "G4. Fase 2 (213): app_runtime ya no puede ejecutar las funciones de decisión de 198",
    PHASE === 1 ? oldGrants.a && oldGrants.b && oldGrants.c : !oldGrants.a && !oldGrants.b && !oldGrants.c, oldGrants);

  // --- Ofertas de prueba ---------------------------------------------------------------------------------------------------
  const o1 = await publish(A, tA), o2 = await publish(A, tA), o3 = await publish(A, tA, { title: "Acompañamiento de tarde", seats: 2 }), oB = await publish(B, tB);
  const apply = (o: string, t: string) => call("POST", `/me/network/offers/${o}/applications`, t, { consentVersion: "2027-01" });
  const ap = await apply(o3, tCg[0]); await apply(o3, tCg[1]);
  const sel = await call("POST", `/organizations/${A}/network/applications/${ap.body.id}/decision`, tA, { action: "SELECT" });
  const acc = await call("POST", `/me/network/applications/${ap.body.id}/respond`, tCg[0], { accept: true, joinOrganization: true });
  check("D2. Escenario: ofertas publicadas, solicitudes, una selección aceptada", ap.status === 201 && sel.status === 200 && acc.status === 200, [ap.status, sel.status, acc.status, acc.body]);

  // --- No Central ----------------------------------------------------------------------------------------------------------
  const nc = await Promise.all([
    call("GET", `/platform/network/audit`, tA), call("GET", `/platform/network/offers/${o1}`, tA),
    call("POST", `/platform/network/offers/${o1}/action`, tA, { action: "PAUSE", reason: R }), putSettings(tA, { maxActiveOffersPerOrg: 9, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R }),
    call("GET", `/platform/network/audit`, tCg[2]), call("GET", `/platform/network/audit`, "")]);
  const ncDb = await err(() => asUser(adminA.id, `SELECT * FROM app_platform_network_audit(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,10)`, [], A));
  check("G5. Solo Central: organización y cuidadora 403 PLATFORM_ADMIN_REQUIRED (también en la base); sin sesión 401",
    nc.slice(0, 5).every((r) => r.status === 403 && r.body.error === "PLATFORM_ADMIN_REQUIRED") && nc[5].status === 401 && ncDb.includes("PLATFORM_ADMIN_REQUIRED"),
    [...nc.map((r) => `${r.status}:${r.body.error ?? ""}`), ncDb]);

  // --- A1 · acciones sobre ofertas -----------------------------------------------------------------------------------------
  const settingsCaps = await call("GET", "/platform/network/settings", tC);
  check(`C0. Capacidades: auditV2 y offerById; motivo exigido solo en fase 2 (fase ${PHASE})`,
    settingsCaps.body.capabilities?.auditV2 === true && settingsCaps.body.capabilities?.offerById === true && settingsCaps.body.capabilities?.reasonRequired === (PHASE === 2), settingsCaps.body);
  const before = await nDec();
  const pause = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reason: `  ${R}  ` });
  const resume = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "RESUME", reason: R });
  const close = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "CLOSE", reason: R });
  const invalid = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reason: R });
  const phone = await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "PAUSE", reason: "La cuidadora llamó desde el 787-555-0199" });
  const mail = await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "PAUSE", reason: "Escribió desde ana.ficticia@example.com" });
  const short = await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "PAUSE", reason: "corto" });
  const mixed = await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "PAUSE", reason: "Revisado por llamada al 787-555-1234 del caso ACV" });
  const health = await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "PAUSE", reason: "La oferta describe a un paciente con Alzheimer avanzado" });
  const blank = await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "PAUSE", reason: "            " });
  const d1 = (await decisions()).slice(before);
  check("A1a. Pausar, reanudar y cerrar guardan motivo (recortado), actor y el resultado del servidor",
    pause.status === 200 && pause.body.status === "PAUSED" && resume.body.status === "PUBLISHED" && close.body.status === "CLOSED" && d1.length === 3
      && d1.every((d) => d.reason === R && d.actor_user_id === central.id && d.kind === "OFFER_ACTION" && d.offer_id === o1 && d.organization_id === A && !d.reason_missing)
      && d1.map((d) => `${d.action}>${d.result}`).join(",") === "PAUSE>PAUSED,RESUME>PUBLISHED,CLOSE>CLOSED", d1.map((d) => [d.action, d.result, d.reason]));
  check("A1b. Rechazada (NETWORK_ACTION_INVALID); motivo con teléfono, correo, datos de salud o categorías mezcladas (422 NETWORK_REASON_NOT_ALLOWED); corto o vacío (400 REASON_REQUIRED): ninguna decisión ni cambio",
    invalid.status === 400 && invalid.body.error === "NETWORK_ACTION_INVALID" && phone.status === 422 && phone.body.error === "NETWORK_REASON_NOT_ALLOWED" && phone.body.category === "PHONE"
      && mail.status === 422 && mail.body.category === "EMAIL" && short.status === 400 && short.body.error === "REASON_REQUIRED"
      && mixed.status === 422 && health.status === 422 && blank.status === 400 && blank.body.error === "REASON_REQUIRED"
      && (await nDec()) === before + 3 && (await st(o2)).status === "PUBLISHED",
    [invalid.body, phone.body, mail.body, short.body, mixed.body, health.body, blank.body]);
  // Vencida: liberar la vence; el resultado queda registrado.
  const oExp = await publish(A, tA);
  await call("POST", `/platform/network/offers/${oExp}/action`, tC, { action: "PAUSE", reason: R });
  await q(`UPDATE network_offers SET expires_at = now() - interval '2 hours', starts_at = now() - interval '1 hour', ends_at = now() + interval '3 hours' WHERE id = $1`, [oExp]);
  const relExp = await call("POST", `/platform/network/offers/${oExp}/action`, tC, { action: "RESUME", reason: R });
  const lastExp = (await decisions()).pop();
  check("A1c. Liberar una retenida ya vencida: el servidor la vence y la decisión guarda el resultado EXPIRED",
    relExp.status === 200 && relExp.body.status === "EXPIRED" && lastExp?.action === "RESUME" && lastExp?.result === "EXPIRED", [relExp.body, lastExp?.result]);

  // --- Atomicidad: si el registro falla, la acción se deshace -----------------------------------------------------------------
  await q(`CREATE OR REPLACE FUNCTION test_212_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TEST_212_FORCED_FAILURE'; END $$`);
  await q(`CREATE TRIGGER test_212_fail BEFORE INSERT ON network_admin_decisions FOR EACH ROW EXECUTE FUNCTION test_212_fail()`);
  const nBeforeFail = await nDec();
  const failed = await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "PAUSE", reason: R });
  await q(`DROP TRIGGER test_212_fail ON network_admin_decisions`); await q(`DROP FUNCTION test_212_fail()`);
  const expected500 = errors500.splice(errors500.findIndex((e) => e.includes("/action")), 1);
  check("A1d. Atomicidad: si el registro no se puede escribir, la acción se deshace (la oferta sigue publicada) y no queda nada a medias",
    failed.status === 500 && expected500.length === 1 && (await st(o2)).status === "PUBLISHED" && (await nDec()) === nBeforeFail, [failed.status, await st(o2)]);

  // --- A2 · moderación con motivo ----------------------------------------------------------------------------------------------
  await putSettings(tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R });
  const oR = await publish(A, tA, { title: "Oferta reportada" });
  await apply(oR, tCg[5]);
  for (const [i, why] of [[2, "ASKS_FOR_MONEY"], [3, "PAY_MISLEADING"], [4, "FAKE_ORGANIZATION"]] as const) await call("POST", `/me/network/offers/${oR}/flags`, tCg[i], { reason: why, note: `Nota ficticia número ${i} de quien reporta` });
  const stR = await st(oR);
  const pend = (await call("GET", `/platform/network/flags?status=PENDING&offerId=${oR}`, tC)).body.items as Json[];
  check("A2a. Tres reportes retienen la oferta; la lista de reportes filtra por oferta y nunca trae quién reportó",
    stR.status === "PAUSED" && stR.paused_reason === "REPORTS" && pend.length === 3 && !JSON.stringify(pend).match(/reporter|user_?id/i)
      && cgs.every((c) => !JSON.stringify(pend).includes(c.id)), [stR, pend.length]);
  const dismissNo = await call("POST", `/platform/network/flags/${pend[0].id}/review`, tC, { decision: "DISMISSED" });
  const dismissNoDecisions = (await q<Json>(`SELECT * FROM network_admin_decisions WHERE report_id = $1`, [pend[0].id])).rows.length;
  const dismissPhase2 = PHASE === 2 ? await call("POST", `/platform/network/flags/${pend[0].id}/review`, tC, { decision: "DISMISSED", reason: R }) : null;
  const dismissBad = await call("POST", `/platform/network/flags/${pend[1].id}/review`, tC, { decision: "DISMISSED", reason: "Lo reportó @ana_ficticia en Instagram" });
  const named = await call("POST", `/platform/network/flags/${pend[1].id}/review`, tC, { decision: "DISMISSED", reason: `Hablé con ${((n: string) => n[0].toUpperCase() + n.slice(1))(cgs[3].email.split("-")[1])} y no hubo problema` });
  const namedOther = await call("POST", `/platform/network/flags/${pend[1].id}/review`, tC, { decision: "DISMISSED", reason: "Hablé con Zuleika y no hubo problema" });
  void zul;
  const dismiss = await call("POST", `/platform/network/flags/${pend[1].id}/review`, tC, { decision: "DISMISSED", reason: R });
  const rows2 = (await q<Json>(`SELECT id, status, review_reason, review_batch_of FROM network_offer_reports WHERE offer_id = $1 ORDER BY created_at`, [oR])).rows;
  const dLegacy = (await q<Json>(`SELECT * FROM network_admin_decisions WHERE report_id = $1`, [pend[0].id])).rows;
  const dReason = (await q<Json>(`SELECT * FROM network_admin_decisions WHERE report_id = $1`, [pend[1].id])).rows;
  check(PHASE === 1 ? "A2b. Fase 1: descartar sin motivo (frontend anterior) queda registrado y marcado «sin motivo»; con motivo, el motivo va al reporte y al registro; un motivo con usuario de red social se rechaza"
                   : "A2b. Fase 2: descartar sin motivo 400 REASON_REQUIRED sin registro; con motivo, el motivo va al reporte y al registro; un motivo con usuario de red social se rechaza",
    (PHASE === 1 ? dismissNo.status === 200 && dLegacy.length === 1 && dLegacy[0].reason_missing === true && dLegacy[0].reason === null
                 : dismissNo.status === 400 && dismissNo.body.error === "REASON_REQUIRED" && dismissNoDecisions === 0 && dismissPhase2?.status === 200 && dLegacy.length === 1 && dLegacy[0].reason === R)
      && dismissBad.status === 422 && dismissBad.body.category === "HANDLE" && named.status === 422 && ["PERSON", "NAME"].includes(named.body.category) && namedOther.status === 422 && namedOther.body.category === named.body.category && dismiss.status === 200 && dReason.length === 1 && dReason[0].reason === R
      && rows2.find((r) => r.id === pend[1].id)?.review_reason === R, [dismissNo.status, dLegacy, dismissBad.body, dismiss.status]);
  // Mantener: cierra la oferta y todos sus pendientes, una decisión por reporte, en bloque.
  for (const i of [5, 6]) await call("POST", `/me/network/offers/${oR}/flags`, tCg[i], { reason: "OTHER" });
  const pend2 = (await call("GET", `/platform/network/flags?status=PENDING&offerId=${oR}`, tC)).body.items as Json[];
  const nBU = await nDec();
  const upheld = await call("POST", `/platform/network/flags/${pend2[0].id}/review`, tC, { decision: "UPHELD", reason: R });
  const batch = (await q<Json>(`SELECT * FROM network_admin_decisions WHERE id > (SELECT max(id) - 3 FROM network_admin_decisions) ORDER BY id`)).rows;
  const after = (await q<Json>(`SELECT id, status, review_reason, review_batch_of FROM network_offer_reports WHERE id = ANY($1)`, [pend2.map((p) => p.id)])).rows;
  check("A2c. Mantener: la oferta se cierra; una decisión por cada reporte pendiente, los demás «en bloque con» el mantenido, mismo motivo, misma transacción",
    pend2.length === 3 && upheld.status === 200 && upheld.body.offerStatus === "CLOSED" && (await nDec()) === nBU + 3
      && batch.every((d) => d.action === "UPHELD" && d.reason === R && d.result === "CLOSED" && d.occurred_at.getTime() === batch[0].occurred_at.getTime())
      && batch.filter((d) => d.batch_of_report_id === pend2[0].id).length === 2 && after.every((r) => r.status === "UPHELD" && r.review_reason === R)
      && after.filter((r) => r.review_batch_of === pend2[0].id).length === 2, [upheld.body, batch.map((d) => [d.batch_of_report_id, d.result])]);
  const again = await call("POST", `/platform/network/flags/${pend2[1].id}/review`, tC, { decision: "DISMISSED", reason: R });
  const flags = (await call("GET", `/platform/network/flags?status=UPHELD&offerId=${oR}`, tC)).body.items as Json[];
  check("A2d. Ya revisado: 409 sin registro; la lista muestra fecha, persona de Central, motivo y bloque (nunca quién reportó)",
    again.status === 409 && again.body.error === "NETWORK_REPORT_ALREADY_REVIEWED" && (await nDec()) === nBU + 3
      && flags.length === 3 && flags.every((f) => f.reviewedAt && f.reviewerEmail === central.email && f.reviewReason === R) && flags.filter((f) => f.reviewBatchOf === pend2[0].id).length === 2,
    [again.body, flags.map((f) => [f.reviewerEmail, f.reviewBatchOf])]);

  // --- A8 · límites -------------------------------------------------------------------------------------------------------------
  const s0 = (await call("GET", "/platform/network/settings", tC)).body.settings;
  const nS = await nDec();
  const sOk = await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 40, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R, expectedUpdatedAt: s0.updatedAt });
  const sStale = await call("PUT", "/platform/network/settings", tC2, { maxActiveOffersPerOrg: 41, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R, expectedUpdatedAt: s0.updatedAt });
  const sRange = await putSettings(tC, { maxActiveOffersPerOrg: 999, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R });
  const sLegacy = await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3 });
  const sPhase2 = PHASE === 2 ? await putSettings(tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R }) : null;
  const dS = (await decisions()).slice(nS);
  check("A8. Límites: antes, después, motivo y actor; otra persona con valores viejos 409 NETWORK_SETTINGS_CHANGED sin registro; fuera de rango 400; fase 1 sin motivo queda marcado",
    sOk.status === 200 && sStale.status === 409 && sStale.body.error === "NETWORK_SETTINGS_CHANGED" && sRange.status === 400 && dS.length === 2
      && (PHASE === 1 ? sLegacy.status === 200 && dS[1].reason_missing === true : sLegacy.status === 400 && sLegacy.body.error === "REASON_REQUIRED" && sPhase2?.status === 200 && dS[1].reason === R)
      && dS[0].before_values.maxActiveOffersPerOrg === 30 && dS[0].after_values.maxActiveOffersPerOrg === 40 && dS[0].reason === R
      && dS[1].before_values.maxActiveOffersPerOrg === 40 && dS[1].after_values.maxActiveOffersPerOrg === 30,
    [sOk.status, sStale.body, sRange.status, dS.map((d) => [d.before_values, d.after_values, d.reason_missing])]);

  // --- A9 · closedReason y aceptadas ----------------------------------------------------------------------------------------------
  const oOrgClosed = await publish(A, tA);
  await call("POST", `/organizations/${A}/network/offers/${oOrgClosed}/close`, tA, {});
  const listA = (await call("GET", `/platform/network/offers?organizationId=${A}`, tC)).body.items as Json[];
  const byId = (id: string) => listA.find((x) => x.id === id);
  check("A9. La lista trae closedReason (ORGANIZATION o CENTRAL; nada si no está cerrada) y las solicitudes aceptadas",
    byId(oOrgClosed)?.closedReason === "ORGANIZATION" && byId(o1)?.closedReason === "CENTRAL" && byId(o2)?.closedReason === null
      && byId(o3)?.acceptedApplications === 1 && byId(o3)?.applications === 2, [byId(oOrgClosed)?.closedReason, byId(o1)?.closedReason, byId(o3)]);

  // --- A10 · oferta antigua fuera de las 200 más recientes ---------------------------------------------------------------------------
  const oOld = await publish(A, tA, { title: "Oferta antigua para moderar" });
  await q(`UPDATE network_offers SET published_at = now() - interval '25 days' WHERE id = $1`, [oOld]);
  await q(`INSERT INTO network_offers (organization_id, status, title, description, role, care_setting, municipality, starts_at, ends_at, pay_type, pay_amount_cents, seats,
             required_credential_codes, published_at, expires_at, created_by_user_id, estimated_total_cents)
           SELECT organization_id, 'PUBLISHED', 'Oferta en serie ' || g, description, role, care_setting, municipality, starts_at, ends_at, pay_type, pay_amount_cents, seats,
                  required_credential_codes, now() - make_interval(mins => g), expires_at, created_by_user_id, estimated_total_cents
             FROM network_offers, generate_series(1, 205) g WHERE id = $1`, [o2]).catch(async (e) => { throw new Error(`serie: ${(e as Error).message}`); });
  const list200 = (await call("GET", `/platform/network/offers?organizationId=${A}`, tC)).body.items as Json[];
  const one = await call("GET", `/platform/network/offers/${oOld}`, tC);
  await call("POST", `/me/network/offers/${oOld}/flags`, tCg[6], { reason: "INAPPROPRIATE" });
  const oldFlags = (await call("GET", `/platform/network/flags?status=PENDING&offerId=${oOld}`, tC)).body.items as Json[];
  const oldPause = await call("POST", `/platform/network/offers/${oOld}/action`, tC, { action: "PAUSE", reason: R });
  const draftId = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody())).body.id as string;
  const draft = await call("GET", `/platform/network/offers/${draftId}`, tC);
  const missing = await call("GET", `/platform/network/offers/${randomUUID()}`, tC);
  const badId = await call("GET", `/platform/network/offers/no-es-un-id`, tC);
  check("A10. Una oferta antigua fuera de las 200 más recientes se abre por id, se ven sus reportes y se modera con auditoría; borrador o inexistente 404; id inválido 400",
    list200.length === 200 && !list200.some((x) => x.id === oOld) && one.status === 200 && one.body.offer?.id === oOld && one.body.offer?.closedReason === null
      && oldFlags.length === 1 && oldPause.status === 200 && (await decisions()).pop()?.offer_id === oOld
      && draft.status === 404 && draft.body.error === "NETWORK_OFFER_NOT_FOUND" && missing.status === 404 && badId.status === 400,
    [list200.length, one.status, oldFlags.length, oldPause.status, draft.status, missing.status, badId.status]);

  // --- Concurrencia real (varias conexiones del pool) ------------------------------------------------------------------------------
  let concOk = true; const concDetail: unknown[] = [];
  for (let round = 0; round < 3; round++) {
    const oc = await publish(B, tB, { title: `Concurrencia ${round}` });
    for (const i of [0, 1, 2]) await call("POST", `/me/network/offers/${oc}/flags`, tCg[i], { reason: "OTHER" });
    const pc = (await call("GET", `/platform/network/flags?status=PENDING&offerId=${oc}`, tC)).body.items as Json[];
    const nb = await nDec();
    const res = await Promise.all([
      call("POST", `/platform/network/flags/${pc[0].id}/review`, tC, { decision: "UPHELD", reason: R }),
      call("POST", `/platform/network/flags/${pc[1].id}/review`, tC2, { decision: "UPHELD", reason: R }),
      call("POST", `/platform/network/flags/${pc[2].id}/review`, tC, { decision: "DISMISSED", reason: R })]);
    const okN = res.filter((r) => r.status === 200).length;
    const dn = (await nDec()) - nb;
    const repRows = (await q<Json>(`SELECT status FROM network_offer_reports WHERE offer_id = $1`, [oc])).rows;
    const decRows = (await q<Json>(`SELECT count(DISTINCT report_id) n, count(*) t FROM network_admin_decisions WHERE offer_id = $1`, [oc])).rows[0];
    const good = res.every((r) => r.status === 200 || (r.status === 409 && r.body.error === "NETWORK_REPORT_ALREADY_REVIEWED"))
      && okN >= 1 && repRows.every((r) => r.status !== "PENDING") && dn === 3 && Number(decRows.n) === 3 && Number(decRows.t) === 3;
    concOk &&= good; concDetail.push([res.map((r) => r.status), dn, decRows]);
  }
  check("K1. Moderación concurrente (3 rondas): cada reporte termina revisado una sola vez y con exactamente una decisión; los perdedores 409 sin registro", concOk, concDetail);
  const oK = await publish(B, tB, { title: "Cierre concurrente" });
  const nK = await nDec();
  const closes = await Promise.all([call("POST", `/platform/network/offers/${oK}/action`, tC, { action: "CLOSE", reason: R }), call("POST", `/platform/network/offers/${oK}/action`, tC2, { action: "CLOSE", reason: R })]);
  check("K2. Dos cierres a la vez: uno 200 y otro NETWORK_ACTION_INVALID; una sola decisión",
    closes.filter((r) => r.status === 200).length === 1 && closes.some((r) => r.body.error === "NETWORK_ACTION_INVALID") && (await nDec()) === nK + 1, closes.map((r) => r.status));
  const sNow = (await call("GET", "/platform/network/settings", tC)).body.settings;
  const nL = await nDec();
  const puts = await Promise.all([1, 2, 3].map((k) => call("PUT", "/platform/network/settings", k === 2 ? tC2 : tC,
    { maxActiveOffersPerOrg: 30 + k, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R, expectedUpdatedAt: sNow.updatedAt })));
  check("K3. Tres cambios de límites a la vez con la misma versión: uno gana, los demás 409 NETWORK_SETTINGS_CHANGED; una sola decisión",
    puts.filter((r) => r.status === 200).length === 1 && puts.filter((r) => r.status === 409).length === 2 && (await nDec()) === nL + 1, puts.map((r) => r.status));

  // --- A3 · auditoría ---------------------------------------------------------------------------------------------------------------
  // Evento de una decisión anterior a la 212 (sin registro propio): debe verse una sola vez.
  // (En fase 2 el trigger diferido de la 213 lo impediría, como debe: se desactiva solo para sembrar ese dato histórico.)
  if (PHASE === 2) await q(`ALTER TABLE network_events DISABLE TRIGGER network_events_decision_audit_required`);
  await q(`INSERT INTO network_events (organization_id, offer_id, actor_user_id, event, occurred_at) VALUES ($1,$2,$3,'CENTRAL_CLOSE', now() - interval '40 days')`, [A, o2, central.id]);
  if (PHASE === 2) await q(`ALTER TABLE network_events ENABLE TRIGGER network_events_decision_audit_required`);
  const pageAll = async (qs: string, limit: number) => {
    const out: Json[] = []; let cursor: string | null = null; let pages = 0;
    do {
      const r = await call("GET", `/platform/network/audit?limit=${limit}${qs}${cursor ? `&cursor=${cursor}` : ""}`, tC);
      if (r.status !== 200) throw new Error(`audit ${r.status} ${JSON.stringify(r.body)}`);
      out.push(...(r.body.items as Json[])); cursor = r.body.nextCursor; pages++;
    } while (cursor && pages < 500);
    return out;
  };
  const big = await pageAll("", 100);
  const small = await pageAll("", 7);
  const one1 = await pageAll(`&organizationId=${A}&sources=DECISION`, 1);
  const oneAll = await pageAll("", 1); // límite 1 sin filtro: cada frontera de página pasa también por filas «solo el día»
  const k = (x: Json) => `${x.src}|${x.key}`;
  const allText = JSON.stringify(big);
  check("A3a. Cursor estable: páginas de 7 y de 1 dan exactamente las mismas filas, en el mismo orden, sin duplicados (también con decisiones del mismo instante)",
    big.length > 30 && small.map(k).join() === big.map(k).join() && oneAll.map(k).join() === big.map(k).join() && new Set(big.map(k)).size === big.length
      && one1.map(k).join() === big.filter((x) => x.source === "DECISION" && x.organizationId === A).map(k).join(), [big.length, small.length, one1.length]);
  const sources = new Set(big.map((x) => x.source));
  const caregiverEvents = big.filter((x) => x.source === "EVENT" && /^(APPLICATION_(SUBMITTED|ACCEPTED|DECLINED|WITHDRAWN|CONSENT)|OFFER_REPORTED)/.test(x.kind));
  check("A3b. Cuatro fuentes; nunca eventos que origina la cuidadora; ninguna cuidadora como actor; nada de quien reportó (ni id, ni correo, ni nota)",
    ["DECISION", "EVENT", "IDENTITY", "PRODUCT"].every((s) => sources.has(s)) && caregiverEvents.length === 0
      && cgs.every((c) => !allText.includes(c.id) && !allText.includes(c.email) && !allText.includes(c.worker)) && !/Nota ficticia/.test(allText) && !/reporter/i.test(allText),
    [[...sources], caregiverEvents.map((x) => x.kind)]);
  const evRows = (await q<{ event: string; n: string }>(`SELECT event, count(*) n FROM network_events GROUP BY event`)).rows;
  check("A3c. Los registros internos de cuidadoras siguen existiendo (no se borra nada): solo no se muestran",
    evRows.some((e) => e.event === "APPLICATION_SUBMITTED") && evRows.some((e) => e.event === "OFFER_REPORTED"), evRows.map((e) => e.event));
  const pausedRep = big.filter((x) => x.kind === "OFFER_PAUSED_REPORTS");
  check("A3d. La retención por reportes sale solo con el día (medianoche de Puerto Rico), sin actor y con una clave que no es el id secuencial",
    pausedRep.length >= 1 && pausedRep.every((x) => x.dayOnly === true && x.actorEmail === null && /T04:00:00\.000000Z$/.test(x.occurredAt) && /^d[0-9a-f]{32}(:\d{4})?$/.test(x.key)),
    pausedRep.map((x) => [x.occurredAt, x.actorEmail, x.key]));
  const onlyEvents = await pageAll("&sources=EVENT", 100);
  check("A3d2. Solo eventos: las decisiones de Central siguen visibles como evento (no se ocultan por la deduplicación si no se piden las decisiones)",
    onlyEvents.some((x) => x.kind === "CENTRAL_PAUSE") && onlyEvents.some((x) => x.kind === "REPORT_UPHELD"), onlyEvents.filter((x) => /^CENTRAL|^REPORT/.test(x.kind)).length);
  const centralEvents = big.filter((x) => x.source === "EVENT" && /^(CENTRAL_|REPORT_(UPHELD|DISMISSED)|SETTINGS_UPDATED)/.test(x.kind));
  check("A3e. Sin repetir: las decisiones con registro propio no salen también como evento; la anterior a la 212 sí (una vez)",
    centralEvents.length === 1 && centralEvents[0].kind === "CENTRAL_CLOSE" && centralEvents[0].offerId === o2 && centralEvents[0].actorEmail === central.email, centralEvents.map((x) => [x.kind, x.occurredAt]));
  const decRow = big.find((x) => x.source === "DECISION" && x.action === "RESUME" && x.result === "EXPIRED");
  const prodRow = big.find((x) => x.source === "PRODUCT");
  const idRow = big.find((x) => x.source === "IDENTITY");
  const orgEv = big.find((x) => x.source === "EVENT" && x.kind === "OFFER_PUBLISHED" && x.organizationId === A);
  check("A3f. Cada fuente trae lo suyo: decisión con motivo y resultado; producto e identidad con actor; evento de la organización con su administración",
    decRow?.reason === R && decRow?.actorEmail === central.email && prodRow?.actorEmail === central.email && !!prodRow?.reason && idRow?.kind === "IDENTITY_VERIFIED"
      && orgEv?.actorEmail === adminA.email, [decRow, prodRow?.kind, idRow?.kind, orgEv?.actorEmail]);
  const fOffer = await pageAll(`&offerId=${oR}`, 50);
  const fromIso = new Date(Date.now() - 86400000).toISOString();
  const fFrom = await pageAll(`&from=${encodeURIComponent(fromIso)}&sources=EVENT,PRODUCT`, 50);
  const badCur = await call("GET", `/platform/network/audit?cursor=${Buffer.from('{"ts":"x","src":1,"key":"1"}').toString("base64url")}`, tC);
  const badLim = await call("GET", `/platform/network/audit?limit=101`, tC);
  const badSrc = await call("GET", `/platform/network/audit?sources=EVENT,REPORTER`, tC);
  check("A3g. Filtros por oferta, fuente y fecha; cursor, límite o fuente inválidos 400",
    fOffer.length > 0 && fOffer.every((x) => x.offerId === oR) && fFrom.every((x) => ["EVENT", "PRODUCT"].includes(x.source) && !x.occurredAt.startsWith("2026-11"))
      && fFrom.every((x) => x.occurredAt >= fromIso.replace(/\.\d{3}Z$/, "")) && !fFrom.some((x) => x.kind === "CENTRAL_CLOSE" && x.offerId === o2 && x.occurredAt < fromIso) && badCur.status === 400 && badLim.status === 400 && badSrc.status === 400,
    [fOffer.length, fFrom.length, badCur.status, badLim.status, badSrc.status]);
  // Una decisión nueva entre páginas no se repite ni desplaza las siguientes.
  const p1 = await call("GET", `/platform/network/audit?limit=5`, tC);
  await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "PAUSE", reason: R });
  const rest = [] as Json[]; let cur: string | null = p1.body.nextCursor;
  while (cur) { const r = await call("GET", `/platform/network/audit?limit=50&cursor=${cur}`, tC); rest.push(...r.body.items); cur = r.body.nextCursor; }
  const combined = [...p1.body.items, ...rest];
  check("A3h. Una decisión nueva mientras se pagina no duplica ni omite filas ya listadas (aparece al recargar)",
    combined.map(k).join() === big.map(k).join(), [combined.length, big.length]);

  // --- Solo se añade (también para el dueño de las tablas) --------------------------------------------------------------------
  const owner = [
    await err(() => q(`UPDATE network_admin_decisions SET reason = 'Motivo cambiado después' WHERE id = (SELECT min(id) FROM network_admin_decisions)`)),
    await err(() => q(`DELETE FROM network_admin_decisions WHERE id = (SELECT min(id) FROM network_admin_decisions)`)),
    await err(() => q(`TRUNCATE network_admin_decisions`)),
    await err(() => q(`TRUNCATE network_events`)),
    await err(() => q(`UPDATE network_offer_reports SET review_reason = 'Motivo reescrito después' WHERE review_reason IS NOT NULL AND id = (SELECT id FROM network_offer_reports WHERE review_reason IS NOT NULL LIMIT 1)`)),
    await err(() => q(`UPDATE network_offer_reports SET status = 'PENDING', reviewed_at = NULL WHERE status = 'UPHELD' AND id = (SELECT id FROM network_offer_reports WHERE status = 'UPHELD' LIMIT 1)`)),
  ];
  const noReasonReviewed = (await q<{ id: string }>(`SELECT id FROM network_offer_reports WHERE status <> 'PENDING' AND review_reason IS NULL LIMIT 1`)).rows[0];
  if (noReasonReviewed) owner.push(await err(() => q(`UPDATE network_offer_reports SET review_reason = 'Motivo añadido después de revisar' WHERE id = $1`, [noReasonReviewed.id])));
  owner.push(await err(() => q(`DELETE FROM network_offer_reports WHERE id = (SELECT id FROM network_offer_reports WHERE status <> 'PENDING' LIMIT 1)`)));
  owner.push(await err(() => q(`TRUNCATE network_offer_reports`)));
  owner.push(await err(() => q(`DELETE FROM network_offers WHERE id = $1`, [oR])));
  check("E1. Evidencia inalterable: UPDATE, DELETE y TRUNCATE del registro y TRUNCATE de network_events fallan también para el dueño; una revisión no se reescribe, no se reabre, no recibe un motivo después y no se borra (ni en cascada con su oferta); los reportes no se vacían",
    owner.every((o) => o.includes("NETWORK_AUDIT_APPEND_ONLY")) && owner.length >= 10 - (noReasonReviewed ? 0 : 1), owner);

  // --- Reversión ordinaria y reaplicación ---------------------------------------------------------------------------------------------
  const snapshot = async () => (await q<{ h: string; n: string }>(`SELECT md5(string_agg(row_to_json(d)::text, '|' ORDER BY id)) h, count(*) n FROM network_admin_decisions d`)).rows[0];
  const reportsSnap = async () => (await q<{ h: string }>(`SELECT md5(string_agg(id::text || coalesce(review_reason,'') || coalesce(review_batch_of::text,''), '|' ORDER BY id)) h FROM network_offer_reports`)).rows[0].h;
  const snap1 = await snapshot(), rep1 = await reportsSnap();
  const { readFileSync } = await import("node:fs");
  // Orden de reversión 215 → 214 → 213 → 212: con N5B aplicada, primero su reversión (se reaplica abajo con las demás).
  // N5E+main + R5 (229, laboratorio): la reversión de la 216 exige revertir antes toda migración 217+ (procedimiento de #386); la 229 exige además la pausa.
  // Las 217+ vuelven en seguida tras la 216 (la API sigue funcionando); la 229 no, porque depende de la 219: vuelve abajo con applyPendingMigrations.
  const later216e = (await q(`SELECT 1 FROM schema_migrations WHERE filename = '216_network_privacidad_horas.sql'`)).rowCount ? (await pauseProfilePhoto229(q), await revertLaterThan216(q)).filter((f) => !f.startsWith("229_")) : [];
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '219_caregiver_profile_photo.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "219_caregiver_profile_photo.rollback.sql"), "utf8")); // 219 (foto de perfil) no depende de 212-216: se revierte antes que la 218
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '218_network_disparador_auditoria_pg16.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "218_network_disparador_auditoria_pg16.rollback.sql"), "utf8")); // N5E: la 218 primero (guarda de la 216)
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '216_network_privacidad_horas.sql'`)).rowCount) await q(readFileSync(join(process.cwd(), "ops", "216_network_privacidad_horas.rollback.sql"), "utf8"));
  await reapplyMigrations(q, later216e); // 217, 220 y 228 vuelven en seguida: la API sigue funcionando durante la prueba de reversión
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '215_network_liberacion_pausa.sql'`)).rowCount) await q(readFileSync(join(process.cwd(), "ops", "215_network_liberacion_pausa.rollback.sql"), "utf8"));
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '214_network_avisos_paginacion.sql'`)).rowCount) await q(readFileSync(join(process.cwd(), "ops", "214_network_avisos_paginacion.rollback.sql"), "utf8"));
  if (PHASE === 2) await q(readFileSync(join(process.cwd(), "ops", "213_network_admin_audit_required.rollback.sql"), "utf8"));
  await q(readFileSync(join(process.cwd(), "ops", "212_network_admin_audit.rollback.sql"), "utf8"));
  const afterRb = await snapshot(), repRb = await reportsSnap();
  const goneFns = (await q<{ n: string }>(`SELECT count(*) n FROM pg_proc WHERE proname IN ('app_platform_network_audit','app_platform_network_offer_action_v2','app_platform_network_review_report_v2','app_platform_network_set_settings_v2')`)).rows[0].n;
  const rbProtect = [
    await err(() => q(`UPDATE network_admin_decisions SET reason = 'Motivo cambiado después' WHERE id = (SELECT min(id) FROM network_admin_decisions)`)),
    await err(() => q(`DELETE FROM network_admin_decisions`)), await err(() => q(`TRUNCATE network_admin_decisions`)), await err(() => q(`TRUNCATE network_events`))];
  const oldPath = await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: "PAUSE", reason: R });
  const oldDirect = await err(() => asUser(central.id, `SELECT app_platform_network_offer_action($1,'PAUSE',$2)`, [o3, R], "", true));
  const inHistory = (await q<{ n: string }>(`SELECT count(*) n FROM schema_migrations WHERE filename IN ('212_network_admin_audit.sql', '213_network_admin_audit_required.sql')`)).rows[0].n;
  errors500.splice(0, errors500.length, ...errors500.filter((e) => !e.includes("/action")));
  check("R1. Reversión ordinaria: retira solo las funciones nuevas; la evidencia queda intacta (misma huella) y sigue protegida contra UPDATE, DELETE y TRUNCATE; el camino de 198 funciona",
    afterRb.h === snap1.h && afterRb.n === snap1.n && repRb === rep1 && goneFns === "0" && rbProtect.every((o) => o.includes("NETWORK_AUDIT_APPEND_ONLY"))
      && oldPath.status === 500 && oldDirect === "OK" && inHistory === "0", [snap1.n, afterRb.n, goneFns, rbProtect, oldPath.status, oldDirect]);
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const snap2 = await snapshot(), rep2 = await reportsSnap();
  const reAct = await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: "RESUME", reason: R });
  const reAudit = await pageAll("", 100);
  check("R2. Reaplicar la 212: la evidencia acumulada se conserva idéntica, las funciones vuelven y la auditoría la incluye con lo nuevo (la pausa hecha por el camino de 198 durante la reversión aparece como evento, sin motivo)",
    snap2.h === snap1.h && rep2 === rep1 && reAct.status === 200 && reAudit.length === big.length + 3 && reAudit.filter((x) => x.source === "EVENT" && x.kind === "CENTRAL_PAUSE" && x.offerId === o3).length === 1 && (await nDec()) === Number(snap1.n) + 1,
    [snap1.n, snap2.n, reAct.status, reAudit.length, big.length]);

  check("Z2. Ningún 500 fuera de los forzados a propósito (atomicidad y código nuevo con funciones retiradas)", errors500.length === 0, errors500.slice(0, 10));
  check("Z3. Ninguna contraseña ni token en los registros", !logged.some((l) => l.includes(password) || (tA && l.includes(tA))));

  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  const failedR = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  process.stdout.write(`${results.length - failedR.length}/${results.length} PASS\n`);
  process.exit(failedR.length ? 1 : 0);
}
main().catch((e) => { process.stdout.write(`ERROR ${(e as Error).stack}\n`); process.exit(1); });
