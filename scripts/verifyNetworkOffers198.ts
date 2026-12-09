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
  const email = (k: string) => `p198-${k}-${tag}@example.invalid`;
  const org = async (name: string, type = "HOME_CARE_AGENCY") => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [name, type])).rows[0].id;
  const user = async (key: string) => { const e = email(key); return { email: e, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [e, hash])).rows[0].id }; };
  const member = async (x: { id: string }, o: string, roles: string[]) => { const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [x.id, o])).rows[0].id;
    if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, o, roles]); return m; };
  const login = async (e: string) => ((await call("POST", "/auth/login", "", { email: e, password })).body.token as string | undefined) ?? "";
  const caregiver = async (key: string, name: string, muni = "Ponce", profile = true) => {
    const x = await user(key);
    const w = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,$2) RETURNING id`, [x.id, name])).rows[0].id;
    if (profile) await q(`INSERT INTO worker_professional_profiles (worker_id, origin, residence_municipality, headline_role, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at)
                          VALUES ($1,'SELF_SIGNUP',$2,'Cuidador/a','t',now(),'p',now())`, [w, muni]);
    await q(`UPDATE users SET phone = $2 WHERE id = $1`, [x.id, `787555${Math.floor(1000 + Math.random() * 8999)}`]);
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
  await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 1, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3 });
  const o2 = (await call("POST", `/organizations/${A}/network/offers`, tA, offerBody({ title: "Segunda oferta", seats: 1 }))).body.id as string;
  const lim = await call("POST", `/organizations/${A}/network/offers/${o2}/publish`, tA, {});
  const setNo = await call("PUT", "/platform/network/settings", tA, { maxActiveOffersPerOrg: 99, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3 });
  await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3 });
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
  await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 1, reportPauseThreshold: 3 });
  const lim2a = await call("POST", `/me/network/offers/${o2}/applications`, tAna, {});
  await call("PUT", "/platform/network/settings", tC, { maxActiveOffersPerOrg: 30, maxActiveApplicationsPerCaregiver: 20, reportPauseThreshold: 3 });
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
    const r = await q<{ id: string }>(`INSERT INTO network_applications (offer_id, organization_id, worker_id, user_id, status, selected_at, acceptance_deadline, accepted_at)
        VALUES ($1,$2,$3,$4,'ACCEPTED',now(),now() + interval '1 hour',now()) RETURNING id`, [o2, A, dan.worker, dan.id]);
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
  const dismiss = await call("POST", `/platform/network/flags/${reports.body.items[0].id}/review`, tC, { decision: "DISMISSED" });
  const st4 = (await q<{ status: string }>(`SELECT status FROM network_offers WHERE id = $1`, [o3])).rows[0].status;
  const uphold = await call("POST", `/platform/network/flags/${reports.body.items[1].id}/review`, tC, { decision: "UPHELD" });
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
