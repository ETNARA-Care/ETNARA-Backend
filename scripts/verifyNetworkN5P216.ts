/**
 * 216 · ETNARA Network N5P: privacidad de las horas exactas de reportes y avisos. 15-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable. Comprueba: retención inmediata y aviso a la organización solo en la ventana
 * (07:00/17:00 de Puerto Rico) con la hora de la ventana; entrega sin pérdida ni duplicado (repetición, concurrencia,
 * transacción deshecha); los avisos que no vienen de reportes siguen al momento; Central ve los reportes solo por fecha
 * (también orden y cursor) y su aviso inmediato no se repite por oferta; evidencia original intacta y sin acceso;
 * permisos; avisos de Care intactos; reversión (entrega lo pendiente una vez) y reaplicación.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyNetworkN5P216.ts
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
  const own = `etnara_p216_${randomBytes(4).toString("hex")}`;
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
  const email = (k: string) => `p216-${k}-${tag}@example.invalid`;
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
  const R = "Revisión administrativa de prueba (N5C)";
  const { readFileSync } = await import("node:fs");
  const dump = (x: unknown) => JSON.stringify(x);
  const ORGB = `/organizations/${A}/network`;
  const appRow = async (id: string) => (await q<Json>(`SELECT status, ended_at, acceptance_deadline FROM network_applications WHERE id = $1`, [id])).rows[0];
  const credLinks = async (id: string) => Number((await q<{ n: string }>(`SELECT count(*) n FROM network_application_credentials WHERE application_id = $1`, [id])).rows[0].n);
  const notifs = async (u: string, type: string) => Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE user_id = $1 AND notification_type = $2`, [u, type])).rows[0].n);
  const orgDec = async () => Number((await q<{ n: string }>(`SELECT count(*) n FROM network_org_decisions`)).rows[0].n);
  const cred = async (worker: string) => (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, expires_at) SELECT $1, id, 'Entidad ficticia', '2030-01-01' FROM credential_types WHERE code='CPR' RETURNING id`, [worker])).rows[0].id;
  await setSwitch("CAREGIVER_WALLET", true);   // compartir credenciales de la Wallet exige el interruptor (198)
  const creds: string[] = []; for (const c of cgs) creds.push(await cred(c.worker));
  const apply = async (o: string, i: number) => { const r = await call("POST", `/me/network/offers/${o}/applications`, tCg[i], { credentialIds: [creds[i]], consentVersion: "2027-01" });
    if (r.status !== 201) throw new Error(`apply ${i} ${dump(r.body)}`); return r.body.id as string; };
  const select = async (app: string) => { const r = await call("POST", `${ORGB}/applications/${app}/decision`, tA, { action: "SELECT" }); if (r.status !== 200) throw new Error(`select ${dump(r.body)}`); };
  const accept = async (o: string, i: number) => { const app = await apply(o, i); await select(app);
    const r = await call("POST", `/me/network/applications/${app}/respond`, tCg[i], { accept: true, joinOrganization: true }); if (r.status !== 200) throw new Error(`accept ${dump(r.body)}`); return app; };
  const seatsTaken = async (o: string) => (await q<{ n: number }>(`SELECT app_network_seats_taken($1) n`, [o])).rows[0].n;
  // Liberar exige `confirm: true` en el cuerpo; el ayudante lo añade salvo que la prueba lo controle.
  const release = (app: string, body: Json, t = tA, org = A) => call("POST", `/organizations/${org}/network/applications/${app}/release`, t,
    body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length > 0 && !("confirm" in body) ? { ...body, confirm: true } : body);
  const pause = (o: string, body: Json = { reasonCode: "REVISION_INTERNA" }, t = tA, org = A) => call("POST", `/organizations/${org}/network/offers/${o}/pause`, t, body);
  const resume = (o: string, t = tA, org = A) => call("POST", `/organizations/${org}/network/offers/${o}/resume`, t, {});

  // --- P0 · permisos y esquema ----------------------------------------------------------------------------------------
  const can = async (sig: string) => (await q<{ ok: boolean }>(`SELECT has_function_privilege('app_runtime', $1, 'EXECUTE') ok`, [sig])).rows[0].ok;
  const pubSig = ["public.app_network_deferred_notices_tick()", "public.app_platform_network_reports_v2(text,uuid)",
    "public.app_platform_network_reports_page(text,uuid,uuid,timestamptz,uuid,integer)"];
  const noSig = ["public.app_network_deferred_notices_deliver_at(timestamptz)", "public.app_network_defer_report_notice()", "public.app_network_notice_window(timestamptz)",
    "public.app_network_report_noon(timestamptz)", "public.app_platform_network_reports(text)"];
  const pubOk = await Promise.all(pubSig.map(can)), noOk = await Promise.all(noSig.map(can));
  const rls = (await q<{ r: boolean; f: boolean }>(`SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid = 'public.network_deferred_org_notices'::regclass`)).rows[0];
  const rtQueue = await err(() => rt.query(`SELECT * FROM network_deferred_org_notices`));
  const rtReports = await err(() => rt.query(`SELECT created_at FROM network_offer_reports`));
  const rtOld = await err(() => asUser(central.id, `SELECT * FROM app_platform_network_reports(NULL)`, [], "", false));
  check("P0. Permisos: la app usa las listas de reportes (ahora por fecha) y la entrega de lo vencido; ni la cola, ni la hora de los reportes, ni la lista de 198 con hora",
    pubOk.every(Boolean) && !noOk.some(Boolean) && rls.r && rls.f && rtQueue.includes("permission denied") && rtReports.includes("permission denied") && rtOld.includes("permission denied"),
    { pubOk, noOk, rls, rtQueue, rtReports, rtOld });
  const win = async (t: string) => (await q<{ w: string }>(`SELECT to_char(app_network_notice_window($1::timestamptz) AT TIME ZONE 'America/Puerto_Rico', 'YYYY-MM-DD HH24:MI') w`, [t])).rows[0].w;
  const ws = [await win("2026-12-15 05:00-04"), await win("2026-12-15 07:00-04"), await win("2026-12-15 16:59:59.999-04"), await win("2026-12-15 17:00-04"), await win("2026-12-15 23:30-04")];
  check("P1. Ventanas de 07:00 y 17:00 (hora de Puerto Rico), siempre la siguiente estrictamente posterior",
    dump(ws) === dump(["2026-12-15 07:00", "2026-12-15 17:00", "2026-12-15 17:00", "2026-12-16 07:00", "2026-12-16 07:00"]), ws);

  // --- P2 · retención inmediata, aviso a la organización diferido -------------------------------------------------------
  await q(`UPDATE network_settings SET report_pause_threshold = 2 WHERE id = 1`);
  const o1 = await publish(A, tA, { title: "Oferta que reciben dos reportes" });
  const anaApp = await apply(o1, 0);
  const report = async (o: string, i: number) => { const r = await call("POST", `/me/network/offers/${o}/flags`, tCg[i], { reason: "OTHER" }); if (r.status >= 300) throw new Error(dump(r.body)); };
  const orgPaused = async (o: string) => Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE notification_type = 'NETWORK_OFFERS_PAUSED' AND related_entity_id = $1 AND organization_id IS NOT NULL`, [o])).rows[0].n);
  const centralPending = async (o: string, uid = central.id) => Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE notification_type = 'NETWORK_REPORT_PENDING' AND related_entity_id = $1 AND user_id = $2`, [o, uid])).rows[0].n);
  await report(o1, 3);
  const c1 = await centralPending(o1);
  await report(o1, 4);
  const stAfter = await st(o1);
  const listCg = (await call("GET", "/me/network/offers", tCg[5])).body.items as Json[];
  const queue = async (o: string) => (await q<Json>(`SELECT deliver_at, delivered_at, delivered_count, created_at FROM network_deferred_org_notices WHERE offer_id = $1 ORDER BY id`, [o])).rows;
  const q1 = await queue(o1);
  const expectWin = (await q<{ w: Date }>(`SELECT app_network_notice_window(created_at) w FROM network_offer_reports WHERE offer_id = $1 ORDER BY created_at DESC LIMIT 1`, [o1])).rows[0].w;
  check("P2. Al alcanzar el umbral la oferta se retiene al momento (no se ve) y Central recibe su aviso al momento; la organización NO recibe aviso ahora: queda en la cola para la ventana siguiente",
    stAfter.status === "PAUSED" && stAfter.paused_reason === "REPORTS" && !listCg.some((x) => x.id === o1) && c1 === 1 && (await orgPaused(o1)) === 0
      && q1.length === 1 && q1[0].delivered_at === null && new Date(q1[0].deliver_at).getTime() === new Date(expectWin).getTime(),
    { stAfter, c1, q1, expectWin });
  const c2 = await centralPending(o1), c2b = await centralPending(o1, central2.id);
  await q(`UPDATE notifications SET read_at = now() WHERE notification_type = 'NETWORK_REPORT_PENDING' AND related_entity_id = $1 AND user_id = $2`, [o1, central.id]);
  await report(o1, 5);
  check("P3. Central: el aviso inmediato no se repite por cada reporte de la misma oferta mientras no lo lea, salvo el que retiene la oferta (siempre avisa); tras leerlo, el siguiente llega",
    c1 === 1 && c2 === 2 && c2b === 2 && (await centralPending(o1)) === 3 && (await centralPending(o1, central2.id)) === 2, { c1, c2, c2b, after: await centralPending(o1) });

  // --- P4 · lo que la organización puede ver --------------------------------------------------------------------------
  const ov = (await call("GET", `${ORGB}/offers/${o1}`, tA)).body.offer as Json;
  const listOrg = (await call("GET", `${ORGB}/offers`, tA)).body.items as Json[];
  const notifOrg = (await call("GET", "/me/notifications", tA)).body;
  const timeKeys = Object.keys(ov ?? {}).filter((k) => /paused|updated|report/i.test(k) && k !== "pausedReason");
  check("P4. La organización ve la oferta en pausa por reportes, pero ninguna hora de la retención ni de reportes (ni en la ficha, ni en la lista, ni en sus avisos)",
    ov?.status === "PAUSED" && ov?.pausedReason === "REPORTS" && timeKeys.length === 0 && listOrg.every((x) => Object.keys(x).every((k) => !/pausedAt|updatedAt|report/i.test(k)))
      && !dump(notifOrg).includes("NETWORK_OFFERS_PAUSED"),
    { timeKeys, notifOrg: dump(notifOrg).slice(0, 200) });

  // --- P5 · reportes para Central solo por fecha ---------------------------------------------------------------------
  const o2 = await publish(B, tB, { title: "Otra oferta con un reporte" });
  await report(o2, 6);
  const listR = (await call("GET", "/platform/network/flags?status=PENDING", tC)).body.items as Json[];
  const prDay = (await q<{ d: string }>(`SELECT to_char(created_at AT TIME ZONE 'America/Puerto_Rico', 'YYYY-MM-DD') d FROM network_offer_reports ORDER BY created_at DESC LIMIT 1`)).rows[0].d;
  const pages: Json[] = []; const cursors: string[] = []; let cur: string | null = null;
  for (let i = 0; i < 10; i++) {
    const r = await call("GET", `/platform/network/flags?limit=1${cur ? `&cursor=${cur}` : ""}`, tC);
    pages.push(...(r.body.items as Json[])); cur = r.body.nextCursor; if (!cur) break; cursors.push(Buffer.from(cur, "base64url").toString());
  }
  const allReports = Number((await q<{ n: string }>(`SELECT count(*) n FROM network_offer_reports`)).rows[0].n);
  const noon = new Date(`${prDay}T16:00:00.000Z`).getTime();
  const sortedIds = [...pages].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1)).map((x) => x.id);
  check("P5. Central: cada reporte solo con su fecha de Puerto Rico (createdAt = mediodía de esa fecha, sin la hora real) en las dos listas; dentro del día orden por id; paginado sin repetir ni saltar; el cursor no lleva la hora",
    listR.length === 4 && listR.every((x) => new Date(x.createdAt).getTime() === noon) && pages.every((x) => new Date(x.createdAt).getTime() === noon)
      && pages.length === allReports && new Set(pages.map((x) => x.id)).size === allReports && dump(pages.map((x) => x.id)) === dump(sortedIds)
      && cursors.every((c) => JSON.parse(c).ts === `${prDay}T16:00:00.000000Z`),
    { n: listR.length, sample: listR[0], pages: pages.length, allReports, cursors: cursors.slice(0, 2) });
  // Un cursor emitido antes de la 216 (con la hora real) se reduce a su fecha: no falla.
  const realTs = (await q<{ t: string }>(`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') t FROM network_offer_reports ORDER BY created_at DESC LIMIT 1`)).rows[0].t;
  const oldCur = Buffer.from(JSON.stringify({ ts: realTs, id: "ffffffff-ffff-4fff-bfff-ffffffffffff" })).toString("base64url");
  const withOld = await call("GET", `/platform/network/flags?limit=50&cursor=${oldCur}`, tC);
  check("P5b. Un cursor anterior a la 216 (con hora) sigue sirviendo, reducido a su fecha", withOld.status === 200 && (withOld.body.items as Json[]).length === allReports, withOld.body);
  const offC = (await call("GET", `/platform/network/offers/${o1}`, tC)).body;
  const auditC = (await call("GET", `/platform/network/audit?offerId=${o1}`, tC)).body.items as Json[];
  const pausedRow = auditC.find((x) => x.kind === "OFFER_PAUSED_REPORTS");
  check("P6. Central: la ficha de la oferta no trae horas de reportes; en la auditoría la retención por reportes es «solo el día» y el reporte en sí no aparece (como en N5B)",
    !/reportedAt|lastReport/i.test(dump(offC)) && pausedRow?.dayOnly === true && !auditC.some((x) => x.kind === "OFFER_REPORTED"), { pausedRow, kinds: auditC.map((x) => x.kind) });

  // --- P7 · entrega: ventana, hora de la ventana, sin duplicar ni perder ------------------------------------------------
  const wAt = new Date(q1[0].deliver_at).toISOString();
  const before = (await q<{ n: number }>(`SELECT app_network_deferred_notices_deliver_at($1::timestamptz - interval '1 millisecond') n`, [wAt])).rows[0].n;
  // Una entrega que se interrumpe (transacción deshecha): nada queda hecho y sigue pendiente.
  await db.query("BEGIN"); const inTx = (await q<{ n: number }>(`SELECT app_network_deferred_notices_deliver_at($1::timestamptz) n`, [wAt])).rows[0].n; await db.query("ROLLBACK");
  const afterRollback = { org: await orgPaused(o1), q: (await queue(o1))[0].delivered_at };
  // Dos procesos a la vez: una sola entrega.
  const c3 = new pg.Client({ connectionString: adminUrl }); await c3.connect();
  const [d1, d2] = await Promise.all([q<{ n: number }>(`SELECT app_network_deferred_notices_deliver_at($1::timestamptz) n`, [wAt]), c3.query<{ n: number }>(`SELECT app_network_deferred_notices_deliver_at($1::timestamptz) n`, [wAt])]);
  await c3.end();
  const again = (await q<{ n: number }>(`SELECT app_network_deferred_notices_deliver_at($1::timestamptz + interval '1 day') n`, [wAt])).rows[0].n;
  const delivered = (await q<{ c: Date; u: string }>(`SELECT created_at c, user_id u FROM notifications WHERE notification_type = 'NETWORK_OFFERS_PAUSED' AND related_entity_id = $1`, [o1])).rows;
  const qAfter = (await queue(o1))[0];
  check("P7. Entrega en la ventana (antes no), con la hora de la ventana; una entrega interrumpida no deja nada hecho; dos procesos a la vez entregan una sola vez; repetir no duplica",
    before === 0 && inTx === 1 && afterRollback.org === 0 && afterRollback.q === null && d1.rows[0].n + d2.rows[0].n === 1 && again === 0
      && delivered.length === 1 && delivered[0].u === adminA.id && new Date(delivered[0].c).toISOString() === wAt && qAfter.delivered_count === 1,
    { before, inTx, afterRollback, d: [d1.rows[0].n, d2.rows[0].n], again, delivered, qAfter });

  // --- P8 · varias retenciones antes de la misma ventana = un aviso; la pausa voluntaria de 215 también se difiere --------
  const rDis = (await q<{ id: string }>(`SELECT id FROM network_offer_reports WHERE offer_id = $1 AND status = 'PENDING'`, [o1])).rows;
  for (const r of rDis) await call("POST", `/platform/network/flags/${r.id}/review`, tC, { decision: "DISMISSED", reasonCode: "SIN_EVIDENCIA" });
  const stDis = await st(o1);
  const o3 = await publish(A, tA, { title: "Oferta pausada por la organización que recibe reportes" });
  await call("POST", `${ORGB}/offers/${o3}/pause`, tA, { reasonCode: "REVISION_INTERNA" });
  await report(o3, 0); await report(o3, 1);
  const st3 = await st(o3), q3 = await queue(o3);
  check("P8. Retención por reportes sobre una pausa voluntaria (215): retenida al momento, aviso a la organización diferido igual",
    stDis.status === "PUBLISHED" && st3.paused_reason === "REPORTS" && (await orgPaused(o3)) === 0 && q3.length === 1 && q3[0].delivered_at === null, { stDis, st3, q3 });
  const o4 = await publish(A, tA, { title: "Oferta retenida dos veces antes de la ventana" });
  await report(o4, 0); await report(o4, 1);
  for (const r of (await q<{ id: string }>(`SELECT id FROM network_offer_reports WHERE offer_id = $1`, [o4])).rows)
    await call("POST", `/platform/network/flags/${r.id}/review`, tC, { decision: "DISMISSED", reasonCode: "SIN_EVIDENCIA" });
  await report(o4, 2); await report(o4, 3);
  const q4 = await queue(o4);
  check("P9. Dos retenciones de la misma oferta antes de la misma ventana: un solo aviso pendiente", (await st(o4)).paused_reason === "REPORTS" && q4.length === 1, q4);

  // --- P10 · lo que no viene de reportes avisa como siempre; Care intacto ----------------------------------------------
  const o5 = await publish(A, tA, { title: "Oferta retenida por Central" });
  await call("POST", `/platform/network/offers/${o5}/action`, tC, { action: "PAUSE", reasonCode: "PAGO_ENGANOSO" });
  const careBefore = Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE user_id = $1 AND notification_type = 'SHIFT_LATE_ARRIVAL'`, [adminA.id])).rows[0].n);
  await q(`INSERT INTO notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status) VALUES ($1, $2, 'SHIFT_LATE_ARRIVAL', 'shift', gen_random_uuid(), 'in_app', 'pending')`, [A, adminA.id]);
  await q(`INSERT INTO notifications (organization_id, user_id, notification_type, related_entity_type, related_entity_id, channel, status) VALUES ($1, $2, 'SHIFT_LATE_ARRIVAL', 'shift', gen_random_uuid(), 'in_app', 'pending')`, [A, adminA.id]);
  const careAfter = Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE user_id = $1 AND notification_type = 'SHIFT_LATE_ARRIVAL'`, [adminA.id])).rows[0].n);
  check("P10. La retención de Central avisa a la organización al momento (no revela nada de quien reportó); los avisos de ETNARA Care no cambian",
    (await orgPaused(o5)) === 1 && (await queue(o5)).length === 0 && careAfter === careBefore + 2, { o5: await orgPaused(o5), careBefore, careAfter });

  // --- P11 · tarea periódica y evidencia ------------------------------------------------------------------------------
  const tickOut = await networkTickOnce();
  const rtTick = (await rt.query<{ n: number }>(`SELECT app_network_deferred_notices_tick() n`)).rows[0].n;
  const evidenceRows = (await q<{ n: string }>(`SELECT count(*) n FROM network_offer_reports WHERE created_at IS NOT NULL AND date_trunc('second', created_at) <> created_at`)).rows[0].n;
  const qGuard = [await err(() => q(`DELETE FROM network_deferred_org_notices WHERE id = (SELECT min(id) FROM network_deferred_org_notices)`)),
    await err(() => q(`UPDATE network_deferred_org_notices SET deliver_at = deliver_at - interval '1 hour' WHERE delivered_at IS NULL`)),
    await err(() => q(`TRUNCATE network_deferred_org_notices`))];
  check("P11. La tarea periódica entrega solo lo vencido (aquí nada) y la app puede llamarla; la hora real de cada reporte y de cada retención se conserva para Central/auditoría interna; la cola no se borra ni se altera",
    tickOut !== null && (tickOut as Json).deferredNoticesDelivered === 0 && rtTick === 0 && Number(evidenceRows) > 0 && qGuard.every((x) => x.includes("NETWORK_AUDIT_APPEND_ONLY")),
    { tickOut, rtTick, evidenceRows, qGuard });

  // --- P12 · reversión y reaplicación ---------------------------------------------------------------------------------
  const refuse215 = await err(() => q(readFileSync(join(process.cwd(), "ops", "215_network_liberacion_pausa.rollback.sql"), "utf8"))); await q("ROLLBACK");
  const pendingBefore = Number((await q<{ n: string }>(`SELECT count(*) n FROM network_deferred_org_notices WHERE delivered_at IS NULL`)).rows[0].n);
  const orgBefore = await orgPaused(o3);
  // N5E+main + R5 (229, laboratorio): la reversión de la 216 exige revertir antes toda migración 217+ (procedimiento de #386); la 229 exige además la pausa.
  // Las 217+ vuelven en seguida tras la 216 (la API sigue funcionando); la 229 no, porque depende de la 219: vuelve abajo con applyPendingMigrations.
  const later216e = (await pauseProfilePhoto229(q), await revertLaterThan216(q)).filter((f) => !f.startsWith("229_"));
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '219_caregiver_profile_photo.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "219_caregiver_profile_photo.rollback.sql"), "utf8")); // 219 (foto de perfil) no depende de 212-216: se revierte antes que la 218
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '218_network_disparador_auditoria_pg16.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "218_network_disparador_auditoria_pg16.rollback.sql"), "utf8")); // N5E: la 218 primero (guarda de la 216)
  await q(readFileSync(join(process.cwd(), "ops", "216_network_privacidad_horas.rollback.sql"), "utf8"));
  await reapplyMigrations(q, later216e); // 217, 220 y 228 vuelven en seguida: la API sigue funcionando durante la prueba de reversión
  const pendingAfter = Number((await q<{ n: string }>(`SELECT count(*) n FROM network_deferred_org_notices WHERE delivered_at IS NULL`)).rows[0].n);
  const gone = (await q<{ n: string }>(`SELECT count(*) n FROM pg_proc WHERE proname IN ('app_network_defer_report_notice','app_network_deferred_notices_tick','app_network_deferred_notices_deliver_at','app_network_report_noon','app_network_notice_window')`)).rows[0].n;
  const bodyOf = (src: string, head: string) => { const a = src.indexOf(head); return src.slice(src.indexOf("AS $$", a) + 5, src.indexOf("END $$;", a) + 3).trim(); };
  const pros = async (sig: string) => (await q<{ s: string }>(`SELECT prosrc s FROM pg_proc WHERE oid = $1::regprocedure`, [sig])).rows[0].s.trim();
  const m212 = readFileSync(join(process.cwd(), "migrations", "212_network_admin_audit.sql"), "utf8");
  const m214 = readFileSync(join(process.cwd(), "migrations", "214_network_avisos_paginacion.sql"), "utf8");
  const exact = (await pros("public.app_platform_network_reports_v2(text,uuid)")) === bodyOf(m212, "CREATE OR REPLACE FUNCTION public.app_platform_network_reports_v2(")
    && (await pros("public.app_platform_network_reports_page(text,uuid,uuid,timestamptz,uuid,integer)")) === bodyOf(m214, "CREATE OR REPLACE FUNCTION public.app_platform_network_reports_page(");
  const backOld = await can("public.app_platform_network_reports(text)") && await can("public.app_platform_network_reports_page(text,uuid,uuid,timestamptz,uuid,integer)");
  const listOld = (await call("GET", "/platform/network/flags?status=PENDING", tC)).body.items as Json[];
  const qProt = await err(() => q(`DELETE FROM network_deferred_org_notices WHERE id = (SELECT min(id) FROM network_deferred_org_notices)`));
  const tickOld = await networkTickOnce();
  check("P12a. Reversión: la 215 se niega antes; la de la 216 entrega en el acto lo pendiente (una vez), quita lo nuevo, restaura el texto exacto de las listas de 212 y 214 (otra vez con hora), conserva la cola protegida, y la tarea periódica y la lista siguen sin fallar con el mismo código",
    refuse215.includes("revert 216") && pendingBefore === 2 && pendingAfter === 0 && orgBefore === 0 && (await orgPaused(o3)) === 1 && gone === "0" && backOld && exact
      && listOld.length > 0 && listOld.some((x) => new Date(x.createdAt).getUTCHours() !== 16 || new Date(x.createdAt).getUTCMinutes() !== 0)
      && qProt.includes("NETWORK_AUDIT_APPEND_ONLY") && tickOld !== null && !("deferredNoticesDelivered" in (tickOld as Json)),
    { refuse215, pendingBefore, pendingAfter, gone, backOld, exact, qProt, tickOld });
  const deliveredBefore = Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE notification_type = 'NETWORK_OFFERS_PAUSED'`)).rows[0].n);
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const redo = (await q<{ n: number }>(`SELECT app_network_deferred_notices_deliver_at(now() + interval '10 days') n`)).rows[0].n;
  const deliveredAfter = Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE notification_type = 'NETWORK_OFFERS_PAUSED'`)).rows[0].n);
  const listAgain = (await call("GET", "/platform/network/flags?status=PENDING", tC)).body.items as Json[];
  check("P12b. Reaplicar la 216: nada se entrega dos veces y la lista vuelve a ser por fecha",
    redo === 0 && deliveredAfter === deliveredBefore && listAgain.length > 0 && listAgain.every((x) => new Date(x.createdAt).getUTCHours() === 16 && new Date(x.createdAt).getUTCMinutes() === 0),
    { redo, deliveredBefore, deliveredAfter });

  // --- P13 · quién puede crear una retención por reportes (si aparece otra vía, esta prueba obliga a revisarla) ---------
  const holders = (await q<{ p: string }>(`SELECT DISTINCT proname p FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND prosrc ~* $1 ORDER BY 1`, ["(SET\\s[^;]*paused_reason\\s*=\\s*'REPORTS'|paused_reason\\s*:=\\s*'REPORTS'|pause_org_offers\\s*\\([^)]*'REPORTS')"])).rows.map((r) => r.p);
  const overdueRt = (await rt.query<{ n: number }>(`SELECT app_network_deferred_notices_overdue() n`)).rows[0].n;
  const idx = (await q(`SELECT 1 FROM pg_indexes WHERE indexname = 'network_offer_reports_central_day_idx'`)).rowCount;
  check("P13. Solo tres funciones asignan una retención por reportes (198 cg_report, disparador de 215, reanudación de 215 sin aviso); que las dos que avisan lo difieren lo prueban P2 y P8; índice por fecha; la app puede consultar cuántos avisos vencieron",
    dump(holders) === dump(["app_network_cg_report", "app_network_org_resume_v2", "app_network_reports_over_org_pause"]) && overdueRt === 0 && idx === 1, { holders, overdueRt, idx });

  check("Z1. Ningún 500", errors500.length === 0, errors500.slice(0, 10));
  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  const failedR = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  process.stdout.write(`${results.length - failedR.length}/${results.length} PASS\n`);
  process.exit(failedR.length ? 1 : 0);
}
main().catch((e) => { process.stdout.write(`ERROR ${(e as Error).stack}\n`); process.exit(1); });
