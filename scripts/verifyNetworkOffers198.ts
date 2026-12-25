/**
 * 198 · ETNARA Network N1: ofertas de trabajo (backend). 8-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable, ningún correo real. App real por HTTP como app_runtime, más consultas
 * directas como app_runtime para la base.
 *
 * Cubre: interruptor apagado (rutas y base); app_runtime sin acceso a las tablas; producto, rol y pertenencia;
 * contenido prohibido; remuneración obligatoria; identidad verificada por Central (sin copias) y su revocación;
 * límites configurables; independientes; búsqueda y compatibilidad; solicitud con credenciales y consentimiento;
 * lectura acotada; selección concurrente sin sobreasignación; aceptación con plazo, unión (Care) o contacto (sin Care);
 * contratación confirmada; rechazo, declinación y vencimientos (plaza liberada); reportes con pausa y revisión de
 * Central; Network apagado; aislamiento entre organizaciones y entre cuidadoras; SmartMatch y la Wallet intactos;
 * auditoría solo se añade; ningún 500 y nada sensible en los registros.
 *
 * 9-dic-2026 (revisión R3): una prueba por hallazgo — A1 (teléfono del perfil, alta propia real), A2 (pausada, suspendida o
 * con identidad vencida no avanza; retirar, declinar y revocar sí), M1 (vencimientos en vivo), M2 (suspensión), M3 (Wallet
 * apagada), M4 (correo verificado, 48 h, 5 por día, Central), B1–B7 (límites, filtro, auditoría sin quién reporta, perfil al
 * terminar, tarea con interruptor, modo fijado, vencimiento de identidad).
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyNetworkOffers198.ts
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
  const own = `etnara_p198_${randomBytes(4).toString("hex")}`;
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
  // 213 (N5A fase 2): los límites exigen motivo y la versión leída; se lee justo antes de cada cambio de prueba.
  const putSettings213 = async (t: string, body: Json) =>
    call("PUT", "/platform/network/settings", t, { ...body, expectedUpdatedAt: (await call("GET", "/platform/network/settings", tC)).body.settings?.updatedAt });
  const email = (k: string) => `p198-${k}-${tag}@example.invalid`;
  const org = async (name: string, type = "HOME_CARE_AGENCY") => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [name, type])).rows[0].id;
  const user = async (key: string) => { const e = email(key); return { email: e, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [e, hash])).rows[0].id }; };
  const member = async (x: { id: string }, o: string, roles: string[]) => { const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [x.id, o])).rows[0].id;
    if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, o, roles]); return m; };
  const login = async (e: string) => ((await call("POST", "/auth/login", "", { email: e, password })).body.token as string | undefined) ?? "";
  // Cuentas FICTICIAS: el teléfono que se comparte es el de contacto del perfil profesional (194); el de la cuenta es otro
  // (939…) y nunca debe salir. Correo verificado (restablecimiento usado) y 3 días de antigüedad salvo que se pida otra cosa.
  // FOTO-219-D: teléfonos ficticios deterministas y únicos dentro de la ejecución (users.phone es UNIQUE desde la 003). Antes
  // eran 4 cifras al azar (8.999 valores) para 38 cuidadoras: coincidían en ~7,5 % de las ejecuciones (users_phone_key).
  // Empiezan en 2000 para no coincidir con los teléfonos fijos de este verificador (p. ej. 787-555-0142 o 787-555-1234).
  let phoneSeq = 0;
  const fakePhone = (prefix: string, n: number) => { if (n > 7999) throw new Error("fakePhone: secuencia agotada"); return `${prefix}${2000 + n}`; };
  const caregiver = async (key: string, name: string, muni = "Ponce", profile = true, opts: { verified?: boolean; ageDays?: number; contactPhone?: boolean } = {}) => {
    const seq = ++phoneSeq;
    const x = await user(key);
    const w = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [x.id, name])).rows[0].id;
    if (profile) await q(`INSERT INTO worker_professional_profiles (worker_id, origin, residence_municipality, headline_role, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at, contact_phone)
                          VALUES ($1,'SELF_SIGNUP',$2,'Cuidador/a','t',now(),'p',now(),$3)`, [w, muni, opts.contactPhone === false ? null : fakePhone("787555", seq)]);
    await q(`UPDATE users SET phone = $2, created_at = now() - make_interval(days => $3) WHERE id = $1`, [x.id, fakePhone("939000", seq), opts.ageDays ?? 3]);
    if (opts.verified !== false) await q(`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at) VALUES ($1, $2, now() + interval '1 hour', now())`, [x.id, randomBytes(32).toString("hex")]);
    return { ...x, worker: w };
  };
  const setSwitch = (code: string, on: boolean) => q(`UPDATE platform_feature_switches SET enabled = $1 WHERE code = $2`, [on, code]);
  const day = (n: number, hour = 8) => { const d = new Date(Date.now() + n * 86400000); d.setUTCHours(hour + 4, 0, 0, 0); return d.toISOString(); }; // hora de Puerto Rico
  const offerBody = (over: Json = {}) => ({ title: "Cuidado diurno en el hogar", description: "Acompañamiento y apoyo en actividades diarias.",
    role: "Cuidador/a", careSetting: "DOMICILIO", municipality: "Ponce", startsAt: day(3, 8), endsAt: day(3, 16), payType: "HOURLY", payAmountCents: 1500, seats: 1, ...over });

  // --- Escenario -------------------------------------------------------------------------------------------------
  const smBefore = (await q<{ n: string }>(`SELECT (SELECT count(*) FROM smartmatch_opportunities) + (SELECT count(*) FROM caregiver_wallet_grants) n`)).rows[0].n;
  const A = await org(`Agencia Care y Network ${tag}`), N = await org(`Agencia solo Network ${tag}`), B = await org(`Agencia solo Care ${tag}`);
  const I = await (async () => { await q(`SELECT app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER','Prueba 198','Prueba ficticia de ofertas de Network (198)',5)`); await q(`UPDATE platform_modalities SET enabled = true WHERE code = 'INDEPENDENT_PROVIDER'`); return org(`Práctica Ficticia ${tag}`, "INDEPENDENT_PROVIDER"); })();
  const adminA = await user("admina"); await member(adminA, A, ["ORGANIZATION_ADMIN"]);
  const supA = await user("supa"); await member(supA, A, ["SUPERVISOR"]);
  const adminN = await user("adminn"); await member(adminN, N, ["ORGANIZATION_ADMIN"]);
  const adminB = await user("adminb"); await member(adminB, B, ["ORGANIZATION_ADMIN"]);
  const central = await user("central"); await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central.id]);
  const ana = await caregiver("ana", "Ana Ficticia"), bea = await caregiver("bea", "Bea Ficticia", "Mayagüez"), cora = await caregiver("cora", "Cora Ficticia");
  const dora = await caregiver("dora", "Dora Ficticia"), eva = await caregiver("eva", "Eva Ficticia"), dan = await caregiver("dan", "Dan Sin Perfil", "Ponce", false);
  await q(`INSERT INTO care_recipients (organization_id, first_name, last_name, status) VALUES ($1,'Rosa','Sintetica','active')`, [A]);
  const [tA, tSupA, tN, tB, tC] = [await login(adminA.email), await login(supA.email), await login(adminN.email), await login(adminB.email), await login(central.email)];
  const [tAna, tBea, tCora, tDora, tEva, tDan] = [await login(ana.email), await login(bea.email), await login(cora.email), await login(dora.email), await login(eva.email), await login(dan.email)];
  check("D1. Inicios de sesión de prueba", [tA, tSupA, tN, tB, tC, tAna, tBea, tCora, tDora, tEva, tDan].every(Boolean));
  const pA = await call("PUT", `/platform/organizations/${A}/products`, tC, { care: true, network: true, reason: "Agencia con Care y Network de prueba" });
  const pN = await call("PUT", `/platform/organizations/${N}/products`, tC, { care: false, network: true, reason: "Agencia solo Network de prueba" });
  check("D2. Central enciende Network (197): A con Care y Network, N solo Network, B solo Care", pA.status === 200 && pN.status === 200, [pA.status, pN.status]);

  // --- Interruptor apagado -------------------------------------------------------------------------------------------
  const off1 = await call("GET", "/me/network/offers", tAna), off2 = await call("GET", `/organizations/${A}/network/offers`, tA);
  const offDb = await err(() => asUser(ana.id, `SELECT * FROM app_network_cg_offers(NULL,NULL,NULL,NULL,NULL,false,10,0)`));
  const offCentral = await call("GET", "/platform/network/settings", tC);
  check("S1. SHIFT_BOARD apagado: cuidadora y organización 404 NOT_AVAILABLE, la base también se niega; Central puede preparar",
    off1.status === 404 && off1.body.error === "NOT_AVAILABLE" && off2.status === 404 && offDb.includes("NETWORK_NOT_AVAILABLE") && offCentral.status === 200
      && offCentral.body.settings?.maxActiveOffersPerOrg === 30 && offCentral.body.settings?.maxActiveApplicationsPerCaregiver === 20 && offCentral.body.settings?.reportPauseThreshold === 3,
    [off1.status, off2.status, offDb, offCentral.body]);
  await setSwitch("SHIFT_BOARD", true);

  const tables = ["network_offers", "network_applications", "network_application_credentials", "network_offer_reports", "organization_identity_verifications", "network_settings", "network_events"];
  const direct: string[] = [];
  for (const t of tables) { direct.push(await err(() => asUser(adminA.id, `SELECT count(*) FROM ${t}`, [], A))); direct.push(await err(() => asUser(central.id, `SELECT count(*) FROM ${t}`, [], "", true))); }
  const internal = await err(() => asUser(adminA.id, `SELECT app_network_end_application($1,'CLOSED',NULL)`, [randomUUID()], A));
  check("T1. app_runtime no lee ni escribe las tablas de Network (ni como Central) ni llama funciones internas", direct.every((d) => d.includes("permission denied")) && internal.includes("permission denied"), direct.slice(0, 3));

  // --- Producto, rol y pertenencia -------------------------------------------------------------------------------------
  const noNet = await call("GET", `/organizations/${B}/network/offers`, tB);
  const sup = await call("GET", `/organizations/${A}/network/offers`, tSupA);
  const outsider = await call("GET", `/organizations/${A}/network/offers`, tN);
  const anon = await call("GET", `/organizations/${A}/network/offers`, "");
  const careOnN = await call("GET", `/organizations/${N}/care-recipients`, tN);
  const netOnN = await call("GET", `/organizations/${N}/network/offers`, tN);
  check("T2. Sin Network 403 PRODUCT_NOT_AVAILABLE; supervisión 403 NETWORK_ADMIN_REQUIRED; no miembro 403; sin token 401; solo Network: Care cerrado y Network abierto",
    noNet.status === 403 && noNet.body.error === "PRODUCT_NOT_AVAILABLE" && sup.status === 403 && sup.body.error === "NETWORK_ADMIN_REQUIRED"
      && outsider.status === 403 && outsider.body.error === "ORGANIZATION_ACCESS_DENIED" && anon.status === 401
      && careOnN.status === 403 && careOnN.body.error === "PRODUCT_NOT_AVAILABLE" && netOnN.status === 200,
    [noNet.status, noNet.body.error, sup.body.error, outsider.body.error, anon.status, careOnN.body.error, netOnN.status]);

  // --- Publicar ---------------------------------------------------------------------------------------------------------
  const bad = await Promise.all([
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ payAmountCents: undefined })),
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ description: "Llamar al 787-555-1234" })),
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ description: "Escribir a jefa@agencia.com" })),
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ description: "Calle Luna 23, Ponce" })),
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ description: "Paciente con Alzheimer avanzado" })),
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ description: "Cuidar a Rosa Sintetica por la mañana" })),
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ description: "Más info en www.ejemplo.net" })),
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ startsAt: new Date(Date.now() + 20 * 60000).toISOString(), endsAt: new Date(Date.now() + 4 * 3600000).toISOString() })),
    call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ endsAt: day(5, 8) })),
  ]);
  check("P1. Remuneración obligatoria; sin teléfonos, correos, direcciones, diagnósticos, nombres de residentes ni enlaces; horario válido",
    bad[0].status === 400 && bad.slice(1, 7).every((r) => r.status === 422 && r.body.error === "NETWORK_TEXT_NOT_ALLOWED")
      && bad.slice(1, 7).map((r) => r.body.category).join(",") === "PHONE,EMAIL,ADDRESS,HEALTH,PERSON,LINK" && bad[7].status === 400 && bad[8].status === 400,
    bad.map((r) => `${r.status}:${r.body.error ?? ""}:${r.body.category ?? ""}`));
  const o1 = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody())).body.id as string;
  const noId = await call("POST", `/organizations/${A}/network/offers/${o1}/publish`, tA, {});
  const evBad = await call("POST", `/platform/organizations/${A}/network-identity`, tC, { evidence: [{ type: "MERCHANT_REGISTRY", issuer: "DDEC", refLast4: "1234" }] });
  const evNotCentral = await call("POST", `/platform/organizations/${A}/network-identity`, tA, { evidence: [{ type: "MERCHANT_REGISTRY", issuer: "Hacienda", refLast4: "1234" }, { type: "REPRESENTATIVE_ID", issuer: "DTOP", refLast4: "9876" }] });
  const evidence = [{ type: "MERCHANT_REGISTRY", issuer: "Hacienda", refLast4: "1234", expiresOn: "2030-06-30" }, { type: "REPRESENTATIVE_ID", issuer: "DTOP", refLast4: "9876" }];
  const evA = await call("POST", `/platform/organizations/${A}/network-identity`, tC, { evidence });
  const evN = await call("POST", `/platform/organizations/${N}/network-identity`, tC, { evidence });
  const evI = await call("POST", `/platform/organizations/${I}/network-identity`, tC, { evidence });
  const stored = (await q<{ evidence: Json[]; expires_on: string }>(`SELECT evidence, expires_on::text FROM organization_identity_verifications WHERE organization_id = $1 AND revoked_at IS NULL`, [A])).rows[0];
  check("P2. Identidad: sin ella no se publica; Central la registra sin copias (tipo, emisor, últimos 4, vencimiento); exige comerciante y representante; nunca a un independiente",
    noId.status === 409 && noId.body.error === "NETWORK_IDENTITY_REQUIRED" && evBad.status === 400 && evNotCentral.status === 403 && evA.status === 201 && evN.status === 201
      && evI.status === 409 && stored?.expires_on === "2030-06-30" && JSON.stringify(stored.evidence).length < 400
      && stored.evidence.every((e) => Object.keys(e).every((k) => ["type", "issuer", "refLast4", "expiresOn"].includes(k))),
    [noId.body.error, evBad.status, evNotCentral.status, evA.status, evI.body.error, stored]);
  const pub = await call("POST", `/organizations/${A}/network/offers/${o1}/publish`, tA, {});
  const edit = await call("PUT", `/organizations/${A}/network/offers/${o1}`, tA, offerBody({ title: "Cambio después de publicar" }));
  const pubRow = (await q<{ ok: boolean; total: number }>(`SELECT expires_at <= starts_at AND expires_at <= published_at + interval '30 days' AS ok, estimated_total_cents AS total FROM network_offers WHERE id = $1`, [o1])).rows[0];
  check("P3. Publicada: vence a más tardar al inicio del turno y en 30 días; total estimado por horas; ya no se edita",
    pub.status === 200 && pubRow.ok && pubRow.total === 12000 && edit.status === 409 && edit.body.error === "NETWORK_OFFER_NOT_EDITABLE", [pub.status, pubRow, edit.body.error]);
  await putSettings213(tC, { maxActiveOffersPerOrg: 1, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: "Ajuste de límites de prueba (213)" });
  const o2 = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ title: "Segunda oferta", seats: 1 }))).body.id as string;
  const lim = await call("POST", `/organizations/${A}/network/offers/${o2}/publish`, tA, {});
  const setNo = await putSettings213(tA, { maxActiveOffersPerOrg: 99, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: "Ajuste de límites de prueba (213)" });
  await putSettings213(tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: "Ajuste de límites de prueba (213)" });
  const pub2 = await call("POST", `/organizations/${A}/network/offers/${o2}/publish`, tA, {});
  check("P4. Límite de ofertas activas configurable por Central (solo Central lo cambia)", lim.status === 409 && lim.body.error === "NETWORK_OFFER_LIMIT" && setNo.status === 403 && pub2.status === 200,
    [lim.body.error, setNo.status, pub2.status]);

  // --- Cuidadora: buscar ------------------------------------------------------------------------------------------------
  const danList = await call("GET", "/me/network/offers", tDan);
  const anaList = await call("GET", "/me/network/offers", tAna);
  const it1 = (anaList.body.items ?? []).find((x: Json) => x.id === o1) ?? {};
  check("C1. Sin perfil profesional 403; con perfil ve la oferta: municipio, organización con identidad verificada, remuneración y total; nunca dirección",
    danList.status === 403 && danList.body.error === "NETWORK_PROFILE_REQUIRED" && it1.municipality === "Ponce" && it1.identityVerified === true
      && it1.payAmountCents === 1500 && it1.estimatedTotalCents === 12000 && it1.seatsLeft === 1 && !JSON.stringify(anaList.body).toLowerCase().includes("address"),
    [danList.status, danList.body.error, it1]);
  const shiftDow = new Date(new Date(day(3, 8)).getTime() - 4 * 3600000).getUTCDay();
  await q(`INSERT INTO caregiver_preferences (worker_id, preferred_municipalities) VALUES ($1, ARRAY['Ponce']) ON CONFLICT (worker_id) DO UPDATE SET preferred_municipalities = ARRAY['Ponce']`, [ana.worker]);
  await asUser(ana.id, `INSERT INTO caregiver_availability_slots (worker_id, weekday, start_time, end_time) VALUES ($1,$2,'07:00','17:00')`, [ana.worker, shiftDow]);
  const anaCompat = await call("GET", "/me/network/offers?compatible=true", tAna);
  const beaCompat = await call("GET", "/me/network/offers?compatible=true", tBea);
  const beaAll = await call("GET", "/me/network/offers?municipalities=Ponce", tBea);
  check("C2. «Solo compatibles» (municipio y disponibilidad) es opcional: explorar fuera también funciona",
    (anaCompat.body.items ?? []).some((x: Json) => x.id === o1 && x.compatible) && (beaCompat.body.items ?? []).length === 0 && (beaAll.body.items ?? []).length >= 2,
    [anaCompat.body.items?.length, beaCompat.body.items?.length, beaAll.body.items?.length]);

  // --- Solicitar --------------------------------------------------------------------------------------------------------
  await setSwitch("CAREGIVER_WALLET", true);
  const cpr = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, expires_at) SELECT $1, id, 'Cruz Roja', '2030-01-01' FROM credential_types WHERE code='CPR' RETURNING id`, [ana.worker])).rows[0].id;
  const ley = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, expires_at) SELECT $1, id, '2030-01-01' FROM credential_types WHERE code='LEY_300' RETURNING id`, [ana.worker])).rows[0].id;
  const beaCred = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, expires_at) SELECT $1, id, '2030-01-01' FROM credential_types WHERE code='BLS' RETURNING id`, [bea.worker])).rows[0].id;
  const noConsent = await call("POST", `/me/network/offers/${o1}/applications`, tAna, { credentialIds: [cpr], consentVersion: "v1" });
  await q(`INSERT INTO caregiver_legal_document_versions (document_kind, version, is_current, legal_approved, approved_by, approved_at, published_url) VALUES ('NETWORK_APPLICATIONS','2027-01', true, true, 'Prueba automatizada', now(), 'https://legal.example.invalid/network')`);
  const consent = await call("GET", "/me/network/consent", tAna);
  const withLey = await call("POST", `/me/network/offers/${o1}/applications`, tAna, { credentialIds: [ley], consentVersion: "2027-01" });
  const others = await call("POST", `/me/network/offers/${o1}/applications`, tAna, { credentialIds: [beaCred], consentVersion: "2027-01" });
  const wrongV = await call("POST", `/me/network/offers/${o1}/applications`, tAna, { credentialIds: [cpr], consentVersion: "viejo" });
  const ap1 = await call("POST", `/me/network/offers/${o1}/applications`, tAna, { credentialIds: [cpr], consentVersion: "2027-01" });
  const dup = await call("POST", `/me/network/offers/${o1}/applications`, tAna, {});
  check("C3. Credenciales solo con el consentimiento publicado y su versión; nunca Ley 300 ni ajenas; una solicitud por oferta",
    noConsent.status === 409 && noConsent.body.error === "NETWORK_CONSENT_REQUIRED" && consent.body.version === "2027-01" && consent.body.available === true
      && withLey.body.error === "NETWORK_CREDENTIALS_NOT_ALLOWED" && others.body.error === "NETWORK_CREDENTIALS_NOT_ALLOWED" && wrongV.body.error === "NETWORK_CONSENT_REQUIRED"
      && ap1.status === 201 && dup.status === 409 && dup.body.error === "NETWORK_ALREADY_APPLIED",
    [noConsent.body.error, consent.body, withLey.body.error, others.body.error, wrongV.body.error, ap1.status, dup.body.error]);
  const app1 = ap1.body.id as string;
  const grantsCreated = (await q<{ n: string }>(`SELECT count(*) n FROM caregiver_wallet_grants`)).rows[0].n;
  const appsA = await call("GET", `/organizations/${A}/network/offers/${o1}/applications`, tA);
  const credsA = await call("GET", `/organizations/${A}/network/applications/${app1}/credentials`, tA);
  const credsN = await call("GET", `/organizations/${N}/network/applications/${app1}/credentials`, tN);
  const noticeA = (await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE user_id = $1 AND notification_type = 'NETWORK_APPLICATION_RECEIVED'`, [adminA.id])).rows[0].n;
  const ap1Body = JSON.stringify(appsA.body);
  check("O1. La organización ve el perfil profesional (sin teléfono, correo ni dirección) y lee en vivo la credencial incluida: solo tipo, emisor, fechas, estado y «verificada» sí/no (sin archivos, concesiones, notas ni quién verificó); otra organización no; no se crean accesos 192",
    appsA.status === 200 && appsA.body.items?.[0]?.displayName === "Ana Ficticia" && !ap1Body.includes("@") && !ap1Body.includes("787555")
      && credsA.status === 200 && credsA.body.items?.length === 1 && credsA.body.items[0].credentialTypeCode === "CPR" && credsA.body.items[0].issuingEntityName === "Cruz Roja"
      && !JSON.stringify(credsA.body).match(/file|storage|sha256|url|grant|note|snap|verified_?by_?(name|user)/i)
      && JSON.stringify(Object.keys(credsA.body.items[0]).sort()) === JSON.stringify(["credentialTypeCode", "credentialTypeName", "expiresAt", "issuedAt", "issuingEntityName", "status", "verifiedByOrganization"])
      && credsA.body.items[0].verifiedByOrganization === false && credsN.status === 404 && grantsCreated === "0" && noticeA === "1",
    [appsA.status, credsA.body, credsN.status, grantsCreated, noticeA]);
  await putSettings213(tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 1, reportPauseThreshold: 3, reason: "Ajuste de límites de prueba (213)" });
  const lim2a = await call("POST", `/me/network/offers/${o2}/applications`, tAna, {});
  await putSettings213(tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3, reason: "Ajuste de límites de prueba (213)" });
  check("C4. Límite de solicitudes activas por cuidadora configurable", lim2a.status === 409 && lim2a.body.error === "NETWORK_APPLICATION_LIMIT", lim2a.body);

  const race = await Promise.all(Array.from({ length: 4 }, () => call("POST", `/me/network/offers/${o2}/applications`, tEva, {})));
  await q(`DELETE FROM network_applications WHERE offer_id = $1 AND worker_id = $2`, [o2, eva.worker]);
  check("C5. 4 solicitudes simultáneas de la misma persona a la misma oferta: exactamente 1 se crea",
    race.filter((r) => r.status === 201).length === 1 && race.filter((r) => r.body.error === "NETWORK_ALREADY_APPLIED").length === 3, race.map((r) => r.status));
  // --- Selección concurrente sin sobreasignación ---------------------------------------------------------------------------
  const appsO2: string[] = [];
  for (const [t] of [[tBea], [tCora], [tDora], [tEva]] as const) appsO2.push((await call("POST", `/me/network/offers/${o2}/applications`, t, {})).body.id);
  const sel = await Promise.all(appsO2.map((id) => call("POST", `/organizations/${A}/network/applications/${id}/decision`, tA, { action: "SELECT" })));
  const taken = (await q<{ n: string }>(`SELECT count(*) n FROM network_applications WHERE offer_id = $1 AND status IN ('SELECTED','ACCEPTED','HIRED')`, [o2])).rows[0].n;
  check("O2. 4 selecciones simultáneas para 1 plaza: exactamente 1 seleccionada, 3 NETWORK_OFFER_FULL",
    sel.filter((r) => r.status === 200 && r.body.status === "SELECTED").length === 1 && sel.filter((r) => r.body.error === "NETWORK_OFFER_FULL").length === 3 && taken === "1",
    sel.map((r) => r.body.status ?? r.body.error));
  const selectedIdx = sel.findIndex((r) => r.body.status === "SELECTED");
  const selApp = appsO2[selectedIdx]; const selTok = [tBea, tCora, tDora, tEva][selectedIdx];
  const dl = (await q<{ ok: boolean }>(`SELECT acceptance_deadline <= selected_at + interval '48 hours' AND acceptance_deadline <= (SELECT starts_at FROM network_offers WHERE id = $2) AS ok FROM network_applications WHERE id = $1`, [selApp, o2])).rows[0].ok;
  // Declinar libera la plaza y otra persona puede ocupar.
  const dec = await call("POST", `/me/network/applications/${selApp}/respond`, selTok, { accept: false });
  const nextIdx = (selectedIdx + 1) % 4;
  const sel2 = await call("POST", `/organizations/${A}/network/applications/${appsO2[nextIdx]}/decision`, tA, { action: "SELECT" });
  check("O3. Plazo de 48 h que nunca pasa del inicio; declinar libera la plaza", dl && dec.body.status === "DECLINED" && sel2.body.status === "SELECTED", [dl, dec.body, sel2.body]);
  // Vencimiento de la selección: la plaza se libera sola.
  await q(`UPDATE network_applications SET acceptance_deadline = now() - interval '1 minute' WHERE id = $1`, [appsO2[nextIdx]]);
  const late = await call("POST", `/me/network/applications/${appsO2[nextIdx]}/respond`, [tBea, tCora, tDora, tEva][nextIdx], { accept: true, joinOrganization: true });
  const tick1 = await networkTickOnce();
  const afterTick = (await q<{ status: string }>(`SELECT status FROM network_applications WHERE id = $1`, [appsO2[nextIdx]])).rows[0].status;
  check("O4. Sin respuesta a tiempo: 409 NETWORK_ACCEPTANCE_EXPIRED y la tarea la vence (plaza libre)", late.body.error === "NETWORK_ACCEPTANCE_EXPIRED" && afterTick === "EXPIRED" && (tick1?.selectionsExpired ?? 0) >= 1, [late.body, afterTick, tick1]);

  // --- Aceptar y contratar: Care y Network -------------------------------------------------------------------------------
  const selAna = await call("POST", `/organizations/${A}/network/applications/${app1}/decision`, tA, { action: "SELECT" });
  const noJoin = await call("POST", `/me/network/applications/${app1}/respond`, tAna, { accept: true });
  const withContact = await call("POST", `/me/network/applications/${app1}/respond`, tAna, { accept: true, joinOrganization: true, sharePhone: true });
  const hireEarly = await call("POST", `/organizations/${A}/network/applications/${app1}/hire`, tA);
  const membQ = `SELECT om.status AS om, EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.organization_membership_id = om.id AND r.code = 'WORKER') AS role,
      (SELECT status::text FROM organization_worker_memberships WHERE worker_id = $2 AND organization_id = $3) AS owm,
      (SELECT hired_at IS NOT NULL FROM organization_worker_memberships WHERE worker_id = $2 AND organization_id = $3) AS hired
      FROM organization_memberships om WHERE om.user_id = $1 AND om.organization_id = $3`;
  const acc = await call("POST", `/me/network/applications/${app1}/respond`, tAna, { accept: true, joinOrganization: true });
  const consentRow = (await q<{ c: boolean; at: boolean }>(`SELECT join_consent c, join_consented_at IS NOT NULL at FROM network_applications WHERE id = $1`, [app1])).rows[0];
  const membBefore = (await q(membQ, [ana.id, ana.worker, A])).rows.length;
  const owmBefore = (await q<{ n: string }>(`SELECT count(*) n FROM organization_worker_memberships WHERE worker_id = $1 AND organization_id = $2`, [ana.worker, A])).rows[0].n;
  const appsAfterAcc = await call("GET", `/organizations/${A}/network/offers/${o1}/applications`, tA);
  const contactA = await call("GET", `/organizations/${A}/network/applications/${app1}/contact`, tA);
  const hire = await call("POST", `/organizations/${A}/network/applications/${app1}/hire`, tA);
  const memb = (await q<{ om: string; role: boolean; owm: string; hired: boolean }>(membQ, [ana.id, ana.worker, A])).rows[0];
  const o1Row = (await q<{ status: string; refs: string }>(`SELECT status, (SELECT count(*) FROM network_application_credentials WHERE application_id = $2)::text AS refs FROM network_offers WHERE id = $1`, [o1, app1])).rows[0];
  const credsAfter = await call("GET", `/organizations/${A}/network/applications/${app1}/credentials`, tA);
  check("O5. Care y Network: aceptar exige el consentimiento expreso para unirse (nada marcado) y nunca comparte contacto; aceptar NO crea membresía; la membresía, el rol WORKER y la relación de personal se crean solo al confirmar la contratación (IN_ETNARA); oferta cubierta; fin del acceso a credenciales",
    selAna.body.status === "SELECTED" && noJoin.body.error === "NETWORK_JOIN_REQUIRED" && withContact.body.error === "NETWORK_CONTACT_NOT_APPLICABLE"
      && hireEarly.body.error === "NETWORK_APPLICATION_STATE" && acc.body.status === "ACCEPTED" && consentRow.c && consentRow.at
      && membBefore === 0 && owmBefore === "0" && appsAfterAcc.body.items?.find((x: Json) => x.id === app1)?.joinConsent === true
      && contactA.status === 404 && hire.body.hireMode === "IN_ETNARA" && memb?.om === "active" && memb.role && memb.owm === "active" && memb.hired
      && o1Row.status === "FILLED" && o1Row.refs === "0" && (credsAfter.body.items ?? []).length === 0,
    [selAna.body, noJoin.body.error, withContact.body.error, hireEarly.body.error, acc.body, consentRow, membBefore, owmBefore, contactA.status, hire.body, memb, o1Row]);
  // Sin consentimiento de unión (aceptó cuando la organización no tenía Care) no se puede crear la membresía.
  {
    const r = await q<{ id: string }>(`INSERT INTO network_applications (offer_id, organization_id, worker_id, user_id, status, selected_at, acceptance_deadline, accepted_at, accept_mode)
        VALUES ($1,$2,$3,$4,'ACCEPTED',now(),now() + interval '1 hour',now(),'IN_ETNARA') RETURNING id`, [o2, A, dan.worker, dan.id]);
    const noConsentHire = await call("POST", `/organizations/${A}/network/applications/${r.rows[0].id}/hire`, tA);
    const evaMemb = (await q<{ n: string }>(`SELECT count(*) n FROM organization_memberships WHERE user_id = $1 AND organization_id = $2`, [dan.id, A])).rows[0].n;
    await q(`DELETE FROM network_applications WHERE id = $1`, [r.rows[0].id]);
    check("O5b. Con Care, confirmar una contratación sin el consentimiento de unión se rechaza (409) y no crea membresía",
      noConsentHire.status === 409 && noConsentHire.body.error === "NETWORK_JOIN_CONSENT_REQUIRED" && evaMemb === "0", [noConsentHire.body, evaMemb]);
  }

  // --- Solo Network: contratación externa y contacto voluntario --------------------------------------------------------
  const oN = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Relevo de fin de semana", seats: 2, payType: "PER_SHIFT", payAmountCents: 9000 }))).body.id as string;
  const pubN = await call("POST", `/organizations/${N}/network/offers/${oN}/publish`, tN, {});
  const apN = (await call("POST", `/me/network/offers/${oN}/applications`, tBea, {})).body.id as string;
  const apN2 = (await call("POST", `/me/network/offers/${oN}/applications`, tCora, {})).body.id as string;
  await call("POST", `/organizations/${N}/network/applications/${apN}/decision`, tN, { action: "SELECT" });
  const joinN = await call("POST", `/me/network/applications/${apN}/respond`, tBea, { accept: true, joinOrganization: true });
  const accN = await call("POST", `/me/network/applications/${apN}/respond`, tBea, { accept: true, sharePhone: true });
  const contactN = await call("GET", `/organizations/${N}/network/applications/${apN}/contact`, tN);
  const hireN = await call("POST", `/organizations/${N}/network/applications/${apN}/hire`, tN);
  const membN = (await q<{ n: string }>(`SELECT count(*) n FROM organization_memberships WHERE organization_id = $1 AND user_id = $2`, [N, bea.id])).rows[0].n
    + (await q<{ c: boolean }>(`SELECT join_consent c FROM network_applications WHERE id = $1`, [apN])).rows[0].c;
  const beaPhones = (await q<{ cp: string; up: string }>(`SELECT pp.contact_phone cp, u.phone up FROM worker_professional_profiles pp JOIN workers w ON w.id = pp.worker_id JOIN users u ON u.id = w.user_id WHERE w.id = $1`, [bea.worker])).rows[0];
  check("A1a. Teléfono compartido = el de contacto del perfil profesional (194); el teléfono de la cuenta nunca sale",
    contactN.body.contact?.phone === beaPhones.cp && contactN.body.contact?.phone !== beaPhones.up && !JSON.stringify(contactN.body).includes(beaPhones.up), [contactN.body, beaPhones.cp === beaPhones.up]);
  const rej = await call("POST", `/organizations/${N}/network/applications/${apN2}/decision`, tN, { action: "REJECT" });
  const rejNote = (await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE user_id = $1 AND notification_type = 'NETWORK_APPLICATION_REJECTED'`, [cora.id])).rows[0].n;
  check("O6. Solo Network: no hay unión; la cuidadora comparte solo lo que marca (teléfono sí, correo no); contratación EXTERNAL sin membresía; rechazo con aviso",
    pubN.status === 200 && joinN.body.error === "NETWORK_JOIN_NOT_APPLICABLE" && accN.body.status === "ACCEPTED" && /^787555/.test(contactN.body.contact?.phone ?? "")
      && contactN.body.contact?.email === null && hireN.body.hireMode === "EXTERNAL" && membN === "0false" && rej.body.status === "REJECTED" && rejNote === "1",
    [pubN.status, joinN.body.error, accN.body, contactN.body, hireN.body, membN, rej.body, rejNote]);

  // --- Aislamiento -------------------------------------------------------------------------------------------------------
  const crossOffer = await call("GET", `/organizations/${A}/network/offers/${oN}`, tA);
  const crossApps = await call("GET", `/organizations/${A}/network/offers/${oN}/applications`, tA);
  const crossDecide = await call("POST", `/organizations/${A}/network/applications/${apN2}/decision`, tA, { action: "SHORTLIST" });
  const crossWithdraw = await call("POST", `/me/network/applications/${app1}/withdraw`, tBea);
  const crossRespond = await call("POST", `/me/network/applications/${apN}/respond`, tCora, { accept: false });
  check("X1. Una organización no ve ni decide sobre ofertas o solicitudes de otra; una cuidadora no toca solicitudes ajenas",
    [crossOffer, crossApps, crossDecide, crossWithdraw, crossRespond].every((r) => r.status === 404), [crossOffer.status, crossApps.status, crossDecide.status, crossWithdraw.status, crossRespond.status]);

  // --- Contratación atómica bajo concurrencia (Care y Network) -----------------------------------------------------
  {
    const fay = await caregiver("fay", "Fay Ficticia"); const tFay = await login(fay.email);
    const o5 = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ title: "Oferta concurrente uno", seats: 2 }))).body.id as string;
    const o6 = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ title: "Oferta concurrente dos", seats: 1, startsAt: day(4, 8), endsAt: day(4, 16) }))).body.id as string;
    await call("POST", `/organizations/${A}/network/offers/${o5}/publish`, tA, {}); await call("POST", `/organizations/${A}/network/offers/${o6}/publish`, tA, {});
    const a5 = (await call("POST", `/me/network/offers/${o5}/applications`, tFay, {})).body.id as string;
    const a6 = (await call("POST", `/me/network/offers/${o6}/applications`, tFay, {})).body.id as string;
    for (const a of [a5, a6]) {
      await call("POST", `/organizations/${A}/network/applications/${a}/decision`, tA, { action: "SELECT" });
      await call("POST", `/me/network/applications/${a}/respond`, tFay, { accept: true, joinOrganization: true });
    }
    const hires = await Promise.all([a5, a5, a5, a6, a6, a6].map((a) => call("POST", `/organizations/${A}/network/applications/${a}/hire`, tA)));
    const rowsHire = (await q<{ om: string; roles: string; owm: string; hired5: string; hired6: string }>(`SELECT
        (SELECT count(*) FROM organization_memberships WHERE user_id = $1 AND organization_id = $3)::text om,
        (SELECT count(*) FROM user_roles ur JOIN organization_memberships m ON m.id = ur.organization_membership_id JOIN roles r ON r.id = ur.role_id
          WHERE m.user_id = $1 AND m.organization_id = $3 AND r.code = 'WORKER')::text roles,
        (SELECT count(*) FROM organization_worker_memberships WHERE worker_id = $2 AND organization_id = $3)::text owm,
        (SELECT status FROM network_applications WHERE id = $4) hired5, (SELECT status FROM network_applications WHERE id = $5) hired6`, [fay.id, fay.worker, A, a5, a6])).rows[0];
    const ok5 = hires.slice(0, 3).filter((r) => r.status === 200).length, ok6 = hires.slice(3).filter((r) => r.status === 200).length;
    check("O7. 6 confirmaciones simultáneas (3 por solicitud, misma persona en 2 ofertas): exactamente 1 por solicitud; 1 membresía, 1 rol WORKER y 1 relación de personal; las demás 409 sin efectos",
      ok5 === 1 && ok6 === 1 && hires.filter((r) => r.status === 409 && r.body.error === "NETWORK_APPLICATION_STATE").length === 4
        && rowsHire.om === "1" && rowsHire.roles === "1" && rowsHire.owm === "1" && rowsHire.hired5 === "HIRED" && rowsHire.hired6 === "HIRED",
      [hires.map((r) => r.status), rowsHire]);
    // Atomicidad: si una pieza falla, no queda nada a medias (la membresía, el rol y el personal se deshacen con la transacción).
    const gina = await caregiver("gina", "Gina Ficticia"); const tGina = await login(gina.email);
    const a7 = (await call("POST", `/me/network/offers/${o5}/applications`, tGina, {})).body.id as string;
    await call("POST", `/organizations/${A}/network/applications/${a7}/decision`, tA, { action: "SELECT" });
    await call("POST", `/me/network/applications/${a7}/respond`, tGina, { accept: true, joinOrganization: true });
      await q(`CREATE OR REPLACE FUNCTION public.zz_test_198_fail_owm() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'TEST_198_FORCED_FAILURE'; END $f$`);
    await q(`CREATE TRIGGER zz_test_198_fail_owm BEFORE INSERT ON organization_worker_memberships FOR EACH ROW WHEN (NEW.worker_id = '${gina.worker}') EXECUTE FUNCTION public.zz_test_198_fail_owm()`);
    const failHire = await call("POST", `/organizations/${A}/network/applications/${a7}/hire`, tA);
    await q(`DROP TRIGGER zz_test_198_fail_owm ON organization_worker_memberships`); await q(`DROP FUNCTION public.zz_test_198_fail_owm()`);
    const leftovers = (await q<{ om: string; st: string }>(`SELECT (SELECT count(*) FROM organization_memberships WHERE user_id = $1 AND organization_id = $2)::text om,
        (SELECT status FROM network_applications WHERE id = $3) st`, [gina.id, A, a7])).rows[0];
    const errIdx = errors500.findIndex((e) => e.includes("/hire"));
    if (failHire.status === 500 && errIdx >= 0) errors500.splice(errIdx, 1); // fallo forzado a propósito: no cuenta para Z2
    check("O8. Atómica: un fallo forzado al crear la relación de personal deshace todo (sin membresía ni rol, la solicitud sigue ACCEPTED)",
      failHire.status === 500 && leftovers.om === "0" && leftovers.st === "ACCEPTED", [failHire.status, leftovers]);
  }

  // --- Reportes ----------------------------------------------------------------------------------------------------------
  const o3 = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ title: "Oferta para reportar" }))).body.id as string;
  await call("POST", `/organizations/${A}/network/offers/${o3}/publish`, tA, {});
  const rNote = await call("POST", `/me/network/offers/${o3}/flags`, tAna, { reason: "ASKS_FOR_MONEY", note: "Piden depositar al 787-555-0000" });
  const r1 = await call("POST", `/me/network/offers/${o3}/flags`, tAna, { reason: "ASKS_FOR_MONEY" });
  const rDup = await call("POST", `/me/network/offers/${o3}/flags`, tAna, { reason: "OTHER" });
  const r2 = await call("POST", `/me/network/offers/${o3}/flags`, tBea, { reason: "PAY_MISLEADING" });
  const st2 = (await q<{ status: string }>(`SELECT status FROM network_offers WHERE id = $1`, [o3])).rows[0].status;
  const r3 = await call("POST", `/me/network/offers/${o3}/flags`, tCora, { reason: "FAKE_ORGANIZATION" });
  const st3 = (await q<{ status: string; paused_reason: string }>(`SELECT status, paused_reason FROM network_offers WHERE id = $1`, [o3])).rows[0];
  const hidden = await call("GET", "/me/network/offers", tDora);
  const reports = await call("GET", "/platform/network/flags?status=PENDING", tC);
  const reportsByOrg = await call("GET", "/platform/network/flags", tA);
  check("R1. Reportes: uno por cuenta; nota sin datos personales; a los 3 de cuentas distintas la oferta se pausa y deja de verse; solo Central ve la cola (sin quién reportó)",
    rNote.status === 422 && r1.status === 201 && rDup.body.error === "NETWORK_ALREADY_REPORTED" && r2.status === 201 && st2 === "PUBLISHED" && r3.status === 201
      && st3.status === "PAUSED" && st3.paused_reason === "REPORTS" && !(hidden.body.items ?? []).some((x: Json) => x.id === o3)
      && reports.body.items?.length === 3 && !JSON.stringify(reports.body).includes(ana.id) && !JSON.stringify(reports.body).includes("@") && reportsByOrg.status === 403,
    [rNote.status, r1.status, rDup.body.error, st2, st3, reports.body.items?.length, reportsByOrg.status]);
  const dismiss = await call("POST", `/platform/network/flags/${reports.body.items[0].id}/review`, tC, { decision: "DISMISSED", reason: "Descartado en la prueba de N1 (213)" });
  const st4 = (await q<{ status: string }>(`SELECT status FROM network_offers WHERE id = $1`, [o3])).rows[0].status;
  const uphold = await call("POST", `/platform/network/flags/${reports.body.items[1].id}/review`, tC, { decision: "UPHELD", reason: "Mantenido en la prueba de N1 (213)" });
  const st5 = (await q<{ status: string; closed_reason: string; pending: string }>(`SELECT status, closed_reason, (SELECT count(*) FROM network_offer_reports WHERE offer_id = $1 AND status = 'PENDING')::text AS pending FROM network_offers WHERE id = $1`, [o3])).rows[0];
  check("R2. Central descarta (vuelve a publicarse bajo el umbral) o confirma (se cierra y resuelve todo lo pendiente)",
    dismiss.status === 200 && st4 === "PUBLISHED" && uphold.status === 200 && st5.status === "CLOSED" && st5.closed_reason === "CENTRAL" && st5.pending === "0", [st4, st5]);

  // --- Identidad revocada y Network apagado ------------------------------------------------------------------------------
  const o4 = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ title: "Oferta para pausar" }))).body.id as string;
  await call("POST", `/organizations/${A}/network/offers/${o4}/publish`, tA, {});
  const revoke = await call("POST", `/platform/organizations/${A}/network-identity/revoke`, tC, { reason: "Documento del representante vencido (prueba)" });
  const st6 = (await q<{ status: string; paused_reason: string }>(`SELECT status, paused_reason FROM network_offers WHERE id = $1`, [o4])).rows[0];
  const resumeNo = await call("POST", `/organizations/${A}/network/offers/${o4}/resume`, tA);
  await call("POST", `/platform/organizations/${A}/network-identity`, tC, { evidence });
  const resumeOk = await call("POST", `/organizations/${A}/network/offers/${o4}/resume`, tA);
  const history = await call("GET", `/platform/organizations/${A}/network-identity`, tC);
  check("I1. Revocar la identidad pausa sus ofertas; no se reanudan sin una verificación vigente; queda el historial con responsable y motivo",
    revoke.body.offersPaused >= 1 && st6.status === "PAUSED" && st6.paused_reason === "IDENTITY" && resumeNo.body.error === "NETWORK_IDENTITY_REQUIRED" && resumeOk.status === 200
      && history.body.items?.length >= 2 && history.body.items.some((h: Json) => h.revokeReason === "Documento del representante vencido (prueba)" && h.revokedByEmail === central.email),
    [revoke.body, st6, resumeNo.body.error, resumeOk.status, history.body.items?.length]);
  // Aviso 30 días antes del vencimiento de la identidad (una sola vez) y pausa al vencer.
  await q(`UPDATE organization_identity_verifications SET expires_on = (now() AT TIME ZONE 'America/Puerto_Rico')::date + 20 WHERE organization_id = $1 AND revoked_at IS NULL`, [N]);
  const tickN1 = await networkTickOnce(); const tickN2 = await networkTickOnce();
  const expNotes = (await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE user_id = $1 AND notification_type = 'NETWORK_IDENTITY_EXPIRING'`, [adminN.id])).rows[0].n;
  check("I2. Identidad por vencer: un solo aviso a la administración 30 días antes (no se repite)",
    (tickN1?.identityExpiryNotices ?? 0) >= 1 && (tickN2?.identityExpiryNotices ?? 0) === 0 && expNotes === "1", [tickN1, tickN2, expNotes]);
  const offN = await call("PUT", `/platform/organizations/${A}/products`, tC, { care: true, network: false, reason: "Apagar Network de prueba" });
  const st7 = (await q<{ status: string; paused_reason: string }>(`SELECT status, paused_reason FROM network_offers WHERE id = $1`, [o4])).rows[0];
  const orgOff = await call("GET", `/organizations/${A}/network/offers`, tA);
  const cgOff = await call("GET", "/me/network/offers", tDora);
  check("N1. Central apaga Network: sus ofertas se pausan, la organización recibe 403 PRODUCT_NOT_AVAILABLE y la cuidadora deja de verlas",
    offN.status === 200 && st7.status === "PAUSED" && st7.paused_reason === "NETWORK_OFF" && orgOff.status === 403 && orgOff.body.error === "PRODUCT_NOT_AVAILABLE"
      && !(cgOff.body.items ?? []).some((x: Json) => x.id === o4), [offN.status, st7, orgOff.body.error]);

  // --- Vencimiento de ofertas -------------------------------------------------------------------------------------------
  const apX = (await call("POST", `/me/network/offers/${oN}/applications`, tDora, {})).body.id as string;
  await q(`UPDATE network_offers SET expires_at = now() - interval '1 minute' WHERE id = $1`, [oN]);
  const tick2 = await networkTickOnce();
  const stN = (await q<{ o: string; a: string; hired: string }>(`SELECT (SELECT status FROM network_offers WHERE id = $1) o, (SELECT status FROM network_applications WHERE id = $2) a, (SELECT status FROM network_applications WHERE id = $3) hired`, [oN, apX, apN])).rows[0];
  check("E1. Al vencer la oferta: estado EXPIRED, solicitudes abiertas vencidas con aviso, la contratación confirmada se conserva",
    (tick2?.offersExpired ?? 0) >= 1 && stN.o === "EXPIRED" && stN.a === "EXPIRED" && stN.hired === "HIRED", [tick2, stN]);

  // ================================================================================================================
  // Hallazgos de la revisión independiente R3 (A1, A2, M1–M4, B1–B8). Cuentas ficticias; cada hallazgo con su prueba.
  // ================================================================================================================
  {
    const st = async (id: string) => (await q<{ status: string; paused_reason: string | null }>(`SELECT status, paused_reason FROM network_offers WHERE id = $1`, [id])).rows[0];
    const appSt = async (id: string) => (await q<Json>(`SELECT status, share_phone, share_email, join_consent, accept_mode FROM network_applications WHERE id = $1`, [id])).rows[0];
    const apply = async (offer: string, tok: string, body: Json = {}) => (await call("POST", `/me/network/offers/${offer}/applications`, tok, body));
    const textProblem = async (t: string) => (await q<{ p: string | null }>(`SELECT app_network_text_problem($1, NULL) p`, [t])).rows[0].p;

    // B2: filtro de contenido reforzado (correos deletreados, @usuario, separadores, siglas de salud como palabra completa).
    const b2bad = await Promise.all(["Escribe a ana arroba gmail punto com", "Sígueme en @cuidadora_pr", "Llama al 787/555/1234", "Llama al 787_555_1234",
      "Paciente con ELA", "Persona con VIH en casa", "Antecedente de ACV",
      "Contacto ana@gmail", "ana [at] gmail [dot] com", "ana(at)gmail(dot)com", "ana @ gmail . com", "IG: cuidadora_pr", "Paciente con E.L.A."].map(textProblem));
    const b2ok = await Promise.all(["Elaborar comidas sencillas y acompañar", "Vela por su seguridad durante la noche", "Relevo de fin de semana", "Horario de 8 a.m. a 4 p.m."].map(textProblem));
    check("B2. Filtro: rechaza correo deletreado, espaciado o entre corchetes, @usuario y «IG:», teléfonos con / o _ y siglas de salud (ELA, E.L.A., VIH, ACV) como palabra completa; «elaborar», «vela» y «a.m.» pasan",
      JSON.stringify(b2bad) === JSON.stringify(["EMAIL", "HANDLE", "PHONE", "PHONE", "HEALTH", "HEALTH", "HEALTH", "EMAIL", "EMAIL", "EMAIL", "EMAIL", "HANDLE", "HEALTH"]) && b2ok.every((x) => x === null), [b2bad, b2ok]);

    // B5: la tarea periódica no hace nada con SHIFT_BOARD apagado, aunque se llame directamente.
    await setSwitch("SHIFT_BOARD", false);
    const tickOff = (await q<{ r: Json }>(`SELECT app_network_tick() r`)).rows[0].r;
    await setSwitch("SHIFT_BOARD", true);
    check("B5. Con SHIFT_BOARD apagado la tarea periódica no cambia nada", tickOff?.skipped === true, tickOff);

    // Organización Z (Care y Network). B7: la identidad exige vencimiento, como máximo a 5 años.
    const Z = await org(`Agencia Z Care y Network ${tag}`);
    const adminZ = await user("adminz"); await member(adminZ, Z, ["ORGANIZATION_ADMIN"]); const tZ = await login(adminZ.email);
    await call("PUT", `/platform/organizations/${Z}/products`, tC, { care: true, network: true, reason: "Agencia Z de prueba de hallazgos" });
    const noExpiry = [{ type: "MERCHANT_REGISTRY", issuer: "Hacienda", refLast4: "1234" }, { type: "REPRESENTATIVE_ID", issuer: "DTOP", refLast4: "9876" }];
    const idNoExp = await call("POST", `/platform/organizations/${Z}/network-identity`, tC, { evidence: noExpiry });
    const idFar = await call("POST", `/platform/organizations/${Z}/network-identity`, tC, { evidence: [{ ...noExpiry[0], expiresOn: "2040-01-01" }, noExpiry[1]] });
    const idZ = await call("POST", `/platform/organizations/${Z}/network-identity`, tC, { evidence });
    check("B7. Identidad sin vencimiento o con vencimiento a más de 5 años: 400 NETWORK_IDENTITY_EXPIRY_REQUIRED; con vencimiento válido se registra",
      idNoExp.status === 400 && idNoExp.body.error === "NETWORK_IDENTITY_EXPIRY_REQUIRED" && idFar.status === 400 && idFar.body.error === "NETWORK_IDENTITY_EXPIRY_REQUIRED" && idZ.status === 201,
      [idNoExp.status, idNoExp.body.error, idFar.status, idZ.status]);
    const mk = async (over: Json = {}) => { const id = (await call("POST", `/organizations/${Z}/network/offers`, tZ, offerBody(over))).body.id as string; await call("POST", `/organizations/${Z}/network/offers/${id}/publish`, tZ, {}); return id; };

    // B1: límite de borradores (100) y límite de escrituras por sesión en las rutas de Network.
    const draft0 = (await call("POST", `/organizations/${Z}/network/offers`, tZ, offerBody({ title: "Borrador base de prueba" }))).body.id as string;
    const cols = (await q<{ c: string }>(`SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) c FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'network_offers' AND column_name <> 'id' AND is_generated = 'NEVER' AND column_default IS DISTINCT FROM 'gen_random_uuid()'`)).rows[0].c;
    await q(`INSERT INTO network_offers (${cols}) SELECT ${cols} FROM network_offers, generate_series(1, 99) WHERE id = $1`, [draft0]);
    const draftLim = await call("POST", `/organizations/${Z}/network/offers`, tZ, offerBody({ title: "Borrador número ciento uno" }));
    await q(`DELETE FROM network_offers WHERE organization_id = $1 AND status = 'DRAFT'`, [Z]);
    const flood = await caregiver("flood", "Flor Ficticia"); const tFlood = await login(flood.email);
    const floodRes: number[] = [];
    for (let i = 0; i < 121; i++) floodRes.push((await call("POST", `/me/network/applications/${randomUUID()}/withdraw`, tFlood)).status);
    check("B1. Más de 100 borradores: 409 NETWORK_DRAFT_LIMIT; más de 120 escrituras por minuto en Network: 429",
      draftLim.status === 409 && draftLim.body.error === "NETWORK_DRAFT_LIMIT" && floodRes.slice(0, 120).every((x) => x === 404) && floodRes[120] === 429,
      [draftLim.status, draftLim.body.error, floodRes.slice(118)]);

    // A2: oferta pausada (organización solo Network, con contacto). Nada nuevo avanza; retirar, declinar y revocar sí.
    const hana = await caregiver("hana", "Hana Ficticia"), ivy = await caregiver("ivy", "Ivy Ficticia"), jo = await caregiver("jo", "Jo Ficticia"), kim = await caregiver("kim", "Kim Ficticia");
    const [tHana, tIvy, tJo, tKim] = [await login(hana.email), await login(ivy.email), await login(jo.email), await login(kim.email)];
    const oP = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta con solicitudes para pausar", seats: 3 }))).body.id as string;
    await call("POST", `/organizations/${N}/network/offers/${oP}/publish`, tN, {});
    const joCred = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, expires_at) SELECT $1, id, 'Cruz Roja', '2030-01-01' FROM credential_types WHERE code='CPR' RETURNING id`, [jo.worker])).rows[0].id;
    const aH = (await apply(oP, tHana)).body.id as string, aI = (await apply(oP, tIvy)).body.id as string;
    const aJ = (await apply(oP, tJo, { credentialIds: [joCred], consentVersion: "2027-01" })).body.id as string;
    for (const a of [aH, aI]) await call("POST", `/organizations/${N}/network/applications/${a}/decision`, tN, { action: "SELECT" });
    await call("POST", `/me/network/applications/${aI}/respond`, tIvy, { accept: true, sharePhone: true });
    const credsOpen = await call("GET", `/organizations/${N}/network/applications/${aJ}/credentials`, tN);
    const contactOpen = await call("GET", `/organizations/${N}/network/applications/${aI}/contact`, tN);
    const cPause = await call("POST", `/platform/network/offers/${oP}/action`, tC, { action: "PAUSE", reason: "Pausa de prueba por Central (R3)" });
    const pApply = await apply(oP, tKim);
    const pAccept = await call("POST", `/me/network/applications/${aH}/respond`, tHana, { accept: true, shareEmail: true });
    const pContact = await call("GET", `/organizations/${N}/network/applications/${aI}/contact`, tN);
    const pCreds = await call("GET", `/organizations/${N}/network/applications/${aJ}/credentials`, tN);
    const pHire = await call("POST", `/organizations/${N}/network/applications/${aI}/hire`, tN);
    const pSelect = await call("POST", `/organizations/${N}/network/applications/${aJ}/decision`, tN, { action: "SELECT" });
    const ivyApps = await call("GET", "/me/network/applications", tIvy);
    const ivyItem = (ivyApps.body.items ?? []).find((x: Json) => x.id === aI) ?? {};
    const blocked = [pApply, pAccept, pContact, pCreds, pHire, pSelect];
    check("A2a. Oferta pausada: no se solicita, no se acepta, no se divulga el contacto, no se leen credenciales, no se selecciona ni se confirma la contratación (409 NETWORK_OFFER_PAUSED); la cuidadora ve que está pausada",
      credsOpen.status === 200 && contactOpen.status === 200 && cPause.status === 200 && blocked.every((r) => r.status === 409 && r.body.error === "NETWORK_OFFER_PAUSED")
        && ivyItem.offerPaused === true && ivyItem.offerActionable === false,
      [credsOpen.status, contactOpen.status, cPause.status, blocked.map((r) => `${r.status}:${r.body.error}`), ivyItem.offerPaused, ivyItem.offerActionable]);
    const pRevoke = await call("POST", `/me/network/applications/${aI}/revoke-consent`, tIvy);
    const pWithdraw = await call("POST", `/me/network/applications/${aJ}/withdraw`, tJo);
    const pDecline = await call("POST", `/me/network/applications/${aH}/respond`, tHana, { accept: false });
    const ivyRow = await appSt(aI);
    const revokeOther = await call("POST", `/me/network/applications/${aI}/revoke-consent`, tKim);
    check("A2b. Con la oferta pausada la cuidadora sí retira su solicitud, declina la selección y revoca el consentimiento (contacto ya no compartido); nadie revoca por otra",
      pRevoke.status === 200 && pRevoke.body.status === "CONSENT_REVOKED" && pWithdraw.status === 200 && pDecline.body.status === "DECLINED" && ivyRow.status === "ACCEPTED" && ivyRow.share_phone === false
        && ivyRow.share_email === false && revokeOther.status === 404, [pRevoke.status, pWithdraw.status, pDecline.body, ivyRow, revokeOther.status]);
    await call("POST", `/platform/network/offers/${oP}/action`, tC, { action: "RESUME", reason: "Reanudar tras la prueba (R3)" });
    const contactRevoked = await call("GET", `/organizations/${N}/network/applications/${aI}/contact`, tN);
    const hireRevoked = await call("POST", `/organizations/${N}/network/applications/${aI}/hire`, tN);
    check("A2c. Reanudada: tras revocar, el contacto ya no se divulga (404) y la contratación externa se confirma sin datos de contacto",
      contactRevoked.status === 404 && hireRevoked.body.hireMode === "EXTERNAL", [contactRevoked.status, hireRevoked.body]);

    // F1 y F2 (R3-4): reportes sobre una vencida con aceptación viva; Central retiene una pausada por otro motivo.
    {
      const vc = await caregiver("vc", "Vc Ficticia"); const tVc = await login(vc.email);
      const oF = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta vencida con aceptación viva", seats: 2 }))).body.id as string;
      await call("POST", `/organizations/${N}/network/offers/${oF}/publish`, tN, {});
      const aVc = (await apply(oF, tVc)).body.id as string;
      await call("POST", `/organizations/${N}/network/applications/${aVc}/decision`, tN, { action: "SELECT" });
      await call("POST", `/me/network/applications/${aVc}/respond`, tVc, { accept: true, shareEmail: true });
      await q(`UPDATE network_offers SET expires_at = now() - interval '1 minute' WHERE id = $1`, [oF]);
      await networkTickOnce();
      const fExpired = await st(oF);
      const fOpen = await call("GET", `/organizations/${N}/network/applications/${aVc}/contact`, tN);
      const fr = [await caregiver("fr1", "Fr Uno"), await caregiver("fr2", "Fr Dos"), await caregiver("fr3", "Fr Tres")];
      const frTok = [await login(fr[0].email), await login(fr[1].email), await login(fr[2].email)];
      const frs: Json[] = []; for (const t of frTok) { const r = await call("POST", `/me/network/offers/${oF}/flags`, t, { reason: "ASKS_FOR_MONEY" }); frs.push({ s: r.status, b: r.body }); }
      const fAfterReports = await st(oF);
      const fStill = await call("GET", `/organizations/${N}/network/applications/${aVc}/contact`, tN);
      const fQueue = ((await call("GET", "/platform/network/flags?status=PENDING", tC)).body.items ?? []).filter((x: Json) => x.offerId === oF);
      // Vencida SIN aceptaciones: la denuncia responde exactamente igual (no revela si hay aceptaciones activas).
      const oE2 = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta vencida sin aceptaciones" }))).body.id as string;
      await call("POST", `/organizations/${N}/network/offers/${oE2}/publish`, tN, {});
      await q(`UPDATE network_offers SET expires_at = now() - interval '1 minute' WHERE id = $1`, [oE2]);
      await networkTickOnce();
      const e2 = await call("POST", `/me/network/offers/${oE2}/flags`, frTok[0], { reason: "ASKS_FOR_MONEY" });
      const e2St = await st(oE2);
      check("F1 (decisión 12-dic). Una oferta vencida se puede denunciar tenga o no aceptaciones activas, con la misma respuesta; las denuncias van a Central y no la retienen solas: la contratación pendiente sigue disponible",
        fExpired.status === "EXPIRED" && fOpen.status === 200 && frs.every((x) => x.s === 201) && e2.status === 201
          && JSON.stringify(Object.keys(e2.body).sort()) === JSON.stringify(Object.keys(frs[0].b).sort()) && e2St.status === "EXPIRED"
          && fAfterReports.status === "EXPIRED" && fStill.status === 200 && fQueue.length === 3,
        [fExpired, fOpen.status, frs.map((x) => x.s), e2.status, e2St, fAfterReports, fStill.status, fQueue.length]);
      // Central sí puede retener de inmediato una vencida con aceptación viva; al liberarla vuelve a EXPIRED.
      const fPause = await call("POST", `/platform/network/offers/${oF}/action`, tC, { action: "PAUSE", reason: "Central revisa denuncias de una vencida (12-dic)" });
      const fHeld = await st(oF);
      const fBlocked = await call("GET", `/organizations/${N}/network/applications/${aVc}/contact`, tN);
      const fHireBlocked = await call("POST", `/organizations/${N}/network/applications/${aVc}/hire`, tN);
      await networkTickOnce();
      const fHeldAfterTick = await st(oF);
      const fRelease = await call("POST", `/platform/network/offers/${oF}/action`, tC, { action: "RESUME", reason: "Liberar tras revisión (12-dic)" });
      const fAfter = await st(oF);
      check("F1b. Central retiene de inmediato una vencida con aceptación viva (contacto y contratación bloqueados; la tarea no la libera); al liberarla vuelve a EXPIRED",
        fPause.status === 200 && fHeld.status === "PAUSED" && fHeld.paused_reason === "CENTRAL" && fBlocked.status === 409 && fHireBlocked.status === 409
          && fHeldAfterTick.status === "PAUSED" && fRelease.status === 200 && fAfter.status === "EXPIRED",
        [fPause.status, fHeld, fBlocked.status, fHireBlocked.status, fHeldAfterTick, fRelease.status, fAfter]);
      const oG = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta pausada por identidad que Central retiene" }))).body.id as string;
      await call("POST", `/organizations/${N}/network/offers/${oG}/publish`, tN, {});
      await q(`UPDATE network_offers SET status = 'PAUSED', paused_reason = 'IDENTITY', paused_at = now() WHERE id = $1`, [oG]);
      const gPause = await call("POST", `/platform/network/offers/${oG}/action`, tC, { action: "PAUSE", reason: "Retención de Central sobre pausada (R3-4)" });
      const gSt = await st(oG);
      const gResume = await call("POST", `/organizations/${N}/network/offers/${oG}/resume`, tN);
      check("F2 (R3-4). Central retiene una oferta ya pausada por otro motivo (pasa a CENTRAL) y la organización no puede reanudarla",
        gPause.status === 200 && gSt.status === "PAUSED" && gSt.paused_reason === "CENTRAL" && gResume.status === 409, [gPause.status, gSt, gResume.status]);
    }

    // R3-2 N1: una pausa de Central no se pierde al vencer la oferta.
    {
      const sa = await caregiver("sa", "Sa Ficticia"), ta = await caregiver("ta", "Ta Ficticia"); const [tSa, tTa] = [await login(sa.email), await login(ta.email)];
      const oX = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta pausada que vence", seats: 2 }))).body.id as string;
      await call("POST", `/organizations/${N}/network/offers/${oX}/publish`, tN, {});
      const aSa = (await apply(oX, tSa)).body.id as string, aTa = (await apply(oX, tTa)).body.id as string;
      await call("POST", `/organizations/${N}/network/applications/${aSa}/decision`, tN, { action: "SELECT" });
      await call("POST", `/me/network/applications/${aSa}/respond`, tSa, { accept: true, shareEmail: true });
      await call("POST", `/platform/network/offers/${oX}/action`, tC, { action: "PAUSE", reason: "Posible fraude: pausa de Central (R3-2)" });
      await q(`UPDATE network_offers SET expires_at = now() - interval '1 minute' WHERE id = $1`, [oX]);
      const tickX = await networkTickOnce();
      const stX = await st(oX);
      const xContact = await call("GET", `/organizations/${N}/network/applications/${aSa}/contact`, tN);
      const xHire = await call("POST", `/organizations/${N}/network/applications/${aSa}/hire`, tN);
      const taSt = (await appSt(aTa)).status;
      const xClose = await call("POST", `/platform/network/offers/${oX}/action`, tC, { action: "CLOSE", reason: "Cierre por fraude tras revisión (R3-2)" });
      const stX2 = await st(oX);
      check("N1 (R3-2). Pausada por Central y vencida: sigue PAUSADA; el contacto y la contratación siguen bloqueados; las solicitudes abiertas se liberan; Central la cierra",
        stX.status === "PAUSED" && stX.paused_reason === "CENTRAL" && xContact.status === 409 && xContact.body.error === "NETWORK_OFFER_PAUSED"
          && xHire.status === 409 && taSt === "EXPIRED" && xClose.status === 200 && stX2.status === "CLOSED", [tickX, stX, xContact.status, xHire.status, taSt, xClose.status, stX2]);
      // R3 (R3-3): Central libera una pausada ya vencida → vence (no se reabre).
      const oY = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta pausada vencida que se libera" }))).body.id as string;
      await call("POST", `/organizations/${N}/network/offers/${oY}/publish`, tN, {});
      await call("POST", `/platform/network/offers/${oY}/action`, tC, { action: "PAUSE", reason: "Pausa de Central antes de vencer (R3-3)" });
      await q(`UPDATE network_offers SET expires_at = now() - interval '1 minute' WHERE id = $1`, [oY]);
      const yResume = await call("POST", `/platform/network/offers/${oY}/action`, tC, { action: "RESUME", reason: "Liberar tras revisión (R3-3)" });
      const stY = await st(oY);
      check("R3 (R3-3). Central libera una oferta pausada que ya venció: pasa a EXPIRED (no se reabre ni queda pausada para siempre)",
        yResume.status === 200 && stY.status === "EXPIRED", [yResume.status, stY]);
      // R1 (R3-3): la organización no puede deshacer una pausa de Central cerrando la oferta.
      const ub = await caregiver("ub", "Ub Ficticia"); const tUb = await login(ub.email);
      const oW = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta en retención que la organización cierra", seats: 2 }))).body.id as string;
      await call("POST", `/organizations/${N}/network/offers/${oW}/publish`, tN, {});
      const aUb = (await apply(oW, tUb)).body.id as string;
      await call("POST", `/organizations/${N}/network/applications/${aUb}/decision`, tN, { action: "SELECT" });
      await call("POST", `/me/network/applications/${aUb}/respond`, tUb, { accept: true, sharePhone: true });
      const ubHire = await call("POST", `/organizations/${N}/network/applications/${aUb}/hire`, tN);
      const wOpen = await call("GET", `/organizations/${N}/network/applications/${aUb}/contact`, tN);
      await call("POST", `/platform/network/offers/${oW}/action`, tC, { action: "PAUSE", reason: "Retención de Central (R3-3)" });
      const wClose = await call("POST", `/organizations/${N}/network/offers/${oW}/close`, tN, {});
      const wRow = (await q<{ status: string; closed_reason: string }>(`SELECT status, closed_reason FROM network_offers WHERE id = $1`, [oW])).rows[0];
      const wContact = await call("GET", `/organizations/${N}/network/applications/${aUb}/contact`, tN);
      const oV2 = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta cerrada por la organización" }))).body.id as string;
      await call("POST", `/organizations/${N}/network/offers/${oV2}/publish`, tN, {});
      await call("POST", `/organizations/${N}/network/offers/${oV2}/close`, tN, {});
      const v2Central = await call("POST", `/platform/network/offers/${oV2}/action`, tC, { action: "CLOSE", reason: "Central toma la oferta cerrada (R3-3)" });
      const v2Row = (await q<{ closed_reason: string }>(`SELECT closed_reason FROM network_offers WHERE id = $1`, [oV2])).rows[0];
      check("R1 (R3-3). Cerrar una oferta en retención de Central la deja «cerrada por Central» y el contacto sigue bloqueado; Central puede tomar una oferta ya cerrada por la organización",
        ubHire.body.hireMode === "EXTERNAL" && wOpen.status === 200 && wClose.status === 200 && wRow.status === "CLOSED" && wRow.closed_reason === "CENTRAL"
          && wContact.status === 409 && v2Central.status === 200 && v2Row.closed_reason === "CENTRAL", [ubHire.body, wOpen.status, wClose.status, wRow, wContact.status, v2Central.status, v2Row]);
    }

    // M1: vencimientos en vivo, sin esperar a la tarea periódica.
    const lu = await caregiver("lu", "Lu Ficticia"), mo = await caregiver("mo", "Mo Ficticia"), nu = await caregiver("nu", "Nu Ficticia");
    const [tLu, tMo, tNu] = [await login(lu.email), await login(mo.email), await login(nu.email)];
    const oS = await mk({ title: "Una plaza que se libera sola", seats: 1 });
    const aLu = (await apply(oS, tLu)).body.id as string, aMo = (await apply(oS, tMo)).body.id as string;
    await call("POST", `/organizations/${Z}/network/applications/${aLu}/decision`, tZ, { action: "SELECT" });
    const fullNow = await call("POST", `/organizations/${Z}/network/applications/${aMo}/decision`, tZ, { action: "SELECT" });
    await q(`UPDATE network_applications SET acceptance_deadline = now() - interval '1 minute' WHERE id = $1`, [aLu]);
    const freedLive = await call("POST", `/organizations/${Z}/network/applications/${aMo}/decision`, tZ, { action: "SELECT" });
    const oE = await mk({ title: "Oferta que vence sin la tarea" });
    const aNu = (await apply(oE, tNu)).body.id as string;
    await q(`UPDATE network_offers SET expires_at = now() - interval '1 minute' WHERE id = $1`, [oE]);
    const listE = await call("GET", "/me/network/offers", tKim);
    const applyE = await apply(oE, tKim);
    const selectE = await call("POST", `/organizations/${Z}/network/applications/${aNu}/decision`, tZ, { action: "SELECT" });
    const nuItem = ((await call("GET", "/me/network/applications", tNu)).body.items ?? []).find((x: Json) => x.id === aNu) ?? {};
    check("M1. En vivo: una selección vencida libera la plaza sin la tarea; una oferta vencida no se lista, no admite solicitudes ni selecciones y se muestra EXPIRED",
      fullNow.body.error === "NETWORK_OFFER_FULL" && freedLive.body.status === "SELECTED" && !(listE.body.items ?? []).some((x: Json) => x.id === oE)
        && applyE.body.error === "NETWORK_OFFER_NOT_OPEN" && selectE.body.error === "NETWORK_OFFER_NOT_OPEN" && nuItem.offerStatus === "EXPIRED",
      [fullNow.body.error, freedLive.body, applyE.body.error, selectE.body.error, nuItem.offerStatus]);

    // A2 / M1: identidad vencida en vivo (antes de que la tarea pause): no se lista ni admite solicitudes.
    const oL = await mk({ title: "Oferta con identidad que vence", seats: 3 });
    const va = await caregiver("va", "Va Ficticia"), wi = await caregiver("wi", "Wi Ficticia"); const [tVa, tWi] = [await login(va.email), await login(wi.email)];
    const vaCred = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, expires_at) SELECT $1, id, 'Cruz Roja', '2030-01-01' FROM credential_types WHERE code='CPR' RETURNING id`, [va.worker])).rows[0].id;
    const aVa = (await apply(oL, tVa, { credentialIds: [vaCred], consentVersion: "2027-01" })).body.id as string, aWi = (await apply(oL, tWi)).body.id as string;
    await call("POST", `/organizations/${Z}/network/applications/${aWi}/decision`, tZ, { action: "SELECT" });
    await q(`INSERT INTO billing_settings (organization_id, updated_by_user_id, logo_object_key, logo_sha256, logo_content_type) VALUES ($1,$2,'logos/z.png',$3,'image/png')
             ON CONFLICT (organization_id) DO UPDATE SET logo_object_key = EXCLUDED.logo_object_key, logo_sha256 = EXCLUDED.logo_sha256, logo_content_type = EXCLUDED.logo_content_type`, [Z, adminZ.id, "a".repeat(64)]);
    const logoQ = `SELECT count(*)::text n FROM app_network_offer_logo($1)`;
    const logoBefore = (await asUser(kim.id, logoQ, [oL])).rows[0].n;
    await q(`UPDATE organization_identity_verifications SET expires_on = (now() AT TIME ZONE 'America/Puerto_Rico')::date - 1 WHERE organization_id = $1 AND revoked_at IS NULL`, [Z]);
    const listL = await call("GET", "/me/network/offers", tKim);
    const applyL = await apply(oL, tKim);
    const logoLapsed = (await asUser(kim.id, logoQ, [oL])).rows[0].n;
    const lapsed = [await call("GET", `/organizations/${Z}/network/applications/${aVa}/credentials`, tZ),
      await call("POST", `/me/network/applications/${aWi}/respond`, tWi, { accept: true, joinOrganization: true }),
      await call("POST", `/organizations/${Z}/network/applications/${aVa}/decision`, tZ, { action: "SELECT" })];
    const tickL = await networkTickOnce();
    const stL = await st(oL);
    await q(`UPDATE organization_identity_verifications SET expires_on = '2030-06-30' WHERE organization_id = $1 AND revoked_at IS NULL`, [Z]);
    const resumeL = await call("POST", `/organizations/${Z}/network/offers/${oL}/resume`, tZ);
    check("A2d. Identidad vencida: la oferta deja de verse y al instante no admite solicitudes, lectura de credenciales, aceptación ni selección (409 NETWORK_IDENTITY_REQUIRED); la tarea la pausa; con identidad vigente se reanuda",
      !(listL.body.items ?? []).some((x: Json) => x.id === oL) && applyL.body.error === "NETWORK_IDENTITY_REQUIRED" && lapsed.every((r) => r.status === 409 && r.body.error === "NETWORK_IDENTITY_REQUIRED") && (tickL?.offersPausedIdentity ?? 0) >= 1
        && stL.status === "PAUSED" && stL.paused_reason === "IDENTITY" && resumeL.status === 200, [applyL.body.error, tickL, stL, resumeL.status]);
    check("N5 (R3-2). El logo de la oferta deja de servirse cuando la identidad de la organización no está vigente", logoBefore === "1" && logoLapsed === "0", [logoBefore, logoLapsed]);

    // M3 y B4: credenciales con la Wallet apagada; perfil oculto al terminar.
    const kimCred = (await q<{ id: string }>(`INSERT INTO caregiver_wallet_credentials (worker_id, credential_type_id, issuing_entity_name, expires_at) SELECT $1, id, 'Cruz Roja', '2030-01-01' FROM credential_types WHERE code='CPR' RETURNING id`, [kim.worker])).rows[0].id;
    const oC = await mk({ title: "Oferta para leer credenciales" });
    const aK = (await apply(oC, tKim, { credentialIds: [kimCred], consentVersion: "2027-01" })).body.id as string;
    const credOn = await call("GET", `/organizations/${Z}/network/applications/${aK}/credentials`, tZ);
    await setSwitch("CAREGIVER_WALLET", false);
    const credOff = await call("GET", `/organizations/${Z}/network/applications/${aK}/credentials`, tZ);
    await setSwitch("CAREGIVER_WALLET", true);
    check("M3. Con CAREGIVER_WALLET apagado la organización no lee credenciales (409 NETWORK_CREDENTIALS_UNAVAILABLE)",
      credOn.status === 200 && credOn.body.items?.length === 1 && credOff.status === 409 && credOff.body.error === "NETWORK_CREDENTIALS_UNAVAILABLE", [credOn.status, credOff.status, credOff.body.error]);
    const listBefore = ((await call("GET", `/organizations/${Z}/network/offers/${oC}/applications`, tZ)).body.items ?? []).find((x: Json) => x.id === aK) ?? {};
    await call("POST", `/organizations/${Z}/network/applications/${aK}/decision`, tZ, { action: "REJECT" });
    const listAfter = ((await call("GET", `/organizations/${Z}/network/offers/${oC}/applications`, tZ)).body.items ?? []).find((x: Json) => x.id === aK) ?? {};
    const credRejected = await call("GET", `/organizations/${Z}/network/applications/${aK}/credentials`, tZ);
    const beaContact = await call("GET", `/organizations/${N}/network/applications/${apN}/contact`, tN);
    await q(`UPDATE network_applications SET hired_at = now() - interval '31 days' WHERE id = $1`, [apN]);
    const beaContact31 = await call("GET", `/organizations/${N}/network/applications/${apN}/contact`, tN);
    check("B4. Al terminar la solicitud el perfil deja de verse (nombre, municipio, biografía) y las credenciales también; el contacto de una contratación se lee 30 días (también con la oferta vencida) y después no",
      listBefore.displayName === "Kim Ficticia" && listAfter.displayName === null && listAfter.residenceMunicipality === null && listAfter.bio === null
        && (credRejected.body.items ?? []).length === 0 && beaContact.status === 200 && !!beaContact.body.contact?.phone && beaContact31.status === 404,
      [listBefore.displayName, listAfter.displayName, credRejected.body, beaContact.status, beaContact31.status]);

    // M4: controles contra reportes abusivos.
    const unv = await caregiver("unv", "Una Sin Verificar", "Ponce", true, { verified: false }); const tUnv = await login(unv.email);
    const rep = await caregiver("rep", "Reme Ficticia"); const tRep = await login(rep.email);
    const oR = await mk({ title: "Oferta reportada por cuentas nuevas" });
    const rUnv = await call("POST", `/me/network/offers/${oR}/flags`, tUnv, { reason: "OTHER" });
    const limitOffers: string[] = []; for (let i = 0; i < 6; i++) limitOffers.push(await mk({ title: `Oferta límite de reportes ${i + 1}`, startsAt: day(5 + i, 8), endsAt: day(5 + i, 12) }));
    const rLim: number[] = []; for (const o of limitOffers) rLim.push((await call("POST", `/me/network/offers/${o}/flags`, tRep, { reason: "OTHER" })).status);
    const lastLim = await call("POST", `/me/network/offers/${limitOffers[5]}/flags`, tRep, { reason: "OTHER" });
    const fresh = [await caregiver("new1", "Nueva Uno", "Ponce", true, { ageDays: 0 }), await caregiver("new2", "Nueva Dos", "Ponce", true, { ageDays: 1 }), await caregiver("new3", "Nueva Tres", "Ponce", true, { ageDays: 0 })];
    const rFresh: number[] = []; for (const f of fresh) rFresh.push((await call("POST", `/me/network/offers/${oR}/flags`, await login(f.email), { reason: "FAKE_ORGANIZATION" })).status);
    const stR = await st(oR);
    const queue = await call("GET", "/platform/network/flags?status=PENDING", tC);
    const forR = (queue.body.items ?? []).filter((x: Json) => x.offerId === oR);
    const evR = (await q<{ n: string; actors: string }>(`SELECT count(*)::text n, count(actor_user_id)::text actors FROM network_events WHERE offer_id = $1 AND event = 'OFFER_REPORTED'`, [oR])).rows[0];
    const anyActor = (await q<{ n: string }>(`SELECT count(*)::text n FROM network_events WHERE actor_user_id = ANY($1::uuid[])`, [fresh.map((f) => f.id).concat(rep.id)])).rows[0].n;
    const centralPause = await call("POST", `/platform/network/offers/${oR}/action`, tC, { action: "PAUSE", reason: "Central interviene de inmediato (R3)" });
    const stR2 = await st(oR);
    check("M4a. Reportar exige correo verificado (403 NETWORK_EMAIL_NOT_VERIFIED); máximo 5 por cuenta cada 24 h (429 NETWORK_REPORT_LIMIT)",
      rUnv.status === 403 && rUnv.body.error === "NETWORK_EMAIL_NOT_VERIFIED" && rLim.slice(0, 5).every((x) => x === 201) && rLim[5] === 429 && lastLim.body.error === "NETWORK_REPORT_LIMIT",
      [rUnv.status, rUnv.body.error, rLim, lastLim.body.error]);
    check("M4b. Cuentas con menos de 48 h: sus reportes llegan a Central (marcados como que no cuentan) pero no pausan solos; Central pausa al instante; la auditoría no guarda quién reportó (B3)",
      rFresh.every((x) => x === 201) && stR.status === "PUBLISHED" && forR.length === 3 && forR.every((x: Json) => x.countsForPause === false)
        && evR.n === "3" && evR.actors === "0" && anyActor === "0" && centralPause.status === 200 && stR2.status === "PAUSED" && stR2.paused_reason === "CENTRAL",
      [rFresh, stR, forR.length, forR.map((x: Json) => x.countsForPause), evR, anyActor, centralPause.status, stR2]);

    // A1 (real): alta propia por correo de dos cuentas FICTICIAS; teléfono de contacto desde el perfil profesional.
    await q(`UPDATE platform_feature_switches SET enabled = true WHERE code = 'CAREGIVER_PROFILE_SIGNUP'`);
    await q(`UPDATE caregiver_legal_document_versions SET published_url = 'https://legal.example.invalid/' || lower(document_kind) || '/' || version, legal_approved = true,
               approved_by = 'Prueba ficticia', approved_at = now() WHERE is_current AND NOT legal_approved`);
    const lv = (await call("GET", "/caregiver-signup/legal-versions", "")).body;
    const signup = async (k: string, name: string) => {
      const e = email(k); const n0 = mails.length;
      await call("POST", "/caregiver-signup/request", "", { email: e, turnstileToken: "turnstile-ok" });
      for (let i = 0; i < 60 && !mails.slice(n0).some((m) => m.to === e); i++) await sleep(50);
      const token = /token=([0-9a-f]{64})/.exec(mails.slice(n0).find((m) => m.to === e)?.html ?? "")?.[1] ?? "";
      const done = await call("POST", "/caregiver-signup/complete", "", { token, password, displayName: name, residenceMunicipality: "Ponce", termsVersion: lv.termsVersion, privacyVersion: lv.privacyVersion });
      return { email: e, status: done.status, token: await login(e) };
    };
    const sol = await signup("sol", "Sol Alta Propia"), tea = await signup("tea", "Tea Alta Propia");
    const prof = { displayName: "Sol Alta Propia", residenceMunicipality: "Ponce", headlineRole: null, experienceBand: "3_A_5", languages: ["es"], bio: null };
    const solPhone = await call("PUT", "/me/professional-profile", sol.token, { ...prof, contactPhone: "(787) 555-0142" });
    const oA = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta para altas propias", seats: 2 }))).body.id as string;
    await call("POST", `/organizations/${N}/network/offers/${oA}/publish`, tN, {});
    const aSol = (await apply(oA, sol.token)).body.id as string, aTea = (await apply(oA, tea.token)).body.id as string;
    for (const a of [aSol, aTea]) await call("POST", `/organizations/${N}/network/applications/${a}/decision`, tN, { action: "SELECT" });
    const teaPhone = await call("POST", `/me/network/applications/${aTea}/respond`, tea.token, { accept: true, sharePhone: true });
    const teaEmail = await call("POST", `/me/network/applications/${aTea}/respond`, tea.token, { accept: true, shareEmail: true });
    const solAcc = await call("POST", `/me/network/applications/${aSol}/respond`, sol.token, { accept: true, sharePhone: true });
    const cSol = await call("GET", `/organizations/${N}/network/applications/${aSol}/contact`, tN);
    const cTea = await call("GET", `/organizations/${N}/network/applications/${aTea}/contact`, tN);
    const solReport = await call("POST", `/me/network/offers/${oA}/flags`, sol.token, { reason: "OTHER" });
    const solCounts = (await q<{ c: boolean }>(`SELECT r.counts_for_pause c FROM network_offer_reports r JOIN users u ON u.id = r.reporter_user_id WHERE lower(u.email) = $1`, [sol.email])).rows[0]?.c;
    check("A1b. Alta propia real (solicitud por correo, enlace de un solo uso, alta): el teléfono que se comparte es el de contacto del perfil profesional",
      sol.status === 201 && tea.status === 201 && !!sol.token && solPhone.status === 200 && solAcc.body.status === "ACCEPTED"
        && (cSol.body.contact?.phone ?? "").replace(/\D/g, "").endsWith("7875550142"), [sol.status, tea.status, solPhone.status, solAcc.body, cSol.body]);
    check("A1c. Sin teléfono de contacto en el perfil no se puede marcar «compartir teléfono» (409 NETWORK_CONTACT_PHONE_MISSING); el correo sí se comparte",
      teaPhone.status === 409 && teaPhone.body.error === "NETWORK_CONTACT_PHONE_MISSING" && teaEmail.body.status === "ACCEPTED" && cTea.body.contact?.phone === null && cTea.body.contact?.email === tea.email,
      [teaPhone.body, teaEmail.body, cTea.body]);
    const hireSol = await call("POST", `/organizations/${N}/network/applications/${aSol}/hire`, tN);
    const closeA = await call("POST", `/organizations/${N}/network/offers/${oA}/close`, tN, {});
    const cSolClosed = await call("GET", `/organizations/${N}/network/applications/${aSol}/contact`, tN);
    const cTeaClosed = await call("GET", `/organizations/${N}/network/applications/${aTea}/contact`, tN);
    check("B4b (R3-2). La organización cierra la oferta tras contratar: el contacto de la contratación sigue disponible (30 días); el de una aceptada no contratada no",
      hireSol.body.hireMode === "EXTERNAL" && closeA.status === 200 && cSolClosed.status === 200 && cTeaClosed.status === 404, [hireSol.body, closeA.status, cSolClosed.status, cTeaClosed.status]);
    check("M4c. Una cuenta nueva de alta propia (correo verificado al darse de alta) puede reportar; su reporte llega a Central sin contar para la pausa",
      solReport.status === 201 && solCounts === false, [solReport.status, solCounts]);

    // R2 (R3-3): reportes sobre una oferta ya pausada por identidad: pasa a retención por reportes y no se reanuda sola.
    {
      const oQ = await mk({ title: "Oferta pausada por identidad y reportada" });
      await call("POST", `/platform/organizations/${Z}/network-identity/revoke`, tC, { reason: "Revocación temporal de prueba (R3-3)" });
      const qPaused = await st(oQ);
      const reps = [await caregiver("rq1", "Rq Uno"), await caregiver("rq2", "Rq Dos"), await caregiver("rq3", "Rq Tres")];
      const rq: number[] = []; for (const r of reps) rq.push((await call("POST", `/me/network/offers/${oQ}/flags`, await login(r.email), { reason: "ASKS_FOR_MONEY" })).status);
      const qAfter = await st(oQ);
      await call("POST", `/platform/organizations/${Z}/network-identity`, tC, { evidence });
      const qResume = await call("POST", `/organizations/${Z}/network/offers/${oQ}/resume`, tZ);
      check("R2 (R3-3). Oferta pausada por identidad que alcanza el umbral de reportes: pasa a retención por reportes; restaurada la identidad, la organización no la reanuda (409)",
        qPaused.paused_reason === "IDENTITY" && rq.every((x) => x === 201) && qAfter.status === "PAUSED" && qAfter.paused_reason === "REPORTS"
          && qResume.status === 409 && qResume.body.error === "NETWORK_OFFER_NOT_RESUMABLE", [qPaused, rq, qAfter, qResume.status, qResume.body.error]);
      const qClose = await call("POST", `/organizations/${Z}/network/offers/${oQ}/close`, tZ, {});
      const qRow = (await q<{ status: string; closed_reason: string }>(`SELECT status, closed_reason FROM network_offers WHERE id = $1`, [oQ])).rows[0];
      check("R1b (R3-4). La organización cierra una oferta en retención por reportes: queda «cerrada por Central»", qClose.status === 200 && qRow.status === "CLOSED" && qRow.closed_reason === "CENTRAL", [qClose.status, qRow]);
    }

    // R3-2 N2: revocar la unión (dentro de ETNARA) termina la solicitud y libera la plaza.
    {
      const xa = await caregiver("xa", "Xa Ficticia"), ye = await caregiver("ye", "Ye Ficticia"); const [tXa, tYe] = [await login(xa.email), await login(ye.email)];
      const oV = await mk({ title: "Una plaza y revocación", seats: 1 });
      const aXa = (await apply(oV, tXa)).body.id as string, aYe = (await apply(oV, tYe)).body.id as string;
      await call("POST", `/organizations/${Z}/network/applications/${aXa}/decision`, tZ, { action: "SELECT" });
      await call("POST", `/me/network/applications/${aXa}/respond`, tXa, { accept: true, joinOrganization: true });
      const rv = await call("POST", `/me/network/applications/${aXa}/revoke-consent`, tXa);
      const xaRow = await appSt(aXa);
      const selYe = await call("POST", `/organizations/${Z}/network/applications/${aYe}/decision`, tZ, { action: "SELECT" });
      const hireXa = await call("POST", `/organizations/${Z}/network/applications/${aXa}/hire`, tZ);
      check("N2 (R3-2). Revocar la unión «dentro de ETNARA» retira la solicitud (WITHDRAWN, sin consentimiento) y libera la plaza; ya no se puede contratar",
        rv.body.status === "WITHDRAWN" && xaRow.status === "WITHDRAWN" && xaRow.join_consent === false && selYe.body.status === "SELECTED" && hireXa.status === 409,
        [rv.body, xaRow, selYe.body, hireXa.status]);
    }

    // B6: el modo de contratación queda fijado al aceptar.
    const pe = await caregiver("pe", "Pe Ficticia"); const tPe = await login(pe.email);
    const oH = await mk({ title: "Oferta para fijar el modo" });
    const aPe = (await apply(oH, tPe)).body.id as string;
    await call("POST", `/organizations/${Z}/network/applications/${aPe}/decision`, tZ, { action: "SELECT" });
    await call("POST", `/me/network/applications/${aPe}/respond`, tPe, { accept: true, joinOrganization: true });
    const modePe = (await appSt(aPe)).accept_mode;
    await call("PUT", `/platform/organizations/${Z}/products`, tC, { care: false, network: true, reason: "Apagar Care de Z (prueba de modo)" });
    const hireChanged = await call("POST", `/organizations/${Z}/network/applications/${aPe}/hire`, tZ);
    const membPe = (await q<{ n: string }>(`SELECT count(*)::text n FROM organization_memberships WHERE user_id = $1 AND organization_id = $2`, [pe.id, Z])).rows[0].n;
    check("B6. Aceptó «dentro de ETNARA» y la organización perdió Care: 409 NETWORK_HIRE_MODE_CHANGED, sin membresía ni contratación externa silenciosa",
      modePe === "IN_ETNARA" && hireChanged.status === 409 && hireChanged.body.error === "NETWORK_HIRE_MODE_CHANGED" && membPe === "0" && (await appSt(aPe)).status === "ACCEPTED",
      [modePe, hireChanged.body, membPe]);

    // R3-2 N4: archivar la organización equivale a suspenderla.
    {
      const pubZ = (await q<{ id: string }>(`SELECT id FROM network_offers WHERE organization_id = $1 AND status = 'PUBLISHED' LIMIT 1`, [Z])).rows[0]?.id ?? "";
      await q(`UPDATE organizations SET archived_at = now() WHERE id = $1`, [Z]);
      const stZ = await st(pubZ);
      const listZ = await call("GET", "/me/network/offers", tKim);
      const blockZ = (await q<{ b: string | null }>(`SELECT app_network_offer_block($1, false) b`, [pubZ])).rows[0].b;
      check("N4 (R3-2). Organización archivada: sus ofertas se pausan (SUSPENDED), dejan de verse y quedan bloqueadas",
        !!pubZ && stZ.status === "PAUSED" && stZ.paused_reason === "SUSPENDED" && !(listZ.body.items ?? []).some((x: Json) => x.organizationId === Z || x.id === pubZ)
          && blockZ === "NETWORK_ORGANIZATION_UNAVAILABLE", [pubZ, stZ, blockZ]);
      const peItem = ((await call("GET", "/me/network/applications", tPe)).body.items ?? []).find((x: Json) => x.id === aPe) ?? {};
      check("R4 (R3-3). En la lista de la cuidadora, la oferta de una organización archivada figura como pausada y no accionable",
        peItem.offerPaused === true && peItem.offerActionable === false, [peItem.offerPaused, peItem.offerActionable]);
    }

    // M2: organización suspendida (con solicitudes en curso).
    const oM = (await call("POST", `/organizations/${N}/network/offers`, tN, offerBody({ title: "Oferta de organización a suspender", seats: 3 }))).body.id as string;
    await call("POST", `/organizations/${N}/network/offers/${oM}/publish`, tN, {});
    const zo = await caregiver("zo", "Zo Ficticia"), ab = await caregiver("ab", "Ab Ficticia"); const [tZo, tAb] = [await login(zo.email), await login(ab.email)];
    const aZo = (await apply(oM, tZo)).body.id as string, aAb = (await apply(oM, tAb)).body.id as string;
    for (const a of [aZo, aAb]) await call("POST", `/organizations/${N}/network/applications/${a}/decision`, tN, { action: "SELECT" });
    await call("POST", `/me/network/applications/${aZo}/respond`, tZo, { accept: true, shareEmail: true });
    await q(`UPDATE organizations SET status = 'suspended' WHERE id = $1`, [N]);
    const sAccept = await call("POST", `/me/network/applications/${aAb}/respond`, tAb, { accept: true, shareEmail: true });
    const sContact = await call("GET", `/organizations/${N}/network/applications/${aZo}/contact`, tN);
    const sHire = await call("POST", `/organizations/${N}/network/applications/${aZo}/hire`, tN);
    const sContactDb = await err(() => asUser(adminN.id, `SELECT * FROM app_network_org_contact($1)`, [aZo], N));
    const sWithdraw = await call("POST", `/me/network/applications/${aZo}/withdraw`, tZo);
    const stM = await st(oM);
    const listM = await call("GET", "/me/network/offers", tKim);
    const applyM = await apply(oM, tKim);
    const centralResumeNo = await call("POST", `/platform/network/offers/${oM}/action`, tC, { action: "RESUME", reason: "Intento de reanudar suspendida" });
    await q(`UPDATE organizations SET status = 'active' WHERE id = $1`, [N]);
    const resumeM = await call("POST", `/organizations/${N}/network/offers/${oM}/resume`, tN);
    const listM2 = await call("GET", "/me/network/offers", tKim);
    check("M2b. Organización suspendida: la cuidadora no puede aceptar (409); la organización no ve el contacto ni confirma la contratación (ni por la base); la cuidadora sí se retira",
      sAccept.status === 409 && sContact.status >= 400 && sContact.status < 500 && sHire.status >= 400 && sHire.status < 500 && sContactDb !== "OK" && sWithdraw.status === 200,
      [sAccept.body.error, sContact.status, sContact.body.error, sHire.status, sHire.body.error, sContactDb, sWithdraw.status]);
    check("M2. Organización suspendida: sus ofertas se pausan (SUSPENDED), dejan de verse y no admiten solicitudes; ni Central las reanuda; al reactivarla se reanudan",
      stM.status === "PAUSED" && stM.paused_reason === "SUSPENDED" && !(listM.body.items ?? []).some((x: Json) => x.id === oM) && applyM.status === 409
        && centralResumeNo.status === 400 && centralResumeNo.body.error === "NETWORK_ACTION_INVALID" && resumeM.status === 200 && (listM2.body.items ?? []).some((x: Json) => x.id === oM),
      [stM, applyM.body.error, centralResumeNo.status, resumeM.status]);
  }

  // --- Central y auditoría -----------------------------------------------------------------------------------------------
  const cOffers = await call("GET", `/platform/network/offers?organizationId=${A}`, tC);
  const cAct = await call("POST", `/platform/network/offers/${o2}/action`, tC, { action: "CLOSE", reason: "Cierre administrativo de prueba" });
  const cActNo = await call("POST", `/platform/network/offers/${o2}/action`, tA, { action: "CLOSE", reason: "Cierre administrativo de prueba" });
  const appendOnly = await err(() => q(`UPDATE network_events SET event = 'X_X_X' WHERE id = (SELECT min(id) FROM network_events)`));
  const events = (await q<{ n: string; pii: boolean }>(`SELECT count(*) n, bool_or(event ~ '@') pii FROM network_events`)).rows[0];
  check("A1. Central supervisa y cierra ofertas (nadie más); la auditoría registra cada paso, sin datos personales, y no se edita",
    cOffers.status === 200 && cOffers.body.items?.length >= 3 && cAct.status === 200 && cActNo.status === 403 && appendOnly.includes("NETWORK_EVENTS_APPEND_ONLY")
      && Number(events.n) >= 20 && !events.pii, [cOffers.status, cAct.status, cActNo.status, appendOnly, events]);

  const smAfter = (await q<{ n: string }>(`SELECT (SELECT count(*) FROM smartmatch_opportunities) + (SELECT count(*) FROM caregiver_wallet_grants) n`)).rows[0].n;
  check("Z1. SmartMatch y los accesos de la Wallet (192) no cambian", smBefore === smAfter && smAfter === "0", [smBefore, smAfter]);
  check("Z2. Ningún 500 en todo el recorrido", errors500.length === 0, errors500.slice(0, 10));
  check("Z3. Ninguna contraseña, token ni teléfono en los registros", !logged.some((l) => l.includes(password) || (tA && l.includes(tA)) || /787555\d{4}/.test(l)));

  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  const failed = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  process.stdout.write(`${results.length - failed.length}/${results.length} PASS\n`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { process.stdout.write(`ERROR ${(e as Error).stack}\n`); process.exit(1); });
