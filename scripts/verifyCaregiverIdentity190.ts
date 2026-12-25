/**
 * 190 · ETNARA Perfil Profesional, PR 1: identidad y autorregistro gratuito del cuidador. 5-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable, ningún correo real (Resend interceptado) y Turnstile simulado.
 * App real por HTTP como app_runtime, más consultas directas como app_runtime para la RLS.
 * Cubre: interruptor y versiones legales, respuesta uniforme, Turnstile y campo trampa, límites, alta sin
 * organización (cero membresías, roles y organizaciones), un solo uso del token y carreras, una sola cuenta por
 * correo, acceso con el interruptor apagado, perfil/experiencia/preferencias solo del dueño, límites bajo
 * concurrencia, consentimiento comercial, aislamiento frente a organizaciones y tablas sensibles, unión al mismo
 * perfil al aceptar una invitación (159) y que nunca hay un 500.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyCaregiverIdentity190.ts
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const mails: Array<{ to: string; subject: string; html: string }> = [];
let turnstileCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.resend.com/")) {
    const b = JSON.parse(String(init?.body ?? "{}"));
    mails.push({ to: Array.isArray(b.to) ? b.to[0] : b.to, subject: String(b.subject ?? ""), html: String(b.html ?? "") });
    return new Response(JSON.stringify({ id: randomUUID() }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.startsWith("https://challenges.cloudflare.com/turnstile/")) {
    turnstileCalls++;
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
  const own = `etnara_c190_${randomBytes(4).toString("hex")}`;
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
  const rtClient = async () => { const c = new pg.Client({ connectionString: u.toString() }); await c.connect(); return c; };
  const rt = await rtClient();
  const rtErr = async (s: string, p: unknown[] = []) => { try { await rt.query(s, p); return "OK"; } catch (e) { return (e as Error).message; } };
  /** Consulta como app_runtime con solo la persona (sin organización), o con una organización forzada. */
  const asUser = async <T extends pg.QueryResultRow = pg.QueryResultRow>(userId: string, s: string, p: unknown[] = [], orgId = "") => {
    await rt.query("BEGIN");
    try {
      await rt.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', $2, true), set_config('app.is_superadmin', 'false', true)`, [userId, orgId]);
      const r = await rt.query<T>(s, p); await rt.query("COMMIT"); return r;
    } catch (e) { await rt.query("ROLLBACK"); throw e; }
  };
  const asUserErr = async (userId: string, s: string, p: unknown[] = []) => { try { await asUser(userId, s, p); return "OK"; } catch (e) { return (e as Error).message; } };

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const { env } = await import("../src/config/env.js");
  const { resetLimitsForTests } = await import("../src/modules/auth/auth.rateLimit.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const errors500: string[] = [];
  async function call(method: string, path: string, token: string, body?: Json) {
    const started = Date.now();
    const res = await realFetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let json: Json = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
    if (res.status >= 500) errors500.push(`${method} ${path} ${res.status}`);
    return { status: res.status, body: json, ms: Date.now() - started, cache: res.headers.get("cache-control") };
  }
  const waitMails = async (n: number) => { for (let i = 0; i < 60 && mails.length < n; i++) await sleep(50); await sleep(150); };
  const tokenFrom = (html: string) => /token=([0-9a-f]{64})/.exec(html)?.[1] ?? "";
  const email = (k: string) => `c190-${k}-${tag}@example.invalid`;
  const org = async (name: string, type = "HOME_CARE_AGENCY") => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [name, type])).rows[0].id;
  const user = async (key: string) => { const e = email(key); return { email: e, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [e, hash])).rows[0].id }; };
  const member = async (x: { id: string }, o: string, roles: string[]) => { const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [x.id, o])).rows[0].id;
    if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, o, roles]); return m; };
  const login = async (e: string, pw = password, o?: string) => { const t = (await call("POST", "/auth/login", "", { email: e, password: pw })).body.token as string; if (o) await call("POST", "/me/active-organization", t, { organizationId: o }); return t; };
  const counts = async () => (await q<{ orgs: string; om: string; ur: string; owm: string; users: string; workers: string }>(
    `SELECT (SELECT count(*) FROM organizations) orgs, (SELECT count(*) FROM organization_memberships) om, (SELECT count(*) FROM user_roles) ur,
            (SELECT count(*) FROM organization_worker_memberships) owm, (SELECT count(*) FROM users) users, (SELECT count(*) FROM workers) workers`)).rows[0];
  const requests = async () => Number((await q<{ c: string }>(`SELECT count(*) c FROM caregiver_signup_requests`)).rows[0].c);
  const setSwitch = (on: boolean) => q(`UPDATE platform_feature_switches SET enabled = $1 WHERE code = 'CAREGIVER_PROFILE_SIGNUP'`, [on]);
  const approveLegal = () => q(`UPDATE caregiver_legal_document_versions SET published_url = 'https://legal.example.invalid/' || lower(document_kind) || '/' || version, legal_approved = true, approved_by = 'Prueba ficticia', approved_at = now() WHERE is_current`);
  const V = "2026-12-borrador";

  // Contexto ficticio: agencia y hogar con administración y una cuidadora de agencia SIN perfil profesional.
  const agency = await org(`Agencia Ficticia ${tag}`), home = await org(`Hogar Ficticio ${tag}`, "RESIDENTIAL_CARE_HOME");
  const agencyAdmin = await user("agency-admin"); await member(agencyAdmin, agency, ["ORGANIZATION_ADMIN"]);
  const homeAdmin = await user("home-admin"); await member(homeAdmin, home, ["ORGANIZATION_ADMIN"]);
  const agencyCg = await user("agency-caregiver"); await member(agencyCg, agency, ["WORKER"]);
  const agencyCgWorker = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Cuidadora Agencia Ficticia') RETURNING id`, [agencyCg.id])).rows[0].id;
  await q(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','caregiver')`, [agencyCgWorker, agency]);
  const recipient = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Persona','Ficticia','active') RETURNING id`, [agency])).rows[0].id;
  await q(`INSERT INTO shifts (organization_id,care_recipient_id,scheduled_start,scheduled_end,status) VALUES ($1,$2,now()+interval '1 day',now()+interval '1 day 4 hours','confirmed')`, [agency, recipient]);

  // ---------------------------------------------------------------------------------- 1. Interruptor y permisos
  const sw = (await q<{ code: string; enabled: boolean }>(`SELECT code, enabled FROM platform_feature_switches ORDER BY code`)).rows;
  // 191 añadió CAREGIVER_WALLET: se comprueban los dos de la 190 y que ninguno esté encendido.
  check("I1. Los dos interruptores existen y empiezan APAGADOS",
    ["CAREGIVER_PROFILE_SIGNUP", "SHIFT_BOARD"].every((c) => sw.some((s) => s.code === c)) && sw.every((s) => !s.enabled), sw);
  const off1 = await call("GET", "/caregiver-signup/legal-versions", "");
  const off2 = await call("POST", "/caregiver-signup/request", "", { email: email("off"), turnstileToken: "turnstile-ok" });
  const off3 = await call("POST", "/caregiver-signup/complete", "", { token: "a".repeat(64), password, displayName: "Ana Ficticia", residenceMunicipality: "Ponce", termsVersion: V, privacyVersion: V });
  await sleep(200);
  check("I2. Interruptor apagado: las rutas de registro responden 404 NOT_AVAILABLE y no registran nada",
    [off1, off2, off3].every((r) => r.status === 404 && r.body.error === "NOT_AVAILABLE") && (await requests()) === 0 && mails.length === 0, [off1.status, off2.status, off3.status]);
  const priv = [
    await rtErr(`SELECT * FROM caregiver_signup_requests`), await rtErr(`SELECT * FROM platform_feature_switches`),
    await rtErr(`UPDATE platform_feature_switches SET enabled = true`), await rtErr(`SELECT * FROM caregiver_legal_document_versions`),
    await rtErr(`UPDATE caregiver_legal_document_versions SET legal_approved = true`),
    await rtErr(`INSERT INTO caregiver_signup_requests (email, kind) VALUES ('x@example.invalid','EXISTING_ACCOUNT')`),
  ];
  check("I3. app_runtime no puede leer ni escribir solicitudes, interruptores ni versiones legales (ni encender el registro)", priv.every((m) => /permission denied/.test(m)), priv);
  const fnSec = (await q<{ name: string; definer: boolean; cfg: string | null; pub: boolean }>(`
    SELECT p.proname name, p.prosecdef definer, array_to_string(p.proconfig, ',') cfg, has_function_privilege('public', p.oid, 'EXECUTE') pub
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('app_caregiver_signup_request','app_caregiver_signup_complete','app_platform_feature_enabled',
      'app_caregiver_approved_legal_version','app_profile_owner_worker_id','app_caregiver_profile_child_limit','app_caregiver_marketing_consent_guard')`)).rows;
  check("I4. Funciones nuevas SECURITY DEFINER con search_path fijo y sin EXECUTE para PUBLIC",
    fnSec.length === 7 && fnSec.every((f) => f.definer && (f.cfg ?? "").includes("search_path=pg_catalog, public") && !f.pub), fnSec);

  // ---------------------------------------------------------------------------------- 2. Versiones legales (servidor)
  await setSwitch(true);
  const lv0 = await call("GET", "/caregiver-signup/legal-versions", "");
  const req0 = await call("POST", "/caregiver-signup/request", "", { email: email("sin-aprobacion"), turnstileToken: "turnstile-ok" });
  await sleep(300);
  check("L1. Encendido pero SIN aprobación legal: versiones nulas y ninguna solicitud ni correo (el alta no puede empezar)",
    lv0.status === 200 && lv0.body.termsVersion === null && lv0.body.privacyVersion === null && req0.status === 200 && (await requests()) === 0 && mails.length === 0, lv0.body);
  // 196: una versión no puede aprobarse sin su documento publicado (https), ni siquiera como superusuario.
  const noUrl = await q(`UPDATE caregiver_legal_document_versions SET legal_approved = true, approved_by = 'Prueba ficticia', approved_at = now() WHERE is_current AND document_kind = 'TERMS'`).then(() => "OK", (e: Error) => e.message);
  const httpUrl = await q(`UPDATE caregiver_legal_document_versions SET published_url = 'http://legal.example.invalid/t' WHERE is_current AND document_kind = 'TERMS'`).then(() => "OK", (e: Error) => e.message);
  const lvMid = await call("GET", "/caregiver-signup/legal-versions", "");
  check("L1b. (196) Sin documento publicado no hay aprobación posible: aprobar sin dirección y una dirección http se rechazan; la API sigue sin versiones ni direcciones",
    /caregiver_legal_approved_requires_published/.test(noUrl) && /caregiver_legal_published_url_https/.test(httpUrl)
      && lvMid.body.termsVersion === null && lvMid.body.termsUrl === null && lvMid.body.privacyUrl === null, { noUrl, httpUrl, body: lvMid.body });
  await approveLegal();
  const lv1 = await call("GET", "/caregiver-signup/legal-versions", "");
  check("L2. Con aprobación legal registrada, el servidor publica las versiones vigentes y (196) la dirección https de cada documento",
    lv1.body.termsVersion === V && lv1.body.privacyVersion === V && lv1.body.marketingVersion === V
      && lv1.body.termsUrl === `https://legal.example.invalid/terms/${V}` && lv1.body.privacyUrl === `https://legal.example.invalid/privacy/${V}`
      && lv1.body.marketingUrl === `https://legal.example.invalid/marketing/${V}`, lv1.body);

  // ---------------------------------------------------------------------------------- 3. Configuración obligatoria
  const savedSecret = env.TURNSTILE_SECRET_KEY;
  (env as { TURNSTILE_SECRET_KEY?: string }).TURNSTILE_SECRET_KEY = undefined;
  const noCfg = await call("POST", "/caregiver-signup/request", "", { email: email("sin-turnstile"), turnstileToken: "turnstile-ok" });
  (env as { TURNSTILE_SECRET_KEY?: string }).TURNSTILE_SECRET_KEY = savedSecret;
  check("C1. Encendido sin la llave de Turnstile: 503 SIGNUP_UNAVAILABLE (falla cerrada, nunca registro sin verificación humana)", noCfg.status === 503 && noCfg.body.error === "SIGNUP_UNAVAILABLE", noCfg);

  // ---------------------------------------------------------------------------------- 4. Solicitud uniforme
  const ana = email("ana");
  const before = await counts();
  const rNew = await call("POST", "/caregiver-signup/request", "", { email: ana, turnstileToken: "turnstile-ok" });
  const rExisting = await call("POST", "/caregiver-signup/request", "", { email: agencyAdmin.email.toUpperCase(), turnstileToken: "turnstile-ok" });
  await waitMails(2);
  const newMail = mails.find((m) => m.to === ana), existingMail = mails.find((m) => m.to === agencyAdmin.email);
  check("R1. Correo nuevo y correo existente reciben la MISMA respuesta (200 {ok:true}, sin datos) y Cache-Control no-store",
    rNew.status === 200 && rExisting.status === 200 && JSON.stringify(rNew.body) === JSON.stringify(rExisting.body) && JSON.stringify(rNew.body) === '{"ok":true}' && rNew.cache === "no-store", [rNew, rExisting]);
  check("R2. La respuesta no espera al correo ni a la base: ambas en menos de 250 ms", rNew.ms < 250 && rExisting.ms < 250, [rNew.ms, rExisting.ms]);
  check("R3. Correo nuevo: enlace de un solo uso con token de 64 hex; ningún usuario creado todavía",
    !!newMail && tokenFrom(newMail.html).length === 64 && /24 horas/.test(newMail.html) && Number((await q(`SELECT count(*) c FROM users WHERE lower(email)=$1`, [ana])).rows[0].c) === 0, newMail?.subject);
  check("R4. Correo existente: aviso «ya tienes cuenta» sin enlace de alta y sin crear nada",
    !!existingMail && !/token=/.test(existingMail.html) && /ya tienes una cuenta/i.test(existingMail.html) && JSON.stringify(await counts()) === JSON.stringify(before), existingMail?.subject);
  const stored = (await q<{ kind: string; token_hash: string | null; origin_hmac: string | null; email: string }>(`SELECT kind, token_hash, origin_hmac, email FROM caregiver_signup_requests ORDER BY created_at`)).rows;
  check("R5. Solo se guardan el hash del token y una huella HMAC del origen (nunca el token ni la dirección de red)",
    stored.length === 2 && stored[0].token_hash !== tokenFrom(newMail?.html ?? "") && /^[0-9a-f]{64}$/.test(stored[0].token_hash ?? "") && stored.every((s) => /^[0-9a-f]{64}$/.test(s.origin_hmac ?? "") && !(s.origin_hmac ?? "").includes("127.0.0.1")), stored.map((s) => s.kind));

  // ---------------------------------------------------------------------------------- 5. Turnstile y campo trampa
  resetLimitsForTests();
  const reqs0 = await requests(), mails0 = mails.length, ts0 = turnstileCalls;
  const hp = await call("POST", "/caregiver-signup/request", "", { email: email("trampa"), turnstileToken: "turnstile-ok", website: "http://spam.example" });
  const badTs = await call("POST", "/caregiver-signup/request", "", { email: email("bot"), turnstileToken: "turnstile-malo" });
  const noTs = await call("POST", "/caregiver-signup/request", "", { email: email("sin-token") });
  await sleep(400);
  check("T1. Campo trampa lleno: respuesta normal, sin solicitud, sin correo y sin consultar a Turnstile", hp.status === 200 && hp.body.ok === true, hp);
  check("T2. Turnstile inválido o ausente: respuesta normal, sin solicitud ni correo (sin token ni siquiera se consulta a Cloudflare)",
    badTs.status === 200 && noTs.status === 200 && (await requests()) === reqs0 && mails.length === mails0 && turnstileCalls === ts0 + 1, { reqs: await requests(), ts: turnstileCalls - ts0 });

  // ---------------------------------------------------------------------------------- 6. Límites de solicitudes
  resetLimitsForTests();
  const rep = email("repetida");
  for (let i = 0; i < 4; i++) { await call("POST", "/caregiver-signup/request", "", { email: rep, turnstileToken: "turnstile-ok" }); await sleep(120); resetLimitsForTests(); }
  await sleep(300);
  const repRows = Number((await q(`SELECT count(*) c FROM caregiver_signup_requests WHERE email=$1`, [rep])).rows[0].c);
  check("A1. Máximo 3 solicitudes por correo por hora en la base (la cuarta no crea fila ni correo)", repRows === 3 && mails.filter((m) => m.to === rep).length === 3, repRows);
  resetLimitsForTests();
  let limited = 0; const k = email("limitador");
  for (let i = 0; i < 7; i++) { const r = await call("POST", "/caregiver-signup/request", "", { email: k, turnstileToken: "turnstile-ok" }); if (r.status === 429) limited++; }
  check("A2. El limitador en memoria responde 429 a ráfagas sobre el mismo correo (no bloquea el login de nadie)", limited >= 1, limited);
  resetLimitsForTests();
  const fresh = (await q<{ c: string }>(`SELECT count(*) c FROM caregiver_signup_requests`)).rows[0].c;
  await q(`INSERT INTO caregiver_signup_requests (email, kind, created_at) SELECT 'tope' || g || '@example.invalid', 'EXISTING_ACCOUNT', now() FROM generate_series(1, 300) g`);
  const capMail = mails.length;
  await call("POST", "/caregiver-signup/request", "", { email: email("tope-global"), turnstileToken: "turnstile-ok" });
  await sleep(300);
  check("A3. Tope global de 300 solicitudes por hora: la siguiente no crea fila ni correo", mails.length === capMail && Number((await q(`SELECT count(*) c FROM caregiver_signup_requests WHERE email=$1`, [email("tope-global")])).rows[0].c) === 0, fresh);
  await q(`DELETE FROM caregiver_signup_requests WHERE email LIKE 'tope%@example.invalid'`);
  await q(`UPDATE caregiver_signup_requests SET created_at = created_at - interval '2 hours'`);

  // ---------------------------------------------------------------------------------- 7. Completar el alta
  resetLimitsForTests();
  const anaToken = tokenFrom(newMail?.html ?? "");
  const completeBody = (token: string, extra: Json = {}) => ({ token, password, displayName: "Ana Ficticia Ríos", residenceMunicipality: "Mayagüez", termsVersion: V, privacyVersion: V, ...extra });
  const badVer = await call("POST", "/caregiver-signup/complete", "", completeBody(anaToken, { termsVersion: "2025-viejo" }));
  const badPriv = await call("POST", "/caregiver-signup/complete", "", completeBody(anaToken, { privacyVersion: "otra" }));
  const badMun = await call("POST", "/caregiver-signup/complete", "", completeBody(anaToken, { residenceMunicipality: "Miami" }));
  const badTok = await call("POST", "/caregiver-signup/complete", "", completeBody("f".repeat(64)));
  check("V1. Versión de términos o privacidad distinta de la vigente aprobada: 409 LEGAL_VERSION_MISMATCH, nada creado",
    badVer.status === 409 && badVer.body.error === "LEGAL_VERSION_MISMATCH" && badPriv.status === 409 && Number((await q(`SELECT count(*) c FROM users WHERE lower(email)=$1`, [ana])).rows[0].c) === 0, [badVer.body, badPriv.body]);
  check("V2. Municipio fuera de los 78 y token desconocido se rechazan (400)", badMun.status === 400 && badTok.status === 400 && badTok.body.error === "INVALID_OR_EXPIRED_SIGNUP_TOKEN", [badMun.body, badTok.body]);
  const c0 = await counts();
  const done = await call("POST", "/caregiver-signup/complete", "", completeBody(anaToken));
  const c1 = await counts();
  const anaUser = (await q<{ id: string; status: string }>(`SELECT id, status FROM users WHERE lower(email)=$1`, [ana])).rows[0];
  const anaWorker = (await q<{ id: string; display_name: string }>(`SELECT id, display_name FROM workers WHERE user_id=$1`, [anaUser?.id])).rows[0];
  check("V3. Alta: 201; exactamente un usuario activo y un perfil de cuidador más",
    done.status === 201 && anaUser?.status === "active" && Number(c1.users) === Number(c0.users) + 1 && Number(c1.workers) === Number(c0.workers) + 1 && anaWorker?.display_name === "Ana Ficticia Ríos", { done, c0, c1 });
  check("V4. El alta NO crea organizaciones, membresías, roles ni membresías de cuidador",
    c1.orgs === c0.orgs && c1.om === c0.om && c1.ur === c0.ur && c1.owm === c0.owm
      && Number((await q(`SELECT count(*) c FROM organization_memberships WHERE user_id=$1`, [anaUser.id])).rows[0].c) === 0
      && Number((await q(`SELECT count(*) c FROM organization_worker_memberships WHERE worker_id=$1`, [anaWorker.id])).rows[0].c) === 0, c1);
  const prof = (await q<{ origin: string; residence_municipality: string; terms_version: string; privacy_version: string }>(`SELECT origin, residence_municipality, terms_version, privacy_version FROM worker_professional_profiles WHERE worker_id=$1`, [anaWorker.id])).rows[0];
  const pref = (await q<{ marketing_opt_in: boolean; opportunity_alerts: boolean }>(`SELECT marketing_opt_in, opportunity_alerts FROM caregiver_preferences WHERE worker_id=$1`, [anaWorker.id])).rows[0];
  check("V5. Perfil profesional con origen SELF_SIGNUP, municipio de residencia y versiones aceptadas; consentimiento comercial APAGADO",
    prof?.origin === "SELF_SIGNUP" && prof.residence_municipality === "Mayagüez" && prof.terms_version === V && prof.privacy_version === V && pref?.marketing_opt_in === false && pref.opportunity_alerts === false, { prof, pref });
  const reuse = await call("POST", "/caregiver-signup/complete", "", completeBody(anaToken));
  check("V6. El token no se puede reutilizar (400) y no hay segunda cuenta", reuse.status === 400 && Number((await q(`SELECT count(*) c FROM users WHERE lower(email)=$1`, [ana])).rows[0].c) === 1, reuse.body);

  // Token vencido y token reemplazado.
  resetLimitsForTests();
  const exp = email("vencida"); await call("POST", "/caregiver-signup/request", "", { email: exp, turnstileToken: "turnstile-ok" }); await waitMails(mails.length + 1);
  const expTok = tokenFrom(mails.filter((m) => m.to === exp).at(-1)?.html ?? "");
  await q(`UPDATE caregiver_signup_requests SET expires_at = now() - interval '1 minute' WHERE email=$1`, [exp]);
  const expired = await call("POST", "/caregiver-signup/complete", "", completeBody(expTok));
  const sup = email("reemplazada");
  await call("POST", "/caregiver-signup/request", "", { email: sup, turnstileToken: "turnstile-ok" }); await sleep(250);
  await call("POST", "/caregiver-signup/request", "", { email: sup, turnstileToken: "turnstile-ok" }); await sleep(350);
  const supMails = mails.filter((m) => m.to === sup);
  const oldTok = tokenFrom(supMails[0]?.html ?? ""), newTok = tokenFrom(supMails[1]?.html ?? "");
  const supOld = await call("POST", "/caregiver-signup/complete", "", completeBody(oldTok, { displayName: "Sara Ficticia" }));
  check("V7. Token vencido (24 h) o reemplazado por una solicitud posterior: 400", expired.status === 400 && supOld.status === 400 && supMails.length === 2, [expired.body, supOld.body]);

  // Carrera: dos completados simultáneos con el mismo token.
  resetLimitsForTests();
  const race = await Promise.all([call("POST", "/caregiver-signup/complete", "", completeBody(newTok, { displayName: "Sara Ficticia" })), call("POST", "/caregiver-signup/complete", "", completeBody(newTok, { displayName: "Sara Ficticia" }))]);
  check("V8. Dos completados simultáneos con el mismo token: exactamente uno gana y hay una sola cuenta",
    race.filter((r) => r.status === 201).length === 1 && race.filter((r) => r.status === 400 || r.status === 409).length === 1
      && Number((await q(`SELECT count(*) c FROM users WHERE lower(email)=$1`, [sup])).rows[0].c) === 1, race.map((r) => r.status));

  // Correo que se registra por otra vía mientras el enlace estaba pendiente: nunca una segunda cuenta.
  resetLimitsForTests();
  const dup = email("duplicada"); await call("POST", "/caregiver-signup/request", "", { email: dup, turnstileToken: "turnstile-ok" }); await sleep(350);
  const dupTok = tokenFrom(mails.filter((m) => m.to === dup).at(-1)?.html ?? "");
  await q(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active')`, [dup.toUpperCase(), hash]);
  const dupDone = await call("POST", "/caregiver-signup/complete", "", completeBody(dupTok, { displayName: "Duplicada Ficticia" }));
  check("V9. Si el correo ya tiene cuenta (sin distinguir mayúsculas), el alta responde 409 ACCOUNT_EXISTS y no crea nada",
    dupDone.status === 409 && dupDone.body.error === "ACCOUNT_EXISTS" && Number((await q(`SELECT count(*) c FROM users WHERE lower(email)=$1`, [dup])).rows[0].c) === 1, dupDone.body);

  // ---------------------------------------------------------------------------------- 8. Sesión y perfil
  resetLimitsForTests();
  const tAna = await login(ana);
  const me = await call("GET", "/me", tAna);
  check("P1. La cuenta nueva inicia sesión con el login actual y /me responde sin organizaciones (sin error)",
    !!tAna && me.status === 200 && Array.isArray(me.body.organizations) && me.body.organizations.length === 0, { status: me.status, orgs: me.body.organizations });
  const g = await call("GET", "/me/professional-profile", tAna);
  check("P2. GET perfil propio: datos del alta, sin correo ni identificadores internos", g.status === 200 && g.body.residenceMunicipality === "Mayagüez" && g.body.displayName === "Ana Ficticia Ríos"
    && !("workerId" in g.body) && !("email" in g.body) && g.cache === "no-store", g.body);
  const putOk = await call("PUT", "/me/professional-profile", tAna, { displayName: "Ana R. Ficticia", residenceMunicipality: "Cabo Rojo", headlineRole: "Cuidado nocturno", experienceBand: "3_A_5", languages: ["es", "en"], bio: "Cuidadora con experiencia en turnos de noche y acompañamiento." });
  check("P3. PUT perfil propio actualiza datos y nombre visible", putOk.status === 200 && putOk.body.residenceMunicipality === "Cabo Rojo" && putOk.body.displayName === "Ana R. Ficticia" && putOk.body.headlineRole === "Cuidado nocturno", putOk.body);
  const base1 = { displayName: "Ana R. Ficticia", residenceMunicipality: "Cabo Rojo", headlineRole: null, experienceBand: null, languages: ["es"] };
  const rejects = await Promise.all([
    call("PUT", "/me/professional-profile", tAna, { ...base1, bio: "Llámame al 787 555 1234" }),
    call("PUT", "/me/professional-profile", tAna, { ...base1, bio: "Escríbeme a ana@example.com" }),
    call("PUT", "/me/professional-profile", tAna, { ...base1, bio: "Cuidé a un paciente con demencia" }),
    call("PUT", "/me/professional-profile", tAna, { ...base1, bio: null, residenceMunicipality: "Orlando" }),
    call("PUT", "/me/professional-profile", tAna, { ...base1, bio: null, headlineRole: "Enfermera graduada" }),
    call("PUT", "/me/professional-profile", tAna, { ...base1, bio: null, displayName: "Ana 7875551234" }),
    call("PUT", "/me/professional-profile", tAna, { ...base1, bio: null, origin: "OTRO" }),
  ]);
  check("P4. Se rechazan teléfono, correo y datos de salud de terceros en la presentación, municipio inválido, cargo fuera de lista, nombre con números y campos no permitidos",
    rejects.every((r) => r.status === 400), rejects.map((r) => r.status));
  const directProf = await asUserErr(anaUser.id, `UPDATE worker_professional_profiles SET origin = 'SELF_SIGNUP', terms_version = 'x' WHERE worker_id = $1`, [anaWorker.id]);
  const directIns = await asUserErr(anaUser.id, `INSERT INTO worker_professional_profiles (worker_id, origin, residence_municipality, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at) VALUES ($1,'SELF_SIGNUP','Ponce','x',now(),'x',now())`, [agencyCgWorker]);
  const directDel = await asUserErr(anaUser.id, `DELETE FROM worker_professional_profiles WHERE worker_id = $1`, [anaWorker.id]);
  check("P5. Ni siquiera directamente puede el runtime cambiar origen o versiones aceptadas, crear perfiles ni borrarlos",
    [directProf, directIns, directDel].every((m) => /permission denied/.test(m)), [directProf, directIns, directDel]);

  // ---------------------------------------------------------------------------------- 9. Experiencia y límites
  const exp1 = await call("POST", "/me/experience", tAna, { settingType: "HOGAR_ENVEJECIENTES", roleLabel: "Cuidador/a", placeName: "Hogar Ficticio del Oeste", startYear: 2019, endYear: 2023 });
  check("E1. Crear experiencia autodeclarada (201, marcada selfDeclared)", exp1.status === 201 && exp1.body.selfDeclared === true && exp1.body.settingType === "HOGAR_ENVEJECIENTES", exp1.body);
  const expBad = await Promise.all([
    call("POST", "/me/experience", tAna, { settingType: "HOSPITAL", roleLabel: "Cuidador/a", placeName: null, startYear: 2030, endYear: null }),
    call("POST", "/me/experience", tAna, { settingType: "HOSPITAL", roleLabel: "Cuidador/a", placeName: null, startYear: 2020, endYear: 2018 }),
    call("POST", "/me/experience", tAna, { settingType: "HOSPITAL", roleLabel: "Sra. Pérez 787", placeName: null, startYear: 2020, endYear: null }),
    call("POST", "/me/experience", tAna, { settingType: "HOSPITAL", roleLabel: "Cuidador/a", placeName: "Llamar 787-555-1234", startYear: 2020, endYear: null }),
    call("POST", "/me/experience", tAna, { settingType: "CARCEL", roleLabel: "Cuidador/a", placeName: null, startYear: 2020, endYear: null }),
    call("POST", "/me/experience", tAna, { settingType: "HOSPITAL", roleLabel: "Cuidador/a", placeName: null, startYear: 2020, endYear: null, selfDeclared: false }),
  ]);
  check("E2. Se rechazan años en el futuro o invertidos, cargo con nombre o números, lugar con teléfono, tipo fuera de lista y selfDeclared=false", expBad.every((r) => r.status === 400), expBad.map((r) => r.status));
  const upd = await call("PUT", `/me/experience/${exp1.body.id}`, tAna, { settingType: "AGENCIA", roleLabel: "Acompañante", placeName: null, startYear: 2019, endYear: null });
  check("E3. Editar experiencia propia", upd.status === 200 && upd.body.settingType === "AGENCIA" && upd.body.endYear === null, upd.body);
  for (let i = 0; i < 18; i++) await call("POST", "/me/experience", tAna, { settingType: "OTRO", roleLabel: "Cuidador/a", placeName: null, startYear: 2000 + i, endYear: 2000 + i });
  const burst = await Promise.all(Array.from({ length: 6 }, (_, i) => call("POST", "/me/experience", tAna, { settingType: "OTRO", roleLabel: "Cuidador/a", placeName: null, startYear: 1990 + i, endYear: null })));
  const expCount = Number((await q(`SELECT count(*) c FROM worker_experience_entries WHERE worker_id=$1`, [anaWorker.id])).rows[0].c);
  check("E4. Con 19 experiencias, 6 envíos simultáneos: exactamente 1 entra (20 en total) y el resto 409 PROFILE_LIMIT_REACHED",
    expCount === 20 && burst.filter((r) => r.status === 201).length === 1 && burst.filter((r) => r.status === 409 && r.body.error === "PROFILE_LIMIT_REACHED").length === 5, { expCount, statuses: burst.map((r) => r.status) });
  // Concurrencia directa contra la base, sin el bloqueo del backend: el disparador serializa.
  await q(`DELETE FROM worker_experience_entries WHERE worker_id=$1 AND start_year < 2000`, [anaWorker.id]);
  const clients = await Promise.all(Array.from({ length: 4 }, () => rtClient()));
  const outcomes = await Promise.all(clients.map(async (c, i) => {
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', '', true)`, [anaUser.id]);
      await c.query(`INSERT INTO worker_experience_entries (worker_id, setting_type, role_label, start_year) VALUES ($1,'OTRO','Cuidador/a',$2)`, [anaWorker.id, 1980 + i]);
      await sleep(150);
      await c.query("COMMIT"); return "OK";
    } catch (e) { await c.query("ROLLBACK").catch(() => undefined); return (e as Error).message; }
  }));
  await Promise.all(clients.map((c) => c.end()));
  const expCount2 = Number((await q(`SELECT count(*) c FROM worker_experience_entries WHERE worker_id=$1`, [anaWorker.id])).rows[0].c);
  check("E5. Cuatro transacciones directas simultáneas como app_runtime (sin el backend): el disparador nunca deja pasar de 20",
    expCount2 === 20 && outcomes.filter((o) => o === "OK").length === 1 && outcomes.filter((o) => /PROFILE_LIMIT_REACHED/.test(o)).length === 3, { expCount2, outcomes });
  const del = await call("DELETE", `/me/experience/${exp1.body.id}`, tAna);
  check("E6. Borrar experiencia propia (204)", del.status === 204, del.status);

  // ---------------------------------------------------------------------------------- 10. Preferencias y disponibilidad
  const hh = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
  // Límite de franjas: 14 en la 190, 21 desde la 195 (mañana, tarde y noche × 7 días).
  const SLOT_LIMIT = 21;
  const slots = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => { const h = [6, 14, 22, 3][Math.floor(i / 7)] + offset; return { weekday: i % 7, start: hh(h), end: hh(h + 8) }; });
  const prefBody = (extra: Json = {}) => ({ preferredMunicipalities: ["Mayagüez", "Cabo Rojo", "Añasco"], opportunityAlerts: true, marketingOptIn: false, marketingConsentVersion: null, availability: slots(3), ...extra });
  const p1 = await call("PUT", "/me/preferences", tAna, prefBody({ availability: [...slots(2), { weekday: 5, start: "19:00", end: "07:00" }] }));
  check("D1. Guardar municipios preferidos, avisos y disponibilidad (incluye un turno de noche que cruza la medianoche)",
    p1.status === 200 && p1.body.preferredMunicipalities.length === 3 && p1.body.availability.length === 3 && p1.body.availability.some((s: Json) => s.start === "19:00" && s.end === "07:00"), p1.body);
  const tooMany = Array.from({ length: 11 }, (_, i) => ["Adjuntas", "Aguada", "Aguadilla", "Aguas Buenas", "Aibonito", "Añasco", "Arecibo", "Arroyo", "Barceloneta", "Barranquitas", "Bayamón"][i]);
  const prefBad = await Promise.all([
    call("PUT", "/me/preferences", tAna, prefBody({ preferredMunicipalities: tooMany })),
    call("PUT", "/me/preferences", tAna, prefBody({ preferredMunicipalities: ["Ponce", "Ponce"] })),
    call("PUT", "/me/preferences", tAna, prefBody({ preferredMunicipalities: ["Tampa"] })),
    call("PUT", "/me/preferences", tAna, prefBody({ availability: slots(SLOT_LIMIT + 1) })),
    call("PUT", "/me/preferences", tAna, prefBody({ availability: [{ weekday: 1, start: "08:00", end: "08:00" }] })),
  ]);
  check(`D2. Se rechazan 11 municipios, municipios repetidos o inválidos, ${SLOT_LIMIT + 1} franjas y franjas vacías`, prefBad.every((r) => r.status === 400), prefBad.map((r) => r.status));
  const directMun = await asUserErr(anaUser.id, `UPDATE caregiver_preferences SET preferred_municipalities = $2::text[] WHERE worker_id = $1`, [anaWorker.id, tooMany]);
  check("D3. La base rechaza más de 10 municipios aunque se salte el backend (CHECK de una sola columna, atómico)", /violates check constraint/.test(directMun), directMun);
  const parallel = await Promise.all([call("PUT", "/me/preferences", tAna, prefBody({ availability: slots(SLOT_LIMIT) })), call("PUT", "/me/preferences", tAna, prefBody({ availability: slots(SLOT_LIMIT, 1) })), call("PUT", "/me/preferences", tAna, prefBody({ availability: slots(SLOT_LIMIT) }))]);
  const slotCount = Number((await q(`SELECT count(*) c FROM caregiver_availability_slots WHERE worker_id=$1`, [anaWorker.id])).rows[0].c);
  check(`D4. Tres reemplazos simultáneos de ${SLOT_LIMIT} franjas: se aplican uno tras otro y quedan exactamente ${SLOT_LIMIT} (nunca más)`,
    parallel.every((r) => r.status === 200) && slotCount === SLOT_LIMIT, { statuses: parallel.map((r) => r.status), slotCount });
  const sc = await Promise.all(Array.from({ length: 3 }, () => rtClient()));
  const slotOut = await Promise.all(sc.map(async (c, i) => {
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_org_id', '', true)`, [anaUser.id]);
      await c.query(`INSERT INTO caregiver_availability_slots (worker_id, weekday, start_time, end_time) VALUES ($1, 6, $2::time, '23:30')`, [anaWorker.id, `0${i}:15`]);
      await sleep(120); await c.query("COMMIT"); return "OK";
    } catch (e) { await c.query("ROLLBACK").catch(() => undefined); return (e as Error).message; }
  }));
  await Promise.all(sc.map((c) => c.end()));
  check(`D5. Con ${SLOT_LIMIT} franjas, inserciones directas simultáneas como app_runtime: todas rechazadas por el disparador`,
    slotOut.every((o) => /PROFILE_LIMIT_REACHED/.test(o)) && Number((await q(`SELECT count(*) c FROM caregiver_availability_slots WHERE worker_id=$1`, [anaWorker.id])).rows[0].c) === SLOT_LIMIT, slotOut);

  // ---------------------------------------------------------------------------------- 11. Consentimiento comercial
  const mBad = await call("PUT", "/me/preferences", tAna, prefBody({ marketingOptIn: true, marketingConsentVersion: "otra-version" }));
  const mNull = await call("PUT", "/me/preferences", tAna, prefBody({ marketingOptIn: true, marketingConsentVersion: null }));
  check("M1. Activar comunicaciones comerciales con una versión distinta de la vigente aprobada (o sin versión): 409, sigue apagado",
    mBad.status === 409 && mNull.status === 409 && (await q(`SELECT marketing_opt_in FROM caregiver_preferences WHERE worker_id=$1`, [anaWorker.id])).rows[0].marketing_opt_in === false, [mBad.body, mNull.body]);
  const mOk = await call("PUT", "/me/preferences", tAna, prefBody({ marketingOptIn: true, marketingConsentVersion: V }));
  const mOff = await call("PUT", "/me/preferences", tAna, prefBody({ marketingOptIn: false, marketingConsentVersion: V }));
  check("M2. Activar con la versión vigente registra versión y fecha; retirar registra la fecha de retiro",
    mOk.status === 200 && mOk.body.marketingOptIn === true && !!mOk.body.marketingConsentAt && mOff.status === 200 && mOff.body.marketingOptIn === false && !!mOff.body.marketingWithdrawnAt, [mOk.body, mOff.body]);
  const forge = await asUserErr(anaUser.id, `UPDATE caregiver_preferences SET marketing_consent_at = now() - interval '1 year' WHERE worker_id = $1`, [anaWorker.id]);
  check("M3. El runtime no puede escribir directamente la fecha del consentimiento", /permission denied/.test(forge), forge);

  // ---------------------------------------------------------------------------------- 12. Aislamiento
  const sara = (await q<{ id: string }>(`SELECT id FROM users WHERE lower(email)=$1`, [sup])).rows[0];
  const saraWorker = (await q<{ id: string }>(`SELECT id FROM workers WHERE user_id=$1`, [sara.id])).rows[0];
  const tSara = await login(sup);
  const seen = await asUser<{ p: string; e: string; pr: string; s: string }>(sara.id, `SELECT
      (SELECT count(*) FROM worker_professional_profiles) p, (SELECT count(*) FROM worker_experience_entries) e,
      (SELECT count(*) FROM caregiver_preferences) pr, (SELECT count(*) FROM caregiver_availability_slots) s`);
  check("X1. Otra cuidadora (Sara) solo ve su propio perfil y preferencias, ninguna experiencia ni franja de Ana",
    seen.rows[0].p === "1" && seen.rows[0].pr === "1" && seen.rows[0].e === "0" && seen.rows[0].s === "0", seen.rows[0]);
  const xUpd = await asUser(sara.id, `UPDATE worker_professional_profiles SET bio = 'x' WHERE worker_id = $1`, [anaWorker.id]);
  const xDel = await asUser(sara.id, `DELETE FROM worker_experience_entries WHERE worker_id = $1`, [anaWorker.id]);
  const xIns = await asUserErr(sara.id, `INSERT INTO worker_experience_entries (worker_id, setting_type, role_label, start_year) VALUES ($1,'OTRO','Cuidador/a',2020)`, [anaWorker.id]);
  const xSlot = await asUserErr(sara.id, `INSERT INTO caregiver_availability_slots (worker_id, weekday, start_time, end_time) VALUES ($1,1,'08:00','09:00')`, [anaWorker.id]);
  check("X2. Sara no modifica, borra ni inserta filas de Ana (0 filas afectadas o rechazo de RLS sin revelar el límite)",
    xUpd.rowCount === 0 && xDel.rowCount === 0 && /row-level security/.test(xIns) && /row-level security/.test(xSlot), [xUpd.rowCount, xDel.rowCount, xIns, xSlot]);
  const xHttp = await call("PUT", `/me/experience/${(await q<{ id: string }>(`SELECT id FROM worker_experience_entries WHERE worker_id=$1 LIMIT 1`, [anaWorker.id])).rows[0].id}`, tSara, { settingType: "OTRO", roleLabel: "Cuidador/a", placeName: null, startYear: 2020, endYear: null });
  check("X3. Por HTTP, Sara no puede editar una experiencia de Ana (404)", xHttp.status === 404, xHttp.body);
  const tAgencyAdmin = await login(agencyAdmin.email, password, agency), tHomeAdmin = await login(homeAdmin.email, password, home), tAgencyCg = await login(agencyCg.email, password, agency);
  const noProfile = await Promise.all([tAgencyAdmin, tHomeAdmin, tAgencyCg].map((t) => call("GET", "/me/professional-profile", t)));
  const noPref = await Promise.all([tAgencyAdmin, tHomeAdmin, tAgencyCg].map((t) => call("GET", "/me/preferences", t)));
  check("X4. Administración de agencia, de hogar y una cuidadora de agencia sin perfil profesional: 404 (nunca ven perfiles ajenos)",
    [...noProfile, ...noPref].every((r) => r.status === 404 && r.body.error === "PROFESSIONAL_PROFILE_NOT_FOUND"), [...noProfile, ...noPref].map((r) => r.status));
  const orgView = await asUser<{ p: string; e: string; pr: string; s: string }>(agencyAdmin.id, `SELECT
      (SELECT count(*) FROM worker_professional_profiles) p, (SELECT count(*) FROM worker_experience_entries) e,
      (SELECT count(*) FROM caregiver_preferences) pr, (SELECT count(*) FROM caregiver_availability_slots) s`, [], agency);
  const homeView = await asUser<{ p: string }>(homeAdmin.id, `SELECT (SELECT count(*) FROM worker_professional_profiles) + (SELECT count(*) FROM caregiver_preferences) + (SELECT count(*) FROM worker_experience_entries) p`, [], home);
  check("X5. Con contexto de organización, la administración de la agencia y del hogar ven 0 filas de las tablas nuevas",
    Object.values(orgView.rows[0]).every((v) => v === "0") && homeView.rows[0].p === "0", { agency: orgView.rows[0], home: homeView.rows[0] });
  const sensitive = ["care_recipients", "shifts", "assignments", "care_events", "credentials", "documents", "organizations", "organization_memberships", "organization_worker_memberships", "smartmatch_opportunities", "smartmatch_applications", "message_threads", "incidents", "service_locations"];
  const leaks: string[] = []; const denied: string[] = [];
  for (const orgCtx of ["", agency, home]) {
    for (const t of sensitive) {
      const exists = (await q<{ e: boolean }>(`SELECT to_regclass('public.' || $1) IS NOT NULL e`, [t])).rows[0].e;
      if (!exists) continue;
      try { const r = await asUser<{ c: string }>(anaUser.id, `SELECT count(*) c FROM ${t}`, [], orgCtx); if (r.rows[0].c !== "0") leaks.push(`${t}@${orgCtx || "sin-org"}=${r.rows[0].c}`); }
      catch (e) { denied.push(`${t}@${orgCtx || "sin-org"}: ${(e as Error).message.slice(0, 40)}`); } // un error es una negativa: no devuelve filas
    }
  }
  const ownRows = await asUser<{ w: string; u: string }>(anaUser.id, `SELECT (SELECT count(*) FROM workers) w, (SELECT count(*) FROM users) u`);
  check("X6. La cuenta gratuita ve 0 filas de las tablas sensibles, sin organización y también forzando el contexto de la agencia o del hogar",
    leaks.length === 0, leaks.length ? leaks : `negativas explícitas: ${denied.length}`);
  check("X7. La cuenta gratuita solo ve su propia fila de workers y de users", ownRows.rows[0].w === "1" && ownRows.rows[0].u === "1", ownRows.rows[0]);
  const orgRoutes = await Promise.all([
    call("GET", `/organizations/${agency}/care-recipients`, tAna), call("GET", `/organizations/${agency}/workers`, tAna),
    call("GET", `/organizations/${home}/residential/establishments`, tAna), call("GET", `/organizations/${agency}/smartmatch/opportunities`, tAna),
  ]);
  check("X8. La cuenta gratuita recibe 4xx en rutas de organización (agencia, hogar, SmartMatch)", orgRoutes.every((r) => r.status >= 400 && r.status < 500), orgRoutes.map((r) => r.status));

  // ---------------------------------------------------------------------------------- 13. Interruptor apagado después
  await setSwitch(false);
  resetLimitsForTests();
  const offReq = await call("POST", "/caregiver-signup/request", "", { email: email("tarde"), turnstileToken: "turnstile-ok" });
  const offProfile = await call("GET", "/me/professional-profile", tAna);
  const offPut = await call("PUT", "/me/preferences", tAna, prefBody());
  const offExp = await call("GET", "/me/experience", tAna);
  const offLogin = await login(ana);
  check("O1. Apagar el autorregistro impide nuevas altas (404) pero NO impide que las cuentas creadas inicien sesión ni usen su perfil",
    offReq.status === 404 && offProfile.status === 200 && offPut.status === 200 && offExp.status === 200 && !!offLogin, [offReq.status, offProfile.status, offPut.status, offExp.status]);
  await setSwitch(true);

  // ---------------------------------------------------------------------------------- 14. Invitación posterior (159)
  const w = await call("POST", `/organizations/${agency}/workers`, tAgencyAdmin, { displayName: "Ana (ficha de la agencia)", internalRole: "CNA" });
  const inv = await call("POST", `/organizations/${agency}/access-invitations`, tAgencyAdmin, { type: "worker", email: ana, workerMembershipId: w.body.membership?.id });
  // DUET-B-025: the token travels only by email to the invited address (captured here), never in the response.
  const invMail = [...mails].reverse().find((m) => m.to === ana.toLowerCase() && m.subject.startsWith("Invitación a"));
  const acc = await call("POST", "/access-invitations/accept", await login(ana), { token: /token=([a-f0-9]{64})/i.exec(invMail?.html ?? "")?.[1] ?? "" });
  const anaWorkers = (await q<{ id: string }>(`SELECT id FROM workers WHERE user_id=$1`, [anaUser.id])).rows;
  const linked = (await q<{ worker_id: string }>(`SELECT worker_id FROM organization_worker_memberships WHERE id=$1`, [w.body.membership?.id])).rows[0];
  const anaUsers = Number((await q(`SELECT count(*) c FROM users WHERE lower(email)=$1`, [ana])).rows[0].c);
  check("J1. La cuenta gratuita acepta después una invitación de agencia: una sola cuenta, un solo perfil, y la membresía apunta a ese perfil",
    acc.status === 200 && anaUsers === 1 && anaWorkers.length === 1 && linked?.worker_id === anaWorker.id, { acc: acc.status, workers: anaWorkers.length, linked });
  const stillProfile = await call("GET", "/me/professional-profile", await login(ana));
  check("J2. Tras unirse a la agencia conserva su Perfil Profesional", stillProfile.status === 200 && stillProfile.body.residenceMunicipality === "Cabo Rojo", stillProfile.status);
  const agencyView = await asUser<{ c: string }>(agencyAdmin.id, `SELECT (SELECT count(*) FROM worker_professional_profiles) + (SELECT count(*) FROM worker_experience_entries) + (SELECT count(*) FROM caregiver_preferences) + (SELECT count(*) FROM caregiver_availability_slots) c`, [], agency);
  check("J3. Aun con Ana como cuidadora de la agencia, la administración no ve su perfil, experiencia, preferencias ni disponibilidad (PR 1 no comparte nada)", agencyView.rows[0].c === "0", agencyView.rows[0]);

  const unexpected = errors500.filter((e) => e !== "POST /caregiver-signup/request 503"); // el 503 de C1 es la falla cerrada esperada
  check("Z1. Ningún 500 en todo el recorrido (solo el 503 deliberado de la configuración incompleta)", unexpected.length === 0 && errors500.length === 1, errors500);

  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\nCAREGIVER_IDENTITY_190 ${passed}/${results.length}`);
  if (passed !== results.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
