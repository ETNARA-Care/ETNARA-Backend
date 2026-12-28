/**
 * 214 · ETNARA Network N5B: avisos de identidad por vencer (A5), paginación de ofertas y reportes (A6), motivos por
 * categoría con nota limitada, nombres en motivos sin falsos positivos y auditoría coherente al paginar. 15-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable. Comprueba permisos, privacidad de quien reporta, la fase 2 intacta,
 * idempotencia y zona horaria de Puerto Rico de los avisos, paginación estable y completa, detección de filas tardías,
 * concurrencia, y reversión/reaplicación conservando la evidencia y los avisos ya enviados.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyNetworkN5B214.ts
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
  const own = `etnara_p214_${randomBytes(4).toString("hex")}`;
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
  const email = (k: string) => `p214-${k}-${tag}@example.invalid`;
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
  const R = "Revisión administrativa de prueba (N5B)";
  const { readFileSync } = await import("node:fs");
  const dump = (x: unknown) => JSON.stringify(x);
  const reporterIds = cgs.map((c) => c.id), reporterEmails = cgs.map((c) => c.email);
  const leaks: string[] = [];
  const watch = (label: string, body: unknown) => { const s = dump(body); for (const v of [...reporterIds, ...reporterEmails]) if (s.includes(v)) leaks.push(label); };

  // --- B0 · permisos ---------------------------------------------------------------------------------------------------
  const can = async (sig: string) => (await q<{ ok: boolean }>(`SELECT has_function_privilege('app_runtime', $1, 'EXECUTE') ok`, [sig])).rows[0].ok;
  const pub = ["public.app_platform_network_offer_action_v3(uuid,text,text,text)", "public.app_platform_network_review_report_v3(uuid,text,text,text)",
    "public.app_platform_network_set_settings_v3(integer,integer,integer,text,text,timestamptz)", "public.app_platform_network_offers_page(uuid,text,timestamptz,uuid,integer)",
    "public.app_platform_network_reports_page(text,uuid,uuid,timestamptz,uuid,integer)", "public.app_network_identity_expiry_tick()",
    "public.app_platform_network_identity_expiring(integer)",
    "public.app_platform_network_audit_v2(uuid,uuid,text[],timestamptz,timestamptz,timestamptz,timestamptz,integer,text,integer)",
    "public.app_platform_network_audit_count(uuid,uuid,text[],timestamptz,timestamptz,timestamptz,timestamptz,integer,text)"];
  const internal = ["public.app_network_identity_expiry_tick_at(timestamptz)", "public.app_network_audit_rows(uuid,uuid,text[],timestamptz)",
    "public.app_network_reason_proper_name(text)", "public.app_network_admin_reason(text,uuid,uuid)",
    "public.app_platform_network_offer_action(uuid,text,text)", "public.app_platform_network_review_report(uuid,text)",
    "public.app_platform_network_review_report_legacy(uuid,text)", "public.app_platform_network_set_settings_legacy(integer,integer,integer)"];
  const pubOk = await Promise.all(pub.map(can)), intOk = await Promise.all(internal.map(can));
  const tableGrants = (await q(`SELECT 1 FROM information_schema.role_table_grants WHERE grantee IN ('app_runtime','PUBLIC') AND table_name = 'network_identity_expiry_alerts'`)).rowCount;
  const secdef = (await q<{ n: string }>(`SELECT count(*) n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname='public'
      AND p.proname IN ('app_platform_network_offer_action_v3','app_platform_network_review_report_v3','app_platform_network_set_settings_v3','app_platform_network_offers_page',
        'app_platform_network_reports_page','app_network_identity_expiry_tick','app_network_identity_expiry_tick_at','app_platform_network_identity_expiring',
        'app_network_audit_rows','app_platform_network_audit_v2','app_platform_network_audit_count','app_network_admin_reason')
      AND p.prosecdef AND 'search_path=pg_catalog, public' = ANY (p.proconfig)`)).rows[0].n;
  const rls = (await q<{ r: boolean; f: boolean }>(`SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid = 'public.network_identity_expiry_alerts'::regclass`)).rows[0];
  const rtTable = await err(() => rt.query(`SELECT * FROM network_identity_expiry_alerts`));
  const rtTick = await err(() => asUser(central.id, `SELECT app_network_identity_expiry_tick_at(now())`, [], "", true));
  const rtDirect = await err(() => asUser(central.id, `SELECT app_platform_network_offer_action($1,'PAUSE',$2)`, [randomUUID(), R], "", true));
  check("B0. Permisos: app_runtime solo ejecuta las funciones públicas de N5B; nada interno, ninguna tabla; SECURITY DEFINER con search_path fijo; RLS forzada; la fase 2 sigue cerrada",
    pubOk.every(Boolean) && !intOk.some(Boolean) && tableGrants === 0 && secdef === "12" && rls.r && rls.f
      && rtTable.includes("permission denied") && rtTick.includes("permission denied") && rtDirect.includes("permission denied"),
    { pubOk, intOk, tableGrants, secdef, rls, rtTable, rtTick, rtDirect });
  const caps = (await call("GET", "/platform/network/settings", tC)).body.capabilities;
  check("B0b. Capacidades de N5B anunciadas (y las de N5A)", caps?.reasonCodes && caps?.pagedLists && caps?.identityExpiring && caps?.auditAsOf && caps?.auditV2 && caps?.reasonRequired, caps);

  // --- B1 · motivos por categoría ----------------------------------------------------------------------------------------
  const rosa = await caregiver("rosa", "Rosa Mercado"); const zul = await caregiver("zul", "Zuleika Lejana");
  const ort = await caregiver("ort", "Ana Ortiz"); const nun = await caregiver("nun", "Ángel Núñez");
  const o1 = await publish(A, tA, { title: "Oferta de categorías" });
  const n0 = await nDec();
  const bad1 = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "RESUME", reasonCode: "PAGO_ENGANOSO" });
  const bad2 = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "OTRO" });
  const bad3 = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "OTRO", reasonNote: "x".repeat(201) });
  const bad4 = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "PAGO_ENGANOSO", reason: R });
  const bad5 = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "PAGO_ENGANOSO", reasonNote: "Llamar al 787-555-0199 para más datos" });
  const bad6 = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "OTRO", reasonNote: "Hablé con Zuleika sobre la oferta" });
  const bad7 = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "NO_EXISTE" });
  const st1 = (await st(o1)).status;
  check("B1a. Categoría no admitida para la acción, OTRO sin nota, nota de más de 200, motivo y categoría juntos, nota con teléfono o nombre: rechazo sin registro ni cambio",
    bad1.status === 400 && bad1.body.error === "NETWORK_REASON_CODE_INVALID" && bad2.body.error === "REASON_REQUIRED" && bad3.body.error === "REASON_REQUIRED"
      && bad4.body.error === "REASON_REQUIRED" && bad5.status === 422 && bad6.status === 422 && bad6.body.category === "NAME" && bad6.body.word === "Zuleika"
      && bad7.body.error === "NETWORK_REASON_CODE_INVALID" && (await nDec()) === n0 && st1 === "PUBLISHED",
    [bad1.body, bad2.body, bad3.body, bad4.body, bad5.body, bad6.body, bad7.body, st1]);
  const okP = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "PAGO_ENGANOSO" });
  const okR = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "RESUME", reasonCode: "OTRO", reasonNote: "La organización envió aclaraciones por escrito" });
  const lastTwo = (await decisions()).slice(-2);
  check("B1b. Con categoría (y nota) la decisión se ejecuta y queda registrada con el texto de la categoría",
    okP.status === 200 && okR.status === 200 && lastTwo[0].reason === "Pago o condiciones engañosas"
      && lastTwo[1].reason === "Otro motivo. La organización envió aclaraciones por escrito" && lastTwo.every((d) => !d.reason_missing),
    [okP.body, okR.body, lastTwo.map((d) => d.reason)]);
  const o2 = await publish(A, tA, { title: "Oferta con reportes por categoría" });
  for (const i of [0, 1]) await call("POST", `/me/network/offers/${o2}/flags`, tCg[i], { reason: "PAY_MISLEADING" });
  const rp = (await call("GET", `/platform/network/flags?status=PENDING&offerId=${o2}`, tC)).body.items as Json[];
  const rvBad = await call("POST", `/platform/network/flags/${rp[0].id}/review`, tC, { decision: "DISMISSED", reasonCode: "PAGO_ENGANOSO" });
  const rvOk = await call("POST", `/platform/network/flags/${rp[0].id}/review`, tC, { decision: "DISMISSED", reasonCode: "SIN_EVIDENCIA" });
  const s0 = (await call("GET", "/platform/network/settings", tC)).body.settings;
  const setNoVer = await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 40, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reasonCode: "AJUSTE_OPERATIVO" });
  const setOk = await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 40, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reasonCode: "AJUSTE_OPERATIVO", expectedUpdatedAt: s0.updatedAt });
  check("B1c. Reportes y límites con categoría: categoría ajena rechazada; con categoría válida se registran; límites siguen exigiendo la versión",
    rvBad.body.error === "NETWORK_REASON_CODE_INVALID" && rvOk.status === 200 && setNoVer.body.error === "SETTINGS_VERSION_REQUIRED" && setOk.status === 200
      && (await decisions()).slice(-2).map((d) => d.reason).join("|") === "Sin evidencia suficiente tras revisar|Ajuste operativo de los límites",
    [rvBad.body, rvOk.body, setNoVer.body, setOk.status]);

  // --- B2 · nombres sin falsos positivos, sin delatar a quien reporta ---------------------------------------------------
  const o3 = await publish(A, tA, { title: "Oferta de nombres" });
  const fp1 = await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: "PAUSE", reason: "Retirada del mercado por pago engañoso" });
  const fp2 = await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: "RESUME", reason: "Revisado: en el mercado laboral no hay problema" });
  // Cierre de N5B (condición 1): la respuesta NO depende de quién está registrado (cuidadoras ni residentes).
  const o3b = await publish(A, tA, { title: "Oferta de nombres (2)" });
  await q(`INSERT INTO care_recipients (organization_id, first_name, last_name) VALUES ($1, 'Carmen', 'Residenta')`, [A]);
  const probe = async (reason: string) => call("POST", `/platform/network/offers/${o3b}/action`, tC, { action: "PAUSE", reason });
  const strict = [await probe("Hablé con Zuleika sobre el pago"), await probe("Hablé con Xiomarelys sobre el pago"),       // registrada / inventada
                  await probe("Lo dijo Carmen Residenta por escrito"), await probe("Lo dijo Carmen Inventada por escrito"),  // residente / inventada
                  await probe("Lo dijo Juan por escrito")];
  const v3note = await call("POST", `/platform/network/offers/${o3b}/action`, tC, { action: "PAUSE", reasonCode: "OTRO", reasonNote: "Llamó Zuleika para aclarar" });
  const stillPub = (await st(o3b)).status;
  const nm1 = await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: "PAUSE", reason: "Hablé con Rosa y confirmó el pago" });
  const nm2 = await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: "PAUSE", reason: "Hablé con rosa mercado y confirmó el pago" });
  // Quien reportó (cgs[0] y cgs[1], «ana/bea Ficticia») frente a una cuidadora ajena: misma respuesta (solo cambia la palabra).
  for (const i of [2]) await call("POST", `/me/network/offers/${o3}/flags`, tCg[i], { reason: "OTHER" });
  const rep3 = (await call("GET", `/platform/network/flags?status=PENDING&offerId=${o3}`, tC)).body.items as Json[];
  const nmReporter = await call("POST", `/platform/network/flags/${rep3[0].id}/review`, tC, { decision: "DISMISSED", reason: "Consulté con Cora Ficticia el caso" });
  const nmOther = await call("POST", `/platform/network/flags/${rep3[0].id}/review`, tC, { decision: "DISMISSED", reason: "Consulté con Zuleika Lejana el caso" });
  const shape = (r: { status: number; body: Json }) => `${r.status}:${r.body.error}:${r.body.category}`;
  check("B2b. Sin oráculo del registro: un nombre registrado (cuidadora o residente) y uno inventado reciben exactamente la misma respuesta (NAME con la palabra escrita); la nota de _v3 también se filtra; nada cambia",
    strict.every((r) => shape(r) === "422:NETWORK_REASON_NOT_ALLOWED:NAME") && shape(strict[0]) === shape(strict[1]) && shape(strict[2]) === shape(strict[3])
      && strict[0].body.word === "Zuleika" && strict[1].body.word === "Xiomarelys" && strict[4].body.word === "Juan"
      && v3note.status === 422 && v3note.body.category === "NAME" && stillPub === "PUBLISHED",
    [...strict.map((r) => r.body), v3note.body, stillPub]);
  const lowerReg = await call("POST", `/platform/network/offers/${o3b}/action`, tC, { action: "PAUSE", reason: "Revisado: según zuleika el pago era otro" });
  const o3c = await publish(A, tA, { title: "Oferta de nombres (3)" });
  const lowerInv = await call("POST", `/platform/network/offers/${o3c}/action`, tC, { action: "PAUSE", reason: "Revisado: según xiomarelys el pago era otro" });
  const okPlaces = await call("POST", `/platform/network/offers/${o3c}/action`, tC, { action: "RESUME", reason: "Revisado en Diciembre: oferta en San Juan sin problemas" });
  check("B2c. En minúscula, un nombre registrado y uno inventado también reciben la misma respuesta (límite documentado: ambos pasan); municipios y meses en mayúscula pasan",
    lowerReg.status === 200 && lowerInv.status === 200 && okPlaces.status === 200, [lowerReg.body, lowerInv.body, okPlaces.body]);
  void ort; void nun; void rosa;
  check("B2. «mercado» no se rechaza; «Rosa» a media frase sí; en minúscula pasa (regla fija); nombrar a quien reportó y a una ajena da la misma respuesta",
    fp1.status === 200 && fp2.status === 200 && nm1.status === 422 && nm1.body.word === "Rosa" && nm2.status === 200
      && nmReporter.status === 422 && nmOther.status === 422 && nmReporter.body.category === "NAME" && nmOther.body.category === "NAME"
      && Object.keys(nmReporter.body).sort().join() === Object.keys(nmOther.body).sort().join(),
    [fp1.body, fp2.body, nm1.body, nm2.body, nmReporter.body, nmOther.body]);
  void rosa; void zul;

  const oMix = await publish(A, tA, { title: "Oferta para la transacción mixta" });
  // --- B3 · fase 2 intacta ---------------------------------------------------------------------------------------------
  const mix = new pg.Client({ connectionString: adminUrl }); await mix.connect();
  let mixed = "OK";
  try {
    await mix.query("BEGIN");
    await mix.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','true',true)`, [central.id]);
    await mix.query(`SELECT app_platform_network_offer_action($1,'PAUSE','Pausa sin auditoría de prueba'), app_platform_network_offer_action_v3($2,'PAUSE','PAGO_ENGANOSO',NULL)`, [oMix, o1]);
    await mix.query("COMMIT");
  } catch (e) { mixed = (e as Error).message; await mix.query("ROLLBACK").catch(() => undefined); } finally { await mix.end(); }
  check("B3. Fase 2 intacta: una decisión de 198 sin auditar junto a una _v3 auditada de otra oferta se deshace entera",
    mixed.includes("NETWORK_AUDIT_REQUIRED") && (await st(o1)).status === "PUBLISHED", [mixed, (await st(o1)).status]);

  // --- B4 · A5 avisos de identidad (fecha de Puerto Rico, idempotentes) --------------------------------------------------
  const C = await org(`Agencia Vencimiento ${tag}`); const adminC = await user("adminc"); await member(adminC, C, ["ORGANIZATION_ADMIN"]);
  const D = await org(`Agencia Siete Días ${tag}`); const adminD = await user("admind"); await member(adminD, D, ["ORGANIZATION_ADMIN"]);
  const E = await org(`Agencia Revocada ${tag}`);
  const centralOld = await user("centralold"); await q(`INSERT INTO platform_admins (user_id, revoked_at) VALUES ($1, now())`, [centralOld.id]);
  for (const x of [C, D, E]) {
    await call("PUT", `/platform/organizations/${x}/products`, tC, { care: true, network: true, reason: "Agencia de prueba con Network" });
    await call("POST", `/platform/organizations/${x}/network-identity`, tC, { evidence });
  }
  const vid = async (x: string) => (await q<{ id: string }>(`SELECT id FROM organization_identity_verifications WHERE organization_id = $1 AND revoked_at IS NULL`, [x])).rows[0].id;
  const vC = await vid(C), vD = await vid(D), vE = await vid(E);
  await q(`UPDATE organization_identity_verifications SET expires_on = '2027-02-10' WHERE id = $1`, [vC]);
  await q(`UPDATE organization_identity_verifications SET expires_on = '2027-01-14' WHERE id = $1`, [vD]); // a 3 días del 11 de enero
  await q(`UPDATE organization_identity_verifications SET expires_on = '2027-02-10' WHERE id = $1`, [vE]);
  await call("POST", `/platform/organizations/${E}/network-identity/revoke`, tC, { reason: "Revocación de prueba para avisos" });
  const tickAt = async (iso: string) => (await q<{ o: Json }>(`SELECT app_network_identity_expiry_tick_at($1::timestamptz) o`, [iso])).rows[0].o;
  const alerts = async (v: string, audience = "CENTRAL") => (await q<{ threshold: string; pr_date: string }>(`SELECT threshold, to_char(pr_date,'YYYY-MM-DD') pr_date FROM network_identity_expiry_alerts WHERE verification_id = $1 AND audience = $2 ORDER BY created_at, threshold`, [v, audience])).rows;
  const notif = async (o: string, type: string) => Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE organization_id = $1 AND notification_type = $2`, [o, type])).rows[0].n);
  const notifUser = async (u: string) => Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE user_id = $1 AND notification_type LIKE 'NETWORK_IDENTITY_%_CENTRAL'`, [u])).rows[0].n);
  const t0 = await tickAt("2027-01-11T03:59:00Z"); // 10-ene 23:59 en Puerto Rico: faltan 31 días para C
  const aC0 = await alerts(vC);
  const t1 = await tickAt("2027-01-11T04:00:00Z"); // 11-ene 00:00 en Puerto Rico: faltan 30
  const aC1 = await alerts(vC);
  check("B4a. Zona horaria de Puerto Rico: a las 23:59 del día 31 no hay aviso (aunque en UTC ya sea el día 30); a las 00:00 del día 30, sí (D30)",
    aC0.length === 0 && aC1.length === 1 && aC1[0].threshold === "D30" && aC1[0].pr_date === "2027-01-11", [t0, t1, aC0, aC1]);
  const aD = await alerts(vD);
  check("B4b. Sin avisos atrasados: una verificación a 3 días recibe solo el de 7 días (no el de 30); la organización recibe el recordatorio",
    aD.length === 1 && aD[0].threshold === "D7" && (await alerts(vD, "ORGANIZATION")).length === 1 && (await notif(D, "NETWORK_IDENTITY_EXPIRING")) === 1, aD);
  const before = { c: await notif(C, "NETWORK_IDENTITY_EXPIRING_CENTRAL"), d: await notif(D, "NETWORK_IDENTITY_EXPIRING_CENTRAL") };
  await tickAt("2027-01-11T04:00:00Z"); await tickAt("2027-01-12T15:00:00Z");
  // Dos tareas a la vez, cada una en su conexión.
  const par = async () => { const c = new pg.Client({ connectionString: adminUrl }); await c.connect(); try { return (await c.query(`SELECT app_network_identity_expiry_tick_at('2027-02-03T12:00:00Z'::timestamptz) o`)).rows[0].o; } finally { await c.end(); } };
  const [pA, pB] = await Promise.all([par(), par()]);
  const aC2 = await alerts(vC);
  check("B4c. Idempotente: repetir la tarea no duplica; dos tareas simultáneas mandan el aviso de 7 días una sola vez",
    (await notif(C, "NETWORK_IDENTITY_EXPIRING_CENTRAL")) === before.c + 2 && (await notif(D, "NETWORK_IDENTITY_EXPIRING_CENTRAL")) === before.d
      // En ese instante también vence D (14-ene): su EXPIRED sale una sola vez, igual que el D7 de C.
      && aC2.map((a) => a.threshold).join() === "D30,D7" && (await alerts(vD)).map((a) => a.threshold).join() === "D7,EXPIRED"
      && Number(pA.identityAlertsCentral) + Number(pB.identityAlertsCentral) === 2 && (Number(pA.identityAlertsCentral) === 0 || Number(pB.identityAlertsCentral) === 0),
    [before, pA, pB, aC2]);
  await tickAt("2027-02-11T03:59:00Z"); const aC3 = await alerts(vC); // 10-feb 23:59 PR: vence ese día (aún vigente)
  await tickAt("2027-02-11T04:00:00Z"); const aC4 = await alerts(vC); // 11-feb PR: vencida
  check("B4d. Vencida: el aviso EXPIRED llega al empezar el día siguiente en Puerto Rico, no antes; la revocada no recibe ninguno",
    aC3.length === 2 && aC4.length === 3 && aC4[2].threshold === "EXPIRED" && (await alerts(vE)).length === 0
      && (await notif(C, "NETWORK_IDENTITY_EXPIRED_CENTRAL")) === 2, [aC3, aC4]);
  check("B4e. Los avisos de Central van a cada administración de plataforma activa (dos), nunca a una revocada",
    (await notifUser(central.id)) >= 3 && (await notifUser(central2.id)) >= 3 && (await notifUser(centralOld.id)) === 0, [await notifUser(central.id), await notifUser(centralOld.id)]);
  // Cierre de N5B (condición 2): sin ninguna administración de Central activa, la organización recibe igual su aviso de 7 días;
  // Central lo recibe en la primera corrida con alguien activo. Y el de 30 días a la organización (198) llega una sola vez.
  const G = await org(`Agencia Sin Central ${tag}`); const adminG = await user("adming"); await member(adminG, G, ["ORGANIZATION_ADMIN"]);
  await call("PUT", `/platform/organizations/${G}/products`, tC, { care: true, network: true, reason: "Agencia de prueba con Network" });
  await call("POST", `/platform/organizations/${G}/network-identity`, tC, { evidence });
  const vG = await vid(G); await q(`UPDATE organization_identity_verifications SET expires_on = '2027-03-20' WHERE id = $1`, [vG]);
  await q(`UPDATE platform_admins SET revoked_at = now() WHERE revoked_at IS NULL AND user_id = ANY($1::uuid[])`, [[central.id, central2.id]]);
  const tNo = await tickAt("2027-03-15T12:00:00Z");
  const orgG1 = await notif(G, "NETWORK_IDENTITY_EXPIRING"), cenG1 = await notif(G, "NETWORK_IDENTITY_EXPIRING_CENTRAL");
  await q(`UPDATE platform_admins SET revoked_at = NULL WHERE user_id = ANY($1::uuid[])`, [[central.id, central2.id]]);
  await tickAt("2027-03-16T12:00:00Z");
  const orgG2 = await notif(G, "NETWORK_IDENTITY_EXPIRING"), cenG2 = await notif(G, "NETWORK_IDENTITY_EXPIRING_CENTRAL");
  const H = await org(`Agencia Treinta Días ${tag}`); const adminH = await user("adminh"); await member(adminH, H, ["ORGANIZATION_ADMIN"]);
  await call("PUT", `/platform/organizations/${H}/products`, tC, { care: true, network: true, reason: "Agencia de prueba con Network" });
  await call("POST", `/platform/organizations/${H}/network-identity`, tC, { evidence });
  await q(`UPDATE organization_identity_verifications SET expires_on = (now() AT TIME ZONE 'America/Puerto_Rico')::date + 20 WHERE organization_id = $1 AND revoked_at IS NULL`, [H]);
  await asUser(central.id, `SELECT app_network_tick()`, [], "", false); await asUser(central.id, `SELECT app_network_tick()`, [], "", false);
  const orgH30 = await notif(H, "NETWORK_IDENTITY_EXPIRING");
  const listH = (await call("GET", "/platform/network/identity-expiring?days=30", tC)).body.items.find((x: Json) => x.organizationId === H);
  check("B4i. Organizaciones: aviso de 30 días (198) una sola vez y de 7 días aunque no haya nadie activo en Central; Central lo recibe al volver a haber alguien; la lista muestra los de la organización",
    tNo.noCentralAdmin === 1 && orgG1 === 1 && cenG1 === 0 && orgG2 === 1 && cenG2 === 2 && orgH30 === 1 && Array.isArray(listH?.orgAlerts) && listH.orgAlerts.join() === "D30",
    { tNo, orgG1, cenG1, orgG2, cenG2, orgH30, listH });
  // Renovación: ciclo nuevo.
  await call("POST", `/platform/organizations/${C}/network-identity`, tC, { evidence });
  const vC2 = await vid(C); await q(`UPDATE organization_identity_verifications SET expires_on = '2027-03-01' WHERE id = $1`, [vC2]);
  await tickAt("2027-02-12T12:00:00Z");
  check("B4f. Renovación: la verificación nueva empieza su propio ciclo (D30) y la reemplazada no recibe más", (await alerts(vC2)).map((a) => a.threshold).join() === "D30" && (await alerts(vC)).length === 3, await alerts(vC2));
  await setSwitch("SHIFT_BOARD", false);
  const off = (await asUser(central.id, `SELECT app_network_identity_expiry_tick() o`, [], "", false)).rows[0].o;
  await setSwitch("SHIFT_BOARD", true);
  const on = (await asUser(central.id, `SELECT app_network_identity_expiry_tick() o`, [], "", false)).rows[0].o;
  check("B4g. La tarea pública respeta SHIFT_BOARD (apagado: no hace nada) y app_runtime puede ejecutarla", off.skipped === true && on.skipped === undefined, [off, on]);
  const F = await org(`Agencia Cinco Días ${tag}`);
  await call("PUT", `/platform/organizations/${F}/products`, tC, { care: true, network: true, reason: "Agencia de prueba con Network" });
  await call("POST", `/platform/organizations/${F}/network-identity`, tC, { evidence });
  await q(`UPDATE organization_identity_verifications SET expires_on = (now() AT TIME ZONE 'America/Puerto_Rico')::date + 5 WHERE organization_id = $1 AND revoked_at IS NULL`, [F]);
  const exp = await call("GET", "/platform/network/identity-expiring?days=30", tC);
  const expA = await call("GET", "/platform/network/identity-expiring", tA);
  const fRow = (exp.body.items as Json[]).find((x) => x.organizationId === F);
  check("B4h. Lista de Central: días restantes en fecha de Puerto Rico; solo Central puede leerla",
    exp.status === 200 && fRow?.daysLeft === 5 && Array.isArray(fRow?.alerts) && expA.status === 403, [exp.status, fRow, expA.status]);

  // --- B5 · A6 paginación -----------------------------------------------------------------------------------------------
  const tpl = await publish(B, tB, { title: "Plantilla para ofertas antiguas" });
  // 260 ofertas cerradas antiguas (más que las 200 de la lista anterior), con fechas repetidas para probar el desempate.
  await q(`INSERT INTO network_offers (organization_id, created_by_user_id, status, title, description, role, care_setting, municipality, starts_at, ends_at,
             pay_type, pay_amount_cents, estimated_total_cents, seats, published_at, expires_at, closed_at, closed_reason)
           SELECT o.organization_id, o.created_by_user_id, CASE WHEN g % 3 = 0 THEN 'EXPIRED' ELSE 'CLOSED' END, 'Oferta antigua ' || g, o.description, o.role, o.care_setting,
                  o.municipality, now() - make_interval(days => 400 - (g / 2)), now() - make_interval(days => 400 - (g / 2)) + interval '8 hours', o.pay_type,
                  o.pay_amount_cents, o.estimated_total_cents, 1, now() - make_interval(days => 410 - (g / 2)), now() - make_interval(days => 401 - (g / 2)),
                  CASE WHEN g % 3 = 0 THEN NULL ELSE now() END, CASE WHEN g % 3 = 0 THEN NULL ELSE 'ORGANIZATION' END
             FROM network_offers o, generate_series(1, 260) g WHERE o.id = $1`, [tpl]);
  const oldest = (await q<{ id: string }>(`SELECT id FROM network_offers WHERE status <> 'DRAFT' ORDER BY published_at, id LIMIT 1`)).rows[0].id;
  const pageAllOffers = async (qs: string, limit: number, between?: () => Promise<void>) => {
    const out: Json[] = []; let cursor: string | null = null; let i = 0;
    do {
      const r = await call("GET", `/platform/network/offers?limit=${limit}${qs}${cursor ? `&cursor=${cursor}` : ""}`, tC);
      if (r.status !== 200) throw new Error(`offers ${r.status} ${dump(r.body)}`);
      out.push(...(r.body.items as Json[])); cursor = r.body.nextCursor; if (between && i++ === 1) await between();
    } while (cursor);
    return out;
  };
  const sqlOffers = async (where = "") => (await q<{ id: string }>(`SELECT id FROM network_offers WHERE status <> 'DRAFT' ${where} ORDER BY published_at DESC, id DESC`)).rows.map((r) => r.id);
  const allSql = await sqlOffers();
  const paged = await pageAllOffers("", 17, async () => { await publish(A, tA, { title: "Oferta nueva durante la paginación" }); });
  const ids = paged.map((x) => x.id as string);
  check("B5a. Ofertas paginadas (17 por página): todas, en orden, sin repetir ni saltar, aunque llegue una nueva a mitad; la más antigua incluida",
    allSql.length > 260 && ids.join() === allSql.join() && new Set(ids).size === ids.length && ids.includes(oldest), [allSql.length, ids.length]);
  const pagedClosed = (await pageAllOffers(`&status=CLOSED&organizationId=${B}`, 23)).map((x) => x.id);
  check("B5b. Filtros por estado y organización correctos en todas las páginas",
    pagedClosed.join() === (await sqlOffers(`AND status = 'CLOSED' AND organization_id = '${B}'`)).join() && pagedClosed.length > 150, pagedClosed.length);
  const legacy = await call("GET", "/platform/network/offers", tC);
  const one = await call("GET", `/platform/network/offers/${oldest}`, tC);
  const badCur = await call("GET", `/platform/network/offers?limit=5&cursor=${Buffer.from(dump({ ts: "x", id: oldest })).toString("base64url")}`, tC);
  const notCentral = await call("GET", "/platform/network/offers?limit=5", tA);
  check("B5c. La lista anterior (sin límite) sigue igual (máx. 200); la oferta más antigua se abre por id; cursor inválido 400; solo Central",
    legacy.status === 200 && (legacy.body.items as Json[]).length === 200 && !("nextCursor" in legacy.body) && one.status === 200 && one.body.offer?.id === oldest
      && badCur.status === 400 && notCentral.status === 403, [legacy.body.items?.length, one.status, badCur.status, notCentral.status]);
  // Reportes: 2 por cada una de 90 ofertas antiguas (180), con la misma hora de creación por pares.
  await q(`INSERT INTO network_offer_reports (offer_id, organization_id, reporter_user_id, reason, status, created_at)
           SELECT o.id, o.organization_id, u.id, 'OTHER', 'PENDING', now() - make_interval(hours => (row_number() OVER (ORDER BY o.id))::int)
             FROM (SELECT id, organization_id FROM network_offers WHERE title LIKE 'Oferta antigua %' ORDER BY id LIMIT 90) o
            CROSS JOIN (SELECT id FROM users WHERE id = ANY($1::uuid[])) u`, [[cgs[5].id, cgs[6].id]]);
  const pageAllReports = async (qs: string, limit: number) => {
    const out: Json[] = []; let cursor: string | null = null;
    do {
      const r = await call("GET", `/platform/network/flags?limit=${limit}${qs}${cursor ? `&cursor=${cursor}` : ""}`, tC);
      if (r.status !== 200) throw new Error(`flags ${r.status} ${dump(r.body)}`);
      watch("flags", r.body); out.push(...(r.body.items as Json[])); cursor = r.body.nextCursor;
    } while (cursor);
    return out;
  };
  const sqlReports = async (where = "") => (await q<{ id: string }>(`SELECT id FROM network_offer_reports WHERE true ${where} ORDER BY created_at DESC, id DESC`)).rows.map((r) => r.id);
  const pr = (await pageAllReports("&status=PENDING", 9)).map((x) => x.id);
  const prB = (await pageAllReports(`&organizationId=${B}`, 11)).map((x) => x.id);
  const prOld = (await pageAllReports(`&offerId=${oldest}`, 1)).map((x) => x.id);
  check("B5d. Reportes paginados: completos y en orden con empates de hora; filtros por estado, organización y oferta (también de una oferta antigua)",
    pr.join() === (await sqlReports(`AND status = 'PENDING'`)).join() && pr.length >= 180 && new Set(pr).size === pr.length
      && prB.join() === (await sqlReports(`AND organization_id = '${B}'`)).join()
      && prOld.join() === (await sqlReports(`AND offer_id = '${oldest}'`)).join(), [pr.length, prB.length, prOld.length]);

  await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "INFORMACION_FALSA" });
  const freeResume = await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "RESUME", reason: "Pago o condiciones engañosas. Ya aclarado con la organización" });
  if (freeResume.status !== 200) throw new Error(`freeResume ${dump(freeResume.body)}`);
  // --- B6 · auditoría con «hasta» fijo y detección de filas tardías ----------------------------------------------------
  type Page = { items: Json[]; nextCursor: string | null; asOf: string; countThroughLast: number | null };
  const auditPage = async (qs: string, cursor: string | null, limit: number) => {
    const r = await call("GET", `/platform/network/audit?limit=${limit}${qs}${cursor ? `&cursor=${cursor}` : ""}`, tC);
    if (r.status !== 200) throw new Error(`audit ${r.status} ${dump(r.body)}`);
    watch("audit", r.body); return r.body as Page;
  };
  const auditAll = async (qs: string, limit: number) => { const out: Json[] = []; let c: string | null = null; let lateFlag = false;
    do { const p = await auditPage(qs, c, limit); out.push(...p.items); if (p.countThroughLast !== null && p.countThroughLast !== out.length) lateFlag = true; c = p.nextCursor; } while (c);
    return { out, lateFlag }; };
  const key = (x: Json) => `${x.occurredAt}|${x.src}|${x.key}`;
  const big = await auditAll("", 100), small = await auditAll("", 1);
  check("B6a. Auditoría completa con límite 1 y con 100: mismas filas, sin repetir, y el conteo coincide en cada página",
    big.out.length > 20 && big.out.map(key).join() === small.out.map(key).join() && new Set(big.out.map(key)).size === big.out.length && !big.lateFlag && !small.lateFlag,
    [big.out.length, small.out.length, big.lateFlag, small.lateFlag]);
  const decItems = big.out.filter((x) => x.source === "DECISION");
  check("B6b. Las decisiones con categoría la muestran (reasonCode); las de texto libre no",
    decItems.some((x) => x.reasonCode === "PAGO_ENGANOSO") && decItems.some((x) => x.reasonCode === "OTRO") && decItems.some((x) => x.reasonCode === "SIN_EVIDENCIA")
      && decItems.some((x) => x.reason === "Retirada del mercado por pago engañoso" && x.reasonCode === null)
      // Revisión R2 (M-2): un texto libre que empieza como una categoría no admitida para esa acción no se presenta como tal.
      && decItems.some((x) => x.action === "RESUME" && x.reason?.startsWith("Pago o condiciones engañosas") && x.reasonCode === null),
    decItems.filter((x) => x.reasonCode === null).slice(0, 2));
  // (b) Retención por reportes de HOY a mitad de la navegación: no se cuela detrás de lo ya visto.
  const p1 = await auditPage("&sources=EVENT,DECISION", null, 5);
  const o4 = await publish(A, tA, { title: "Oferta pausada a mitad de la navegación" });
  for (const i of [2, 3, 4]) await call("POST", `/me/network/offers/${o4}/flags`, tCg[i], { reason: "OTHER" });
  const rest: Json[] = []; let cur = p1.nextCursor; let late = false; const seen = [...p1.items];
  while (cur) { const p = await auditPage("&sources=EVENT,DECISION", cur, 50); seen.push(...p.items); rest.push(...p.items); if (p.countThroughLast !== seen.length) late = true; cur = p.nextCursor; }
  const reload = await auditAll("&sources=EVENT,DECISION", 100);
  const o4Seen = seen.filter((x) => x.offerId === o4 && x.dayOnly === true);
  check("B6c. Una retención «solo el día» de hoy que ocurre a mitad de la navegación se incluye por su fecha (al inicio del día) una sola vez, sin duplicados; el resto de lo posterior a asOf no",
    o4Seen.length === 1 && !seen.some((x) => x.offerId === o4 && !x.dayOnly) && new Set(seen.map(key)).size === seen.length && !late
      && reload.out.some((x) => x.offerId === o4 && x.dayOnly === true) && (await st(o4)).status === "PAUSED",
    [seen.length, late, o4Seen.length, reload.out.filter((x) => x.offerId === o4).map((x) => x.kind)]);
  // (a) Transacción larga: fila con hora anterior a asOf que se confirma cuando su página ya pasó → se detecta.
  for (let i = 0; i < 4; i++) await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: i % 2 ? "RESUME" : "PAUSE", reasonCode: i % 2 ? "REVISION_SIN_PROBLEMAS" : "PAGO_ENGANOSO" });
  const longTx = new pg.Client({ connectionString: adminUrl }); await longTx.connect();
  await longTx.query("BEGIN");
  await longTx.query(`INSERT INTO network_events (organization_id, offer_id, event) VALUES ($1, $2, 'OFFER_UPDATED')`, [A, o3]);
  await sleep(30);
  const lp1 = await auditPage(`&organizationId=${A}&sources=EVENT,DECISION`, null, 3);
  await longTx.query("COMMIT"); await longTx.end();
  const lp2 = await auditPage(`&organizationId=${A}&sources=EVENT,DECISION`, lp1.nextCursor, 3);
  check("B6d. Transacción larga: la fila confirmada tarde no se pierde en silencio: el conteo supera lo cargado y la interfaz puede pedir recargar",
    lp1.countThroughLast === 3 && lp2.countThroughLast === 7, [lp1.countThroughLast, lp2.countThroughLast]);
  const oldCursor = Buffer.from(dump({ ts: "2026-12-15T00:00:00.000000Z", src: 4, key: "00000000000000000001" })).toString("base64url");
  const oc = await call("GET", `/platform/network/audit?limit=5&cursor=${oldCursor}`, tC);
  check("B6e. Un cursor de N5A (sin asOf) se rechaza con 400 (la interfaz vuelve a la primera página)", oc.status === 400, oc.body);
  // Revisión R2 (I-1): asOf antiguo o futuro no se acepta (por la ruta ni por la base): no sirve para deducir horas ocultas.
  const forge = (asOf: string) => Buffer.from(dump({ ts: "2030-01-01T00:00:00.000000Z", src: 4, key: "99999999999999999999", asOf })).toString("base64url");
  const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "000Z");
  const fOld = await call("GET", `/platform/network/audit?limit=5&cursor=${forge(iso(Date.now() - 2 * 3600_000))}`, tC);
  const fFut = await call("GET", `/platform/network/audit?limit=5&cursor=${forge(iso(Date.now() + 3600_000))}`, tC);
  const fSql = await err(() => asUser(central.id, `SELECT * FROM app_platform_network_audit_v2(NULL,NULL,NULL,NULL,NULL, now() - interval '2 hours', NULL,NULL,NULL,5)`, [], "", true));
  const dayKeys = reload.out.filter((x) => x.dayOnly).map((x) => x.key as string);
  // Cierre de N5B (condición 3): variar asOf dentro del mismo día no cambia si aparece una retención «solo el día» ocurrida hace segundos.
  const o7 = await publish(A, tA, { title: "Oferta para el oráculo de hora" });
  for (const k of ["or1", "or2", "or3"]) { const c = await caregiver(k, `${k} Ficticia`); const r = await call("POST", `/me/network/offers/${o7}/flags`, await login(c.email), { reason: "OTHER" }); if (r.status >= 300) throw new Error(`flag ${dump(r.body)}`); }
  if ((await st(o7)).status !== "PAUSED") throw new Error(`o7 ${dump(await st(o7))}`);
  const presence = async (minutesAgo: number) => (await asUser(central.id, `SELECT count(*)::int n FROM app_platform_network_audit_v2($1, NULL, ARRAY['EVENT'], NULL, NULL, now() - make_interval(mins => $2), NULL, NULL, NULL, 101) WHERE kind = 'OFFER_PAUSED_REPORTS' AND offer_id = $3`, [A, minutesAgo, o7], "", true)).rows[0].n;
  const sameDay = (await q<{ ok: boolean }>(`SELECT ((now() - interval '29 minutes') AT TIME ZONE 'America/Puerto_Rico')::date = (now() AT TIME ZONE 'America/Puerto_Rico')::date ok`)).rows[0].ok;
  const pres = [await presence(0), await presence(10), await presence(29)];
  check("B6g. Sin oráculo de hora: con asOf de ahora, de hace 10 o de hace 29 minutos (mismo día), la retención de hace segundos aparece igual",
    !sameDay || (pres.every((n) => n === 1)), { sameDay, pres });
  check("B6f. Revisión R2: asOf de hace 2 h o futuro → 409 NETWORK_AUDIT_CURSOR_EXPIRED (también llamando a la base); la clave «solo el día» es oferta+día+ordinal (sin id)",
    fOld.status === 409 && fOld.body.error === "NETWORK_AUDIT_CURSOR_EXPIRED" && fFut.status === 409 && fSql.includes("NETWORK_AUDIT_CURSOR_EXPIRED")
      && dayKeys.length > 0 && dayKeys.every((k) => /^d[0-9a-f]{32}:\d{4}$/.test(k)), [fOld.body, fFut.body, fSql, dayKeys.slice(0, 2)]);

  // --- B7 · concurrencia --------------------------------------------------------------------------------------------------
  const o5 = await publish(A, tA, { title: "Oferta de concurrencia" });
  const nC = await nDec();
  const [c1, c2] = await Promise.all([
    call("POST", `/platform/network/offers/${o5}/action`, tC, { action: "PAUSE", reasonCode: "PAGO_ENGANOSO" }),
    call("POST", `/platform/network/offers/${o5}/action`, tC2, { action: "PAUSE", reasonCode: "CONTENIDO_INAPROPIADO" })]);
  const sNow = (await call("GET", "/platform/network/settings", tC)).body.settings;
  const [k1, k2] = await Promise.all([
    call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 41, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reasonCode: "AJUSTE_OPERATIVO", expectedUpdatedAt: sNow.updatedAt }),
    call("PUT", "/platform/network/settings", tC2, { maxActiveOffersPerOrg: 42, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reasonCode: "PREVENCION_ABUSO", expectedUpdatedAt: sNow.updatedAt })]);
  const o6 = await publish(A, tA, { title: "Oferta de moderación concurrente" });
  for (const i of [0, 1]) await call("POST", `/me/network/offers/${o6}/flags`, tCg[i], { reason: "OTHER" });
  const r6 = (await call("GET", `/platform/network/flags?status=PENDING&offerId=${o6}`, tC)).body.items as Json[];
  const [m1, m2] = await Promise.all([
    call("POST", `/platform/network/flags/${r6[0].id}/review`, tC, { decision: "UPHELD", reasonCode: "PAGO_ENGANOSO" }),
    call("POST", `/platform/network/flags/${r6[0].id}/review`, tC2, { decision: "DISMISSED", reasonCode: "SIN_EVIDENCIA" })]);
  const after6 = (await q<{ status: string }>(`SELECT status FROM network_offer_reports WHERE offer_id = $1 ORDER BY id`, [o6])).rows.map((r) => r.status);
  // La segunda pausa encuentra la oferta ya pausada: 198 responde NETWORK_ACTION_INVALID (400) sin registro.
  const codes = [c1.status, c2.status].sort().join() === "200,400" && [c1, c2].some((c) => c.body.error === "NETWORK_ACTION_INVALID") ? "200,409" : `${c1.status},${c2.status}:${dump(c2.body)}`, kcodes = [k1.status, k2.status].sort().join(), mcodes = [m1.status, m2.status].sort().join();
  check("B7. Concurrencia: dos pausas, dos cambios de límites con la misma versión y dos revisiones del mismo reporte → una gana, la otra 409; registro exacto",
    codes === "200,409" && kcodes === "200,409" && [k1, k2].some((k) => k.body.error === "NETWORK_SETTINGS_CHANGED") && mcodes === "200,409"
      && (await nDec()) - nC === 1 + 1 + (after6.every((s) => s === "UPHELD") ? 2 : 1) && !after6.includes("PENDING") === (m1.body.offerStatus === "CLOSED" || m2.body.offerStatus === "CLOSED"),
    [codes, kcodes, mcodes, after6, (await nDec()) - nC]);

  // --- B8 · reversión y reaplicación ---------------------------------------------------------------------------------------
  const snap = async () => (await q<{ d: string; e: string; r: string; a: string; na: string }>(`SELECT
      (SELECT md5(string_agg(row_to_json(x)::text, '|' ORDER BY id)) FROM network_admin_decisions x) d,
      (SELECT md5(string_agg(row_to_json(x)::text, '|' ORDER BY id)) FROM network_events x) e,
      (SELECT md5(string_agg(row_to_json(x)::text, '|' ORDER BY id)) FROM network_offer_reports x) r,
      (SELECT md5(string_agg(row_to_json(x)::text, '|' ORDER BY verification_id, threshold)) FROM network_identity_expiry_alerts x) a,
      (SELECT count(*) FROM notifications WHERE notification_type LIKE 'NETWORK_IDENTITY_%')::text na`)).rows[0];
  const s1 = await snap();
  const replayed = async () => (await q<{ h: string; n: string }>(`SELECT md5(string_agg(verification_id || audience || threshold || pr_date, '|' ORDER BY verification_id, audience, threshold)) h,
      (SELECT count(*) FROM notifications WHERE organization_id = ANY($1::uuid[]) AND notification_type LIKE 'NETWORK_IDENTITY_%')::text n
      FROM network_identity_expiry_alerts WHERE verification_id = ANY($2::uuid[])`, [[C, D, E], [vC, vD, vE]])).rows[0];
  const r1 = await replayed();
  // Con N5C (215) aplicada, primero su reversión (orden 215 → 214); se reaplica abajo con las demás.
  // N5E+main + R5 (229, laboratorio): la reversión de la 216 exige revertir antes toda migración 217+ (procedimiento de #386); la 229 exige además la pausa.
  // Las 217+ vuelven en seguida tras la 216 (la API sigue funcionando); la 229 no, porque depende de la 219: vuelve abajo con applyPendingMigrations.
  const later216e = (await q(`SELECT 1 FROM schema_migrations WHERE filename = '216_network_privacidad_horas.sql'`)).rowCount ? (await pauseProfilePhoto229(q), await revertLaterThan216(q)).filter((f) => !f.startsWith("229_")) : [];
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '219_caregiver_profile_photo.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "219_caregiver_profile_photo.rollback.sql"), "utf8")); // 219 (foto de perfil) no depende de 212-216: se revierte antes que la 218
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '218_network_disparador_auditoria_pg16.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "218_network_disparador_auditoria_pg16.rollback.sql"), "utf8")); // N5E: la 218 primero (guarda de la 216)
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '216_network_privacidad_horas.sql'`)).rowCount) await q(readFileSync(join(process.cwd(), "ops", "216_network_privacidad_horas.rollback.sql"), "utf8"));
  await reapplyMigrations(q, later216e); // 217, 220 y 228 vuelven en seguida: la API sigue funcionando durante la prueba de reversión
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '215_network_liberacion_pausa.sql'`)).rowCount) await q(readFileSync(join(process.cwd(), "ops", "215_network_liberacion_pausa.rollback.sql"), "utf8"));
  const refuse213 = await err(() => q(readFileSync(join(process.cwd(), "ops", "213_network_admin_audit_required.rollback.sql"), "utf8")));
  await q("ROLLBACK"); // el archivo abre BEGIN; tras el rechazo la transacción queda abortada
  await q(readFileSync(join(process.cwd(), "ops", "214_network_avisos_paginacion.rollback.sql"), "utf8"));
  const s2 = await snap();
  const src212 = readFileSync(join(process.cwd(), "migrations", "212_network_admin_audit.sql"), "utf8");
  const fn212 = src212.slice(src212.indexOf("CREATE OR REPLACE FUNCTION public.app_network_admin_reason("));
  const body212 = fn212.slice(fn212.indexOf("AS $$") + 5, fn212.indexOf("END $$;") + 3);
  const prosrc = (await q<{ s: string }>(`SELECT prosrc s FROM pg_proc WHERE oid = 'public.app_network_admin_reason(text,uuid,uuid)'::regprocedure`)).rows[0].s;
  const gone = (await q<{ n: string }>(`SELECT count(*) n FROM pg_proc WHERE proname IN ('app_platform_network_offer_action_v3','app_platform_network_offers_page','app_network_identity_expiry_tick','app_platform_network_audit_v2','app_network_reason_proper_name')`)).rows[0].n;
  const prot = [await err(() => q(`UPDATE network_admin_decisions SET reason = 'cambio de prueba x' WHERE id = (SELECT min(id) FROM network_admin_decisions)`)),
                await err(() => q(`DELETE FROM network_admin_decisions WHERE id = (SELECT min(id) FROM network_admin_decisions)`)),
                await err(() => q(`TRUNCATE network_events`))];
  const phase2 = (await q<{ n: string }>(`SELECT count(*) n FROM pg_trigger WHERE tgname IN ('network_events_decision_audit_required','network_admin_decisions_reason_required') AND NOT tgisinternal`)).rows[0].n;
  const n5aRoute = await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: "PAUSE", reason: "Retirada del mercado por pago engañoso" });
  check("B8a. Reversión de la 214: la 213 se niega a revertir antes; quita las funciones nuevas, restaura el texto exacto del filtro de 212 (vuelve a rechazar «mercado»), conserva decisiones, eventos, reportes y avisos, su protección y la fase 2",
    refuse213.includes("revert 214") && gone === "0" && prosrc.trim() === body212.trim() && s2.d === s1.d && s2.e === s1.e && s2.r === s1.r && s2.a === s1.a && s2.na === s1.na
      && prot.every((x) => x.includes("NETWORK_AUDIT_APPEND_ONLY")) && phase2 === "2" && n5aRoute.status === 422 && n5aRoute.body.category === "PERSON",
    [refuse213, gone, prosrc.trim() === body212.trim(), prot, phase2, n5aRoute.body]);
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  await tickAt("2027-02-03T12:00:00Z"); await tickAt("2027-02-11T04:00:00Z");
  const s3 = await snap();
  const r3 = await replayed();
  const again = await call("POST", `/platform/network/offers/${o3}/action`, tC, { action: "PAUSE", reason: "Retirada del mercado por pago engañoso" });
  check("B8b. Reaplicar la 214: vuelve todo; los avisos ya enviados no se repiten; la evidencia acumulada se conserva",
    r3.h === r1.h && r3.n === r1.n && s3.d === s1.d && s3.r === s1.r && (await can(pub[0])) && again.status === 200, [r1, r3, again.body]);

  check("Z1. Ninguna respuesta de Central contiene el id ni el correo de quien reportó", leaks.length === 0, leaks.slice(0, 5));
  check("Z2. Ningún 500", errors500.length === 0, errors500.slice(0, 10));
  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  const failedR = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  process.stdout.write(`${results.length - failedR.length}/${results.length} PASS\n`);
  process.exit(failedR.length ? 1 : 0);
}
main().catch((e) => { process.stdout.write(`ERROR ${(e as Error).stack}\n`); process.exit(1); });
