/**
 * 194 · ETNARA Perfil Profesional, PR 4: perfil de cuidadores existentes, preferencias laborales, teléfono privado,
 * exportación de datos y purga. 7-dic-2026. Datos FICTICIOS, base PROPIA desechable, ningún correo real.
 * App real por HTTP como app_runtime, más consultas directas como app_runtime para la RLS.
 * Cubre: dos interruptores independientes (P1) apagados; alta desde cuenta existente (sin crear organizaciones,
 * membresías, roles, usuarios ni cuidadores; identidad única; concurrencia; cierre pendiente; no cuidadoras);
 * preferencias P3 (listas cerradas, sin repetidos también en la base, privadas, compatibles con el PR 1, sin efecto en
 * la elegibilidad); teléfono P4 (opcional, no único, privado, users.phone intacto); exportación P5 (solo datos
 * propios, sin terceros, notas internas, claves, hashes ni tokens; auditada; límite); purga; ningún 500; logs limpios;
 * control negativo.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyCaregiverProfile194.ts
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
  const own = `etnara_c194_${randomBytes(4).toString("hex")}`;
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
  const base0 = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8).toLowerCase();
  const errors500: string[] = [];
  async function call(method: string, path: string, token: string, body?: Json) {
    const started = Date.now();
    const res = await realFetch(base0 + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let json: Json = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
    if (res.status >= 500) errors500.push(`${method} ${path} ${res.status}`);
    return { status: res.status, body: json, ms: Date.now() - started, cache: res.headers.get("cache-control") };
  }
  const waitMails = async (n: number) => { for (let i = 0; i < 60 && mails.length < n; i++) await sleep(50); await sleep(150); };
  const tokenFrom = (html: string) => /token=([0-9a-f]{64})/.exec(html)?.[1] ?? "";
  const email = (k: string) => `c194-${k}-${tag}@example.invalid`;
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

  const logged: string[] = [];
  const origLog = console.log, origErr = console.error, origWarn = console.warn;
  console.log = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  const setSw = (code: string, on: boolean) => q(`UPDATE platform_feature_switches SET enabled = $1 WHERE code = $2`, [on, code]);
  const worker = async (x: { id: string }, name: string) => (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [x.id, name])).rows[0].id;
  const owm = async (w: string, o: string) => (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [w, o])).rows[0].id;
  const profileCount = async () => Number((await q<{ c: string }>(`SELECT count(*) c FROM worker_professional_profiles`)).rows[0].c);

  // Contexto ficticio: agencia con administración, cuidadoras de agencia SIN perfil y una persona de familia.
  const agency = await org(`Agencia Ficticia ${tag}`);
  const agencyAdmin = await user("agency-admin"); await member(agencyAdmin, agency, ["ORGANIZATION_ADMIN"]);
  const ana = await user("ana"); await member(ana, agency, ["WORKER"]); const anaW = await worker(ana, "Ana Ficticia"); const anaOwm = await owm(anaW, agency);
  const bea = await user("bea"); await member(bea, agency, ["WORKER"]); const beaW = await worker(bea, "Bea Ficticia"); await owm(beaW, agency);
  const cris = await user("cris"); await member(cris, agency, ["WORKER"]); const crisW = await worker(cris, "Cris Ficticia"); await owm(crisW, agency);
  const fam = await user("familia");
  const recipient = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Persona','Ficticia','active') RETURNING id`, [agency])).rows[0].id;
  await q(`INSERT INTO shifts (organization_id,care_recipient_id,scheduled_start,scheduled_end,status) VALUES ($1,$2,now()+interval '1 day',now()+interval '1 day 4 hours','confirmed')`, [agency, recipient]);
  const tAna = await login(ana.email), tBea = await login(bea.email), tCris = await login(cris.email), tAdmin = await login(agencyAdmin.email, password, agency), tFam = await login(fam.email);
  const create = (t: string, body: Json = { residenceMunicipality: "Caguas", termsVersion: V, privacyVersion: V }) => call("POST", "/me/professional-profile", t, body);
  const snapshot = async () => JSON.stringify({ c: await counts(), om: (await q(`SELECT id, status FROM organization_memberships ORDER BY id`)).rows,
    owm: (await q(`SELECT id, status, worker_id FROM organization_worker_memberships ORDER BY id`)).rows, sh: (await q(`SELECT id, status FROM shifts ORDER BY id`)).rows });

  // ---------------------------------------------------------------------------------- 1. Interruptores y permisos
  const sw = (await q<{ code: string; enabled: boolean }>(`SELECT code, enabled FROM platform_feature_switches ORDER BY code`)).rows;
  check("D1. CAREGIVER_PROFILE_EXISTING existe, separado de CAREGIVER_PROFILE_SIGNUP, y TODOS los interruptores empiezan apagados",
    sw.some((s) => s.code === "CAREGIVER_PROFILE_EXISTING") && sw.some((s) => s.code === "CAREGIVER_PROFILE_SIGNUP") && sw.every((s) => !s.enabled), sw);
  const priv = [
    await rtErr(`SELECT * FROM caregiver_signup_requests`), await rtErr(`UPDATE platform_feature_switches SET enabled = true`),
    await asUserErr(ana.id, `INSERT INTO worker_professional_profiles (worker_id, origin, residence_municipality, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at) VALUES ($1,'EXISTING_ACCOUNT','Ponce','x',now(),'x',now())`, [anaW]),
    await asUserErr(ana.id, `INSERT INTO caregiver_preferences (worker_id) VALUES ($1)`, [anaW]),
    await asUserErr(ana.id, `UPDATE worker_professional_profiles SET origin = 'SELF_SIGNUP'`),
    await asUserErr(ana.id, `DELETE FROM caregiver_preferences`),
  ];
  check("D2. app_runtime no lee solicitudes ni enciende interruptores, ni inserta perfiles o preferencias, ni cambia el origen, ni borra preferencias",
    priv.every((m) => /permission denied/.test(m)), priv);

  // ---------------------------------------------------------------------------------- 2. Alta desde cuenta existente (P1)
  const st0 = await call("GET", "/me/professional-profile/status", tAna);
  const lv0 = await call("GET", "/me/professional-profile/legal-versions", tAna);
  const before0 = await snapshot();
  const off = await create(tAna);
  check("E1. Con CAREGIVER_PROFILE_EXISTING apagado: estado sin opción de crear, versiones y alta responden 404 NOT_AVAILABLE, nada cambia",
    st0.status === 200 && st0.body.hasProfile === false && st0.body.isCaregiver === true && st0.body.canCreateFromAccount === false
      && lv0.status === 404 && off.status === 404 && off.body.error === "NOT_AVAILABLE" && (await profileCount()) === 0 && (await snapshot()) === before0, [st0.body, lv0.status, off.status]);
  await setSw("CAREGIVER_PROFILE_EXISTING", true);
  const lv1 = await call("GET", "/me/professional-profile/legal-versions", tAna);
  const noLegal = await create(tAna);
  check("E2. Encendido pero sin aprobación legal: versiones nulas y el alta se rechaza (409 LEGAL_VERSION_MISMATCH)",
    lv1.status === 200 && lv1.body.terms === null && noLegal.status === 409 && noLegal.body.error === "LEGAL_VERSION_MISMATCH" && (await profileCount()) === 0, [lv1.body, noLegal.status]);
  await approveLegal();
  const lvUrl = await call("GET", "/me/professional-profile/legal-versions", tAna);
  check("E2b. (196) Con aprobación, las versiones llegan con la dirección https publicada de cada documento",
    lvUrl.status === 200 && lvUrl.body.terms === V && lvUrl.body.termsUrl === `https://legal.example.invalid/terms/${V}` && lvUrl.body.privacyUrl === `https://legal.example.invalid/privacy/${V}`, lvUrl.body);
  const badV = await create(tAna, { residenceMunicipality: "Caguas", termsVersion: "otra-version", privacyVersion: V });
  const badM = await create(tAna, { residenceMunicipality: "Atlantis", termsVersion: V, privacyVersion: V });
  const extra = await create(tAna, { residenceMunicipality: "Caguas", termsVersion: V, privacyVersion: V, organizationId: agency });
  check("E3. Versión distinta 409, municipio inexistente 400 y campos extra (p. ej. una organización) 400",
    badV.status === 409 && badM.status === 400 && extra.status === 400 && (await profileCount()) === 0, [badV.status, badM.status, extra.status]);
  const before1 = await snapshot();
  const ok = await create(tAna);
  const st1 = await call("GET", "/me/professional-profile/status", tAna);
  const anaProfile = (await q<{ origin: string; worker_id: string }>(`SELECT origin, worker_id FROM worker_professional_profiles WHERE worker_id = $1`, [anaW])).rows[0];
  check("E4. Alta correcta: perfil con origen EXISTING_ACCOUNT sobre SU registro de cuidadora; cero organizaciones, membresías, roles, usuarios o cuidadores nuevos; turnos y membresías intactos",
    ok.status === 201 && ok.body.origin === "EXISTING_ACCOUNT" && anaProfile?.worker_id === anaW && (await snapshot()) === before1 && st1.body.hasProfile === true && st1.body.canCreateFromAccount === false,
    [ok.status, ok.body, anaProfile]);
  const again = await create(tAna);
  const [p1, p2] = await Promise.all([create(tBea), create(tBea)]);
  const beaProfiles = Number((await q<{ c: string }>(`SELECT count(*) c FROM worker_professional_profiles WHERE worker_id=$1`, [beaW])).rows[0].c);
  check("E5. Identidad única: un segundo intento 409 PROFILE_EXISTS; dos altas simultáneas → una 201 y otra 409, un solo perfil",
    again.status === 409 && again.body.error === "PROFILE_EXISTS" && [p1.status, p2.status].sort().join(",") === "201,409" && beaProfiles === 1, [again.status, p1.status, p2.status, beaProfiles]);
  const adm = await create(tAdmin);
  const fm = await create(tFam);
  const stF = await call("GET", "/me/professional-profile/status", tFam);
  const workersAfter = Number((await q<{ c: string }>(`SELECT count(*) c FROM workers WHERE user_id IN ($1,$2)`, [agencyAdmin.id, fam.id])).rows[0].c);
  check("E6. Quien no es cuidadora (administración, familia) no puede: 403 NOT_A_CAREGIVER y nunca se le crea un registro de cuidadora",
    adm.status === 403 && adm.body.error === "NOT_A_CAREGIVER" && fm.status === 403 && stF.body.isCaregiver === false && workersAfter === 0, [adm.status, fm.status, workersAfter]);
  await q(`INSERT INTO caregiver_account_closures (worker_id, user_id, status, purge_after) VALUES ($1,$2,'pending', now() + interval '30 days')`, [crisW, cris.id]);
  const closing = await create(tCris);
  await q(`DELETE FROM caregiver_account_closures WHERE worker_id = $1`, [crisW]);
  check("E7. Con un cierre de cuenta pendiente el alta se rechaza (409 ACCOUNT_CLOSURE_PENDING)", closing.status === 409 && closing.body.error === "ACCOUNT_CLOSURE_PENDING", closing.status);

  // ---------------------------------------------------------------------------------- 3. Interruptores independientes (P1)
  const sOff = await call("POST", "/caregiver-signup/request", "", { email: email("indep"), turnstileToken: "turnstile-ok" });
  check("I1. Con solo CAREGIVER_PROFILE_EXISTING encendido, el registro público sigue cerrado (404)", sOff.status === 404, sOff.status);
  await setSw("CAREGIVER_PROFILE_EXISTING", false);
  await setSw("CAREGIVER_PROFILE_SIGNUP", true);
  const mailsBefore = mails.length;
  const sOn = await call("POST", "/caregiver-signup/request", "", { email: email("nueva"), turnstileToken: "turnstile-ok" });
  await waitMails(mailsBefore + 1);
  const token = tokenFrom(mails.at(-1)?.html ?? "");
  const done = await call("POST", "/caregiver-signup/complete", "", { token, password, displayName: "Nueva Ficticia", residenceMunicipality: "Ponce", termsVersion: V, privacyVersion: V });
  const exOff = await create(tCris);
  check("I2. Con solo CAREGIVER_PROFILE_SIGNUP encendido, el registro público funciona y el alta de existentes está cerrada (404)",
    sOn.status === 200 && done.status === 201 && exOff.status === 404, [sOn.status, done.status, exOff.status]);
  await setSw("CAREGIVER_PROFILE_SIGNUP", false);
  const tNueva = await login(email("nueva"));
  const selfProfile = await call("GET", "/me/professional-profile", tNueva);
  check("I3. La cuenta del registro público conserva su perfil (origen SELF_SIGNUP, teléfono nulo) con los interruptores apagados",
    selfProfile.status === 200 && selfProfile.body.origin === "SELF_SIGNUP" && selfProfile.body.contactPhone === null, selfProfile.body);

  // ---------------------------------------------------------------------------------- 4. Preferencias laborales (P3)
  { const rs = (await q<{ id: string }>(`INSERT INTO requirement_sets (organization_id,name) VALUES ($1,'R194') RETURNING id`, [agency])).rows[0].id;
    await q(`INSERT INTO requirements (requirement_set_id,credential_type_id,is_mandatory,requires_organization_review) SELECT $1, id, true, false FROM credential_types WHERE code='CPR'`, [rs]); }
  const eligBefore = await call("POST", `/organizations/${agency}/workers/${anaOwm}/eligibility/evaluate`, tAdmin);
  const pr1 = { preferredMunicipalities: ["Caguas", "San Juan"], opportunityAlerts: false, marketingOptIn: false, marketingConsentVersion: null, availability: [{ weekday: 1, start: "08:00", end: "16:00" }] };
  const legacy = await call("PUT", "/me/preferences", tAna, pr1);
  check("P1. Compatibilidad con el PR 1: un cuerpo sin los campos nuevos se acepta y los deja en sus valores por defecto",
    legacy.status === 200 && JSON.stringify(legacy.body.careSettings) === "[]" && legacy.body.emergencyShifts === false && legacy.body.openToOpportunities === false, legacy.body);
  const full = await call("PUT", "/me/preferences", tAna, { ...pr1, careSettings: ["DOMICILIO", "CENTRO_DIURNO"], employmentTypes: ["TIEMPO_PARCIAL", "POR_TURNOS"],
    availabilityPeriods: ["DIURNA", "FINES_DE_SEMANA"], emergencyShifts: true, openToOpportunities: true });
  const keep = await call("PUT", "/me/preferences", tAna, { ...pr1, preferredMunicipalities: ["Caguas"] });
  check("P2. Se guardan entornos, empleo, disponibilidad, emergencias y oportunidades; un envío posterior sin esos campos los conserva",
    full.status === 200 && JSON.stringify(full.body.careSettings) === '["DOMICILIO","CENTRO_DIURNO"]' && full.body.emergencyShifts === true
      && keep.status === 200 && JSON.stringify(keep.body.employmentTypes) === '["TIEMPO_PARCIAL","POR_TURNOS"]' && keep.body.openToOpportunities === true, [full.body, keep.body]);
  const badEnum = await call("PUT", "/me/preferences", tAna, { ...pr1, careSettings: ["HOSPITAL"] });
  const dup = await call("PUT", "/me/preferences", tAna, { ...pr1, availabilityPeriods: ["DIURNA", "DIURNA"] });
  const eleven = await call("PUT", "/me/preferences", tAna, { ...pr1, preferredMunicipalities: ["Adjuntas", "Aguada", "Aguadilla", "Aguas Buenas", "Aibonito", "Añasco", "Arecibo", "Arroyo", "Barceloneta", "Barranquitas", "Bayamón"] });
  const dbDup = await asUserErr(ana.id, `UPDATE caregiver_preferences SET care_settings = ARRAY['DOMICILIO','DOMICILIO']`);
  const dbBad = await asUserErr(ana.id, `UPDATE caregiver_preferences SET employment_types = ARRAY['FREELANCE']`);
  check("P3. Valores fuera de lista, repetidos y más de 10 municipios: 400 en la API y rechazados también por la base",
    badEnum.status === 400 && dup.status === 400 && eleven.status === 400 && /check constraint/.test(dbDup) && /check constraint/.test(dbBad), [badEnum.status, dup.status, eleven.status, dbDup, dbBad]);
  const eligAfter = await call("POST", `/organizations/${agency}/workers/${anaOwm}/eligibility/evaluate`, tAdmin);
  const strip = (b: Json) => JSON.stringify({ s: b.eligibilityStatus, r: b.requirements, n: b.nonCompliantReasons });
  const readers = (await q<{ f: string }>(`SELECT p.proname f FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
     AND (p.prosrc ~ '\\mcare_settings\\M' OR p.prosrc ~ '\\memployment_types\\M' OR p.prosrc ~ '\\mavailability_periods\\M' OR p.prosrc ~ '\\memergency_shifts\\M' OR p.prosrc ~ '\\mopen_to_opportunities\\M')`)).rows.map((r) => r.f);
  check("P4. Las preferencias no cambian la elegibilidad (resultado idéntico) y solo la exportación las lee en la base",
    eligBefore.status === 200 && eligBefore.body.eligibilityStatus === "not_eligible" && strip(eligBefore.body) === strip(eligAfter.body) && JSON.stringify(readers) === '["app_caregiver_export_my_data"]', [eligBefore.status, strip(eligBefore.body), readers]);
  const agencySees = await asUser<{ c: string }>(agencyAdmin.id, `SELECT (SELECT count(*) FROM caregiver_preferences) + (SELECT count(*) FROM worker_professional_profiles) c`, [], agency);
  check("P5. Privadas: la administración de la agencia de Ana no ve sus preferencias ni su perfil", agencySees.rows[0].c === "0", agencySees.rows[0]);

  // ---------------------------------------------------------------------------------- 5. Teléfono (P4)
  const base = { displayName: "Ana Ficticia", residenceMunicipality: "Caguas", headlineRole: null, experienceBand: "3_A_5", languages: ["es"], bio: null };
  const ph = await call("PUT", "/me/professional-profile", tAna, { ...base, contactPhone: "(787) 555-0101" });
  const phBea = await call("PUT", "/me/professional-profile", tBea, { displayName: "Bea Ficticia", residenceMunicipality: "Caguas", headlineRole: null, experienceBand: null, languages: [], bio: null, contactPhone: "(787) 555-0101" });
  const phBad = await call("PUT", "/me/professional-profile", tAna, { ...base, contactPhone: "llámame" });
  const phKeep = await call("PUT", "/me/professional-profile", tAna, base);
  const usersPhone = (await q<{ phone: string | null }>(`SELECT phone FROM users WHERE id = $1`, [ana.id])).rows[0].phone;
  check("T1. Teléfono opcional y no único (dos cuidadoras con el mismo número), formato validado, se conserva si no se envía y users.phone no cambia",
    ph.status === 200 && ph.body.contactPhone === "(787) 555-0101" && phBea.status === 200 && phBad.status === 400 && phKeep.body.contactPhone === "(787) 555-0101" && usersPhone === null,
    [ph.status, phBea.status, phBad.status, phKeep.body.contactPhone, usersPhone]);
  const workerApi = await call("GET", `/organizations/${agency}/workers/${anaOwm}`, tAdmin);
  const rosterApi = await call("GET", `/organizations/${agency}/workers`, tAdmin);
  check("T2. Privado: ni la ficha de la cuidadora ni la lista de personal de la agencia contienen el teléfono del perfil",
    !JSON.stringify(workerApi.body).includes("555-0101") && !JSON.stringify(rosterApi.body).includes("555-0101"), [workerApi.status, rosterApi.status]);
  const rmPh = await call("PUT", "/me/professional-profile", tBea, { displayName: "Bea Ficticia", residenceMunicipality: "Caguas", headlineRole: null, experienceBand: null, languages: [], bio: null, contactPhone: null });
  check("T3. La cuidadora puede borrar su teléfono (null)", rmPh.status === 200 && rmPh.body.contactPhone === null, rmPh.body.contactPhone);

  // ---------------------------------------------------------------------------------- 6. Exportación (P5)
  const cpr = (await q<{ id: string }>(`SELECT id FROM credential_types WHERE code='CPR'`)).rows[0].id;
  const cred = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, expires_at) VALUES ($1,$2,'Emisor Ficticio','2030-01-01') RETURNING id`, [anaW, cpr])).rows[0].id;
  const fileSha = "ab".repeat(32);
  const file = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_files (credential_id, worker_id, version, storage_key, content_type, original_filename, size_bytes, sha256, status, activated_at)
    VALUES ($1,$2,1,$3,'application/pdf','cpr.pdf',1000,$4,'active',now()) RETURNING id`, [cred, anaW, `wallet/${anaW}/${cred}/${randomUUID()}`, fileSha])).rows[0].id;
  const grant = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_grants (worker_id, credential_id, organization_id, scope, consent_version, granted_by_user_id) VALUES ($1,$2,$3,'DOCUMENT','2026-12-borrador',$4) RETURNING id`, [anaW, cred, agency, ana.id])).rows[0].id;
  await q(`INSERT INTO caregiver_wallet_events (worker_id, actor_user_id, event, credential_id, organization_id, actor_role, actor_name, detail) VALUES ($1,$2,'ORG_DOWNLOADED',$3,$4,'ORGANIZATION_ADMIN','Lcda. Personal Ficticio Secreto','{}')`, [anaW, agencyAdmin.id, cred, agency]);
  await q(`INSERT INTO caregiver_wallet_org_verifications (organization_id, worker_id, grant_id, credential_id, credential_type_id, decision, org_notes, verified_by_user_id, verified_by_role, verified_by_name, snap_file_id, snap_file_version, snap_file_sha256)
    VALUES ($1,$2,$3,$4,$5,'approved','NOTA INTERNA SECRETA DE LA AGENCIA',$6,'ORGANIZATION_ADMIN','Lcda. Personal Ficticio Secreto',$7,1,$8)`, [agency, anaW, grant, cred, cpr, agencyAdmin.id, file, fileSha]);
  const exp = await realFetch(`${base0}/me/professional-profile/export`, { headers: { Authorization: `Bearer ${tAna}` } });
  const expText = await exp.text();
  let expJson: Json = {}; try { expJson = JSON.parse(expText); } catch { /* */ }
  const pwHash = (await q<{ h: string }>(`SELECT password_hash h FROM users WHERE id=$1`, [ana.id])).rows[0].h;
  check("X1. La exportación descarga JSON (adjunto, sin caché) con cuenta, perfil, experiencia, preferencias, disponibilidad, cartera, consentimientos y revisiones",
    exp.status === 200 && /attachment/.test(exp.headers.get("content-disposition") ?? "") && exp.headers.get("cache-control") === "no-store"
      && expJson.account?.email === ana.email && expJson.professionalProfile?.contactPhone === "(787) 555-0101"
      && JSON.stringify(expJson.preferences?.careSettings) === '["DOMICILIO","CENTRO_DIURNO"]' && expJson.walletCredentials?.length === 1
      && expJson.walletSharing?.[0]?.organization === `Agencia Ficticia ${tag}` && expJson.documentReviews?.[0]?.decision === "approved", Object.keys(expJson));
  const forbidden = ["NOTA INTERNA SECRETA", "Personal Ficticio Secreto", "wallet/", fileSha, pwHash, agencyAdmin.id, agencyAdmin.email, bea.email, "Bea Ficticia", "storage", "token"];
  const leaks = forbidden.filter((f) => expText.includes(f));
  check("X2. Sin datos de terceros ni secretos: ni notas internas, ni nombre o id del personal, ni claves de almacenamiento, hashes, contraseña, tokens u otra cuidadora",
    leaks.length === 0, leaks);
  const audit = Number((await q<{ c: string }>(`SELECT count(*) c FROM audit_log WHERE action='CAREGIVER_DATA_EXPORTED' AND actor_user_id=$1`, [ana.id])).rows[0].c);
  const noProfile = await call("GET", "/me/professional-profile/export", tCris);
  const admExp = await call("GET", "/me/professional-profile/export", tAdmin);
  const anon = await call("GET", "/me/professional-profile/export", "");
  check("X3. Queda auditada; sin perfil 404; la administración no exporta nada de nadie (404) y sin sesión 401",
    audit === 1 && noProfile.status === 404 && admExp.status === 404 && anon.status === 401, [audit, noProfile.status, admExp.status, anon.status]);
  const burst: number[] = [];
  for (let i = 0; i < 5; i++) burst.push((await call("GET", "/me/professional-profile/export", tAna)).status);
  check("X4. Límite: 5 exportaciones por hora y persona; la sexta responde 429 (sin afectar a otras personas)",
    burst.slice(0, 4).every((s) => s === 200) && burst[4] === 429 && (await call("GET", "/me/professional-profile/export", tBea)).status === 200, burst);

  // ---------------------------------------------------------------------------------- 7. Purga
  await q(`INSERT INTO caregiver_signup_requests (email, kind, token_hash, expires_at, created_at) VALUES
     ('vieja-${tag}@example.invalid','NEW_ACCOUNT',$1, now() - interval '40 hours', now() - interval '64 hours'),
     ('usada-${tag}@example.invalid','NEW_ACCOUNT',$2, now() + interval '1 hour', now() - interval '30 hours')`, [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")]);
  await q(`UPDATE caregiver_signup_requests SET used_at = now() - interval '29 hours' WHERE email = 'usada-${tag}@example.invalid'`);
  await q(`INSERT INTO caregiver_signup_requests (email, kind, created_at) VALUES ('existe-${tag}@example.invalid','EXISTING_ACCOUNT', now() - interval '30 hours')`);
  await q(`INSERT INTO caregiver_signup_requests (email, kind, token_hash, expires_at) VALUES ('reciente-${tag}@example.invalid','NEW_ACCOUNT',$1, now() + interval '24 hours')`, [randomBytes(32).toString("hex")]);
  const beforeP = await requests();
  const purged = Number((await rt.query<{ n: number }>(`SELECT public.app_caregiver_signup_purge() AS n`)).rows[0].n);
  const left = (await q<{ email: string }>(`SELECT email FROM caregiver_signup_requests`)).rows.map((r) => r.email);
  const { startSignupPurgeWorker } = await import("../src/modules/caregiverProfile/signupPurgeJob.js");
  const stop = startSignupPurgeWorker();
  check("U1. La purga borra las solicitudes vencidas, usadas o «ya tienes cuenta» de más de 24 h y conserva las recientes; la tarea está apagada por defecto",
    purged === 3 && beforeP - purged === left.length && left.includes(`reciente-${tag}@example.invalid`) && !left.some((e) => e.startsWith("vieja-") || e.startsWith("usada-") || e.startsWith("existe-"))
      && env.CAREGIVER_SIGNUP_PURGE_JOB === "off", { purged, left: left.length });
  stop();

  // ---------------------------------------------------------------------------------- 8. Control negativo
  const fnDef = (await q<{ d: string }>(`SELECT pg_get_functiondef('public.app_caregiver_profile_create_existing(text,text,text)'::regprocedure) d`)).rows[0].d;
  const tryCris = async () => { const r = await create(tCris); const n = Number((await q<{ c: string }>(`SELECT count(*) c FROM worker_professional_profiles WHERE worker_id=$1`, [crisW])).rows[0].c); return { status: r.status, n }; };
  const honest = await tryCris();
  await q(fnDef.replace("IF NOT public.app_platform_feature_enabled('CAREGIVER_PROFILE_EXISTING') THEN", "IF false THEN"));
  const sabotaged = await tryCris();
  await q(fnDef);
  await q(`DELETE FROM caregiver_preferences WHERE worker_id=$1`, [crisW]);
  await q(`DELETE FROM worker_professional_profiles WHERE worker_id=$1`, [crisW]);
  const restored = await tryCris();
  check("Z1. Control negativo: si la función ignora su interruptor, una cuidadora crea perfil con todo apagado (la prueba lo detecta); restaurada, vuelve a 404",
    honest.status === 404 && honest.n === 0 && sabotaged.status === 201 && sabotaged.n === 1 && restored.status === 404 && restored.n === 0, { honest, sabotaged, restored });

  // ---------------------------------------------------------------------------------- 9. Higiene
  const finalSw = (await q<{ enabled: boolean }>(`SELECT enabled FROM platform_feature_switches`)).rows;
  check("H1. Al terminar, todos los interruptores siguen apagados", finalSw.every((s) => !s.enabled), finalSw);
  check("H2. Ningún 500 en todo el recorrido", errors500.length === 0, errors500);
  const leakLogs = logged.filter((l) => l.includes("555-0101") || l.includes(ana.email) || l.includes("NOTA INTERNA") || /token=[0-9a-f]{64}/.test(l));
  check("H3. Los logs no contienen teléfonos, correos, notas internas ni tokens", leakLogs.length === 0, leakLogs.slice(0, 3));

  console.log = origLog; console.error = origErr; console.warn = origWarn;
  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail.slice(0, 700)}`}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\nCAREGIVER_PROFILE_194 ${passed}/${results.length}`);
  if (passed !== results.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
