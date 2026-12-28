/**
 * 213 · ETNARA Network N5A (fase 2): ninguna decisión administrativa de Central sin auditoría con motivo. 14-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable. Comprueba que app_runtime ya no puede ejecutar las funciones de decisión de
 * 198 ni las «_legacy» de la 212; que las rutas exigen motivo (400 REASON_REQUIRED, sin registro ni cambio); que ni el
 * dueño de las tablas puede registrar una decisión sin motivo (y la decisión se deshace entera); y que la reversión
 * ordinaria vuelve exactamente a la fase 1 conservando la evidencia y su protección, y reaplicar la deja como estaba.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyNetworkAudit213.ts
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
  const own = `etnara_p213_${randomBytes(4).toString("hex")}`;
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
  const email = (k: string) => `p213-${k}-${tag}@example.invalid`;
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
  const R = "Revisión administrativa de prueba (N5A)";

  // --- 213 · fase 2 -----------------------------------------------------------------------------------------------------
  check("P0. El código está en fase 2", PHASE === 2, PHASE);
  const priv = async () => (await q<Json>(`SELECT
      has_function_privilege('app_runtime','public.app_platform_network_offer_action(uuid,text,text)','EXECUTE') a198,
      has_function_privilege('app_runtime','public.app_platform_network_review_report(uuid,text)','EXECUTE') r198,
      has_function_privilege('app_runtime','public.app_platform_network_set_settings(integer,integer,integer)','EXECUTE') s198,
      has_function_privilege('app_runtime','public.app_platform_network_review_report_legacy(uuid,text)','EXECUTE') rleg,
      has_function_privilege('app_runtime','public.app_platform_network_set_settings_legacy(integer,integer,integer)','EXECUTE') sleg,
      has_function_privilege('app_runtime','public.app_platform_network_offer_action_v2(uuid,text,text)','EXECUTE') av2,
      has_function_privilege('app_runtime','public.app_platform_network_review_report_v2(uuid,text,text)','EXECUTE') rv2,
      has_function_privilege('app_runtime','public.app_platform_network_set_settings_v2(integer,integer,integer,text,timestamptz)','EXECUTE') sv2,
      EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'network_admin_decisions_reason_required' AND NOT tgisinternal) trig`)).rows[0];
  const p1 = await priv();
  check("P1. Solo quedan ejecutables las funciones con motivo obligatorio; el trigger exige motivo en cada registro nuevo",
    !p1.a198 && !p1.r198 && !p1.s198 && !p1.rleg && !p1.sleg && p1.av2 && p1.rv2 && p1.sv2 && p1.trig, p1);
  const o = await publish(A, tA);
  for (const i of [0, 1, 2]) await call("POST", `/me/network/offers/${o}/flags`, tCg[i], { reason: "OTHER" });
  const pend = (await call("GET", `/platform/network/flags?status=PENDING&offerId=${o}`, tC)).body.items as Json[];
  const direct = [
    await err(() => asUser(central.id, `SELECT app_platform_network_offer_action($1,'PAUSE',$2)`, [o, R], "", true)),
    await err(() => asUser(central.id, `SELECT app_platform_network_review_report($1,'DISMISSED')`, [pend[0].id], "", true)),
    await err(() => asUser(central.id, `SELECT app_platform_network_set_settings(30,20,3)`, [], "", true)),
    await err(() => asUser(central.id, `SELECT app_platform_network_review_report_legacy($1,'DISMISSED')`, [pend[0].id], "", true)),
    await err(() => asUser(central.id, `SELECT app_platform_network_set_settings_legacy(30,20,3)`, [], "", true)),
  ];
  check("P2. Ni como Central por la base: las funciones de 198 y las «_legacy» dan permission denied", direct.every((d) => d.includes("permission denied")), direct);
  const n0 = await nDec(); const stBefore = (await st(o)).status; const s0 = (await call("GET", "/platform/network/settings", tC)).body.settings;
  const noReason = await Promise.all([
    call("POST", `/platform/network/flags/${pend[0].id}/review`, tC, { decision: "DISMISSED" }),
    call("POST", `/platform/network/flags/${pend[0].id}/review`, tC, { decision: "UPHELD" }),
    call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 31, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3 }),
    call("POST", `/platform/network/offers/${o}/action`, tC, { action: "PAUSE" })]);
  const stillPending = (await q<{ n: string }>(`SELECT count(*) n FROM network_offer_reports WHERE offer_id = $1 AND status = 'PENDING'`, [o])).rows[0].n;
  const s1 = (await call("GET", "/platform/network/settings", tC)).body.settings;
  check("P3. Rutas sin motivo: 400 (REASON_REQUIRED en moderación y límites); nada registrado ni cambiado",
    noReason.every((r) => r.status === 400) && noReason[0].body.error === "REASON_REQUIRED" && noReason[1].body.error === "REASON_REQUIRED" && noReason[2].body.error === "REASON_REQUIRED"
      && (await nDec()) === n0 && stillPending === "3" && s1.maxActiveOffersPerOrg === s0.maxActiveOffersPerOrg && (await st(o)).status === stBefore,
    noReason.map((r) => `${r.status}:${r.body.error}`));
  const withR = await Promise.all([call("POST", `/platform/network/flags/${pend[0].id}/review`, tC, { decision: "DISMISSED", reason: R })]);
  const sR = await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 31, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R, expectedUpdatedAt: s1.updatedAt });
  const aR = await call("POST", `/platform/network/offers/${o}/action`, tC, { action: "PAUSE", reason: R });
  const last3 = (await decisions()).slice(-3);
  check("P4. Con motivo todo funciona y queda registrado con su motivo", withR[0].status === 200 && sR.status === 200 && aR.status === 200
    && last3.every((d) => d.reason === R && !d.reason_missing), [withR[0].status, sR.status, aR.status]);
  const ownerLegacy = await err(() => q(`SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','true',true), app_platform_network_review_report_legacy($2,'DISMISSED')`, [central.id, pend[1].id]));
  const pend1 = (await q<{ status: string }>(`SELECT status FROM network_offer_reports WHERE id = $1`, [pend[1].id])).rows[0].status;
  const ownerInsert = await err(() => q(`INSERT INTO network_admin_decisions (actor_user_id, kind, action, reason, reason_missing, before_values, after_values)
    VALUES ($1,'SETTINGS_CHANGE','SET',NULL,true,'{"maxActiveOffersPerOrg":1,"maxActiveApplicationsPerCaregiver":1,"reportPauseThreshold":1}','{"maxActiveOffersPerOrg":1,"maxActiveApplicationsPerCaregiver":1,"reportPauseThreshold":1}')`, [central.id]));
  check("P5. Ni el dueño de las tablas registra una decisión sin motivo; la decisión entera se deshace (el reporte sigue pendiente)",
    ownerLegacy.includes("REASON_REQUIRED") && pend1 === "PENDING" && ownerInsert.includes("REASON_REQUIRED"), [ownerLegacy, pend1, ownerInsert]);

  const stO = (await st(o)).status; const s2 = (await call("GET", "/platform/network/settings", tC)).body.settings;
  const ownerDirect = [
    await err(() => q(`SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','true',true), app_platform_network_offer_action($2,'CLOSE',$3)`, [central.id, o, "Cierre directo sin auditoría (prueba)"])),
    await err(() => q(`SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','true',true), app_platform_network_set_settings(33,20,3)`, [central.id])),
    await err(() => q(`SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','true',true), app_platform_network_review_report($2,'DISMISSED')`, [central.id, pend[2].id])),
  ];
  // Una decisión auditada no cubre otra sin auditar en la misma transacción (otra oferta, o el mismo tipo dos veces).
  const oY = await publish(A, tA, { title: "Oferta Y para la transacción mixta" });
  const mixedTx = async (sqlText: string, params: unknown[]) => {
    const c = new pg.Client({ connectionString: adminUrl }); await c.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','true',true)`, [central.id]);
      await c.query(sqlText, params);
      await c.query("COMMIT"); return "OK";
    } catch (e) { await c.query("ROLLBACK").catch(() => undefined); return (e as Error).message; } finally { await c.end(); }
  };
  const mixOffers = await mixedTx(`SELECT app_platform_network_offer_action($1,'CLOSE','Cierre sin auditoría (prueba)'), app_platform_network_offer_action_v2($2,'PAUSE',$3)`, [o, oY, R]);
  // (Sin versión esperada: el cambio sin auditar de la misma transacción ya cambió updated_at.)
  const mixSettings = await mixedTx(`SELECT app_platform_network_set_settings(34,20,3), app_platform_network_set_settings_v2(35,20,3,$1,NULL)`, [R]);
  ownerDirect.push(mixOffers, mixSettings);
  const stY = (await st(oY)).status;
  const s3 = (await call("GET", "/platform/network/settings", tC)).body.settings;
  const pend2 = (await q<{ status: string }>(`SELECT status FROM network_offer_reports WHERE id = $1`, [pend[2].id])).rows[0].status;
  const noVersion = await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 32, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: R });
  const blankReason = await call("POST", `/platform/network/offers/${o}/action`, tC, { action: "CLOSE", reason: "           " });
  check("P8. Ni el dueño ejecuta una decisión de 198 sin su registro con motivo, ni la esconde tras otra decisión auditada de la misma transacción (todo se deshace al confirmar); en fase 2 los límites exigen la versión leída; un motivo vacío es REASON_REQUIRED",
    ownerDirect.every((x) => x.includes("NETWORK_AUDIT_REQUIRED")) && (await st(o)).status === stO && stY === "PUBLISHED" && s3.maxActiveOffersPerOrg === s2.maxActiveOffersPerOrg
      && s3.updatedAt === s2.updatedAt && pend2 === "PENDING" && noVersion.status === 400 && noVersion.body.error === "SETTINGS_VERSION_REQUIRED"
      && blankReason.status === 400 && blankReason.body.error === "REASON_REQUIRED", [ownerDirect, noVersion.body, blankReason.body]);

  // --- Reversión ordinaria de la 213 y reaplicación -----------------------------------------------------------------------
  const snapshot = async () => (await q<{ h: string; n: string }>(`SELECT md5(string_agg(row_to_json(d)::text, '|' ORDER BY id)) h, count(*) n FROM network_admin_decisions d`)).rows[0];
  const before = await snapshot();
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
  await q(readFileSync(join(process.cwd(), "ops", "213_network_admin_audit_required.rollback.sql"), "utf8"));
  const p2 = await priv(); const mid = await snapshot();
  const prot = [await err(() => q(`DELETE FROM network_admin_decisions`)), await err(() => q(`TRUNCATE network_admin_decisions`)), await err(() => q(`TRUNCATE network_events`))];
  const legacyBack = await err(() => asUser(central.id, `SELECT app_platform_network_review_report_legacy($1,'DISMISSED')`, [pend[1].id], "", true));
  const legacyRow = (await decisions()).pop();
  const hist = (await q<{ n: string }>(`SELECT count(*) n FROM schema_migrations WHERE filename = '213_network_admin_audit_required.sql'`)).rows[0].n;
  const deferred = async () => (await q<{ n: string }>(`SELECT count(*) n FROM pg_trigger WHERE tgname = 'network_events_decision_audit_required' AND NOT tgisinternal`)).rows[0].n;
  check("P6. Reversión de la 213: vuelve exactamente a la fase 1 (permisos de 198 y «_legacy», sin triggers de fase 2), la evidencia queda intacta y protegida",
    p2.a198 && p2.r198 && p2.s198 && p2.rleg && p2.sleg && !p2.trig && (await deferred()) === "0" && mid.h === before.h && prot.every((x) => x.includes("NETWORK_AUDIT_APPEND_ONLY"))
      && legacyBack === "OK" && legacyRow?.reason_missing === true && hist === "0", [p2, prot, legacyBack]);
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const p3 = await priv(); const after = await snapshot();
  check("P7. Reaplicar la 213: los permisos vuelven a cerrarse y la evidencia (incluida la decisión de la ventana de fase 1) se conserva",
    !p3.a198 && !p3.r198 && !p3.s198 && !p3.rleg && !p3.sleg && p3.trig && (await deferred()) === "1" && Number(after.n) === Number(before.n) + 1
      && (await q<{ h: string }>(`SELECT md5(string_agg(row_to_json(d)::text, '|' ORDER BY id)) h FROM network_admin_decisions d WHERE id <= (SELECT max(id) - 1 FROM network_admin_decisions)`)).rows[0].h === before.h,
    [p3, before.n, after.n]);

  check("Z2. Ningún 500", errors500.length === 0, errors500.slice(0, 10));
  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  const failedR = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  process.stdout.write(`${results.length - failedR.length}/${results.length} PASS\n`);
  process.exit(failedR.length ? 1 : 0);
}
main().catch((e) => { process.stdout.write(`ERROR ${(e as Error).stack}\n`); process.exit(1); });
