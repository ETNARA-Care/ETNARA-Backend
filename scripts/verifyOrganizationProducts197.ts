/**
 * 197 · ETNARA Network N0: permisos de producto independientes por organización (Care y Network). 8-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable, ningún correo real. App real por HTTP como app_runtime, más consultas
 * directas como app_runtime para la base.
 *
 * Cubre: valores por defecto (toda organización con Care y sin Network); solo ETNARA Central cambia productos, con
 * motivo y auditoría que solo se añade; app_runtime no puede cambiar las columnas ni el historial; independiente
 * siempre con Care y sin Network; organización sin Care CON datos históricos de Care: las ~350 rutas de organización
 * responden 403 PRODUCT_NOT_AVAILABLE salvo la lista permitida; quien no es miembro recibe el 403 de siempre; sin token
 * 401; la base de datos cierra Care aunque no exista la guarda (withTenantContext); familia y personal dejan de verla;
 * solo roles de administración nuevos; las organizaciones con Care no cambian; volver a encender Care la recupera
 * intacta; Care y Network juntos; ningún 500; rendimiento de la consulta de la guarda.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyOrganizationProducts197.ts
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

type Layer = { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } };

async function main() {
  const own = `etnara_p197_${randomBytes(4).toString("hex")}`;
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
  const { withTenantContext } = await import("../src/context/tenantContext.js");
  const { ProductNotEnabledError } = await import("../src/context/errors.js");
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
  const email = (k: string) => `p197-${k}-${tag}@example.invalid`;
  const org = async (name: string, type = "HOME_CARE_AGENCY") => (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ($1,$2,'active') RETURNING id`, [name, type])).rows[0].id;
  const user = async (key: string) => { const e = email(key); return { email: e, id: (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [e, hash])).rows[0].id }; };
  const member = async (x: { id: string }, o: string, roles: string[]) => { const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [x.id, o])).rows[0].id;
    if (roles.length) await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = ANY($3)`, [m, o, roles]); return m; };
  const login = async (e: string) => ((await call("POST", "/auth/login", "", { email: e, password })).body.token as string | undefined) ?? "";

  // --- Escenario -------------------------------------------------------------------------------------------------
  const before = (await q<{ n: string }>(`SELECT count(*) n FROM organizations WHERE NOT care_enabled OR network_enabled`)).rows[0].n;
  check("D1. Tras migrar, toda organización existente tiene Care y no Network", before === "0", before);
  const A = await org(`Hogar Ficticio A ${tag}`, "RESIDENTIAL_CARE_HOME"), B = await org(`Agencia Ficticia B ${tag}`), C = await org(`Agencia Ficticia C ${tag}`);
  const I = await (async () => { await q(`SELECT app_ops_authorize_modality_activation('INDEPENDENT_PROVIDER','Prueba 197','Prueba ficticia de productos por organización (197)',5)`); await q(`UPDATE platform_modalities SET enabled = true WHERE code = 'INDEPENDENT_PROVIDER'`); return org(`Práctica Ficticia ${tag}`, "INDEPENDENT_PROVIDER"); })();
  const newDefaults = (await q<{ care_enabled: boolean; network_enabled: boolean }>(`SELECT care_enabled, network_enabled FROM organizations WHERE id = ANY($1)`, [[A, B, C, I]])).rows;
  check("D2. Una organización nueva nace con Care y sin Network", newDefaults.every((r) => r.care_enabled && !r.network_enabled), newDefaults);
  const adminA = await user("admina"); const adminAm = await member(adminA, A, ["ORGANIZATION_ADMIN"]);
  const supA = await user("supa"); await member(supA, A, ["SUPERVISOR"]);
  const wrkA = await user("wrka"); await member(wrkA, A, ["WORKER"]);
  const famA = await user("fama"); await member(famA, A, ["FAMILY"]);
  const adminB = await user("adminb"); await member(adminB, B, ["ORGANIZATION_ADMIN"]);
  const adminC = await user("adminc"); await member(adminC, C, ["ORGANIZATION_ADMIN"]);
  const central = await user("central"); await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [central.id]);
  // Datos históricos de Care en A (la seguridad no depende de que no existan).
  const recA = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Sintetica',$2,'active') RETURNING id`, [A, `R-${tag}`])).rows[0].id;
  await q(`INSERT INTO family_relationships (user_id,organization_id,care_recipient_id,relationship_type,status,can_view_photos) VALUES ($1,$2,$3,'hija','active',true)`, [famA.id, A, recA]);
  const recB = (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id,first_name,last_name,status) VALUES ($1,'Sintetica',$2,'active') RETURNING id`, [B, `RB-${tag}`])).rows[0].id;
  const rolesBefore = (await q<{ n: string }>(`SELECT count(*) n FROM user_roles WHERE organization_id = $1`, [A])).rows[0].n;

  const tA = await login(adminA.email), tSupA = await login(supA.email), tWrkA = await login(wrkA.email), tFamA = await login(famA.email);
  const tB = await login(adminB.email), tC = await login(adminC.email), tCentral = await login(central.email);
  check("D3. Inicios de sesión de prueba", [tA, tSupA, tWrkA, tFamA, tB, tC, tCentral].every(Boolean));

  // --- Quién puede cambiar productos ------------------------------------------------------------------------------
  // 223 (DUET-B-002): la administración de la agencia ya no puede escribir en organizations (RLS: 0 filas); antes llegaba
  // al disparador de 197. Cualquiera de las dos respuestas deja la fila sin cambiar.
  const p1Admin = await asUser(adminA.id, `UPDATE organizations SET care_enabled = false, network_enabled = true WHERE id = $1`, [A], A)
    .then((r) => `rows=${r.rowCount}`, (e: Error) => e.message);
  check("P1. app_runtime no puede cambiar las columnas de producto con un UPDATE directo, ni siendo Central",
    (p1Admin.includes("ORGANIZATION_PRODUCT_CHANGE_FORBIDDEN") || p1Admin === "rows=0")
      && (await err(() => asUser(central.id, `UPDATE organizations SET network_enabled = true WHERE id = $1`, [A], "", true))).includes("ORGANIZATION_PRODUCT_CHANGE_FORBIDDEN"));
  check("P2. app_runtime no crea una organización sin Care ni con Network",
    (await err(() => asUser(central.id, `INSERT INTO organizations (name,organization_type,status,care_enabled,network_enabled) VALUES ('X ${tag}','HOME_CARE_AGENCY','active',false,true)`, [], "", true))).includes("ORGANIZATION_PRODUCT_CHANGE_FORBIDDEN"));
  check("P3. Fuera de Central la función se niega; con motivo corto o sin productos, también",
    (await err(() => asUser(adminA.id, `SELECT app_platform_set_organization_products($1,false,true,'Motivo suficiente')`, [A], A))).includes("PLATFORM_ADMIN_REQUIRED")
      && (await err(() => asUser(central.id, `SELECT app_platform_set_organization_products($1,false,true,'corto')`, [A], "", true))).includes("PRODUCT_CHANGE_REASON_REQUIRED")
      && (await err(() => asUser(central.id, `SELECT app_platform_set_organization_products($1,false,false,'Motivo suficiente')`, [A], "", true))).includes("ORGANIZATION_PRODUCT_REQUIRED"));
  check("P4. Independiente: siempre Care y nunca Network",
    (await err(() => asUser(central.id, `SELECT app_platform_set_organization_products($1,true,true,'Prueba independiente')`, [I], "", true))).includes("PRODUCT_NOT_AVAILABLE_FOR_MODALITY")
      && (await err(() => asUser(central.id, `SELECT app_platform_set_organization_products($1,false,true,'Prueba independiente')`, [I], "", true))).includes("PRODUCT_NOT_AVAILABLE_FOR_MODALITY"));
  const putNo = await call("PUT", `/platform/organizations/${A}/products`, tA, { care: false, network: true, reason: "Hogar solo Network de prueba" });
  const putBad = await call("PUT", `/platform/organizations/${A}/products`, tCentral, { care: false, network: false, reason: "Ninguno de prueba" });
  // Apagar Care con operaciones vivas: se rechaza con los conteos; al cerrarlas, procede (nada se interrumpe en silencio).
  const liveShift = (await q<{ id: string }>(`INSERT INTO shifts (organization_id,care_recipient_id,scheduled_start,scheduled_end,status) VALUES ($1,$2,now()+interval '1 day',now()+interval '1 day 4 hours','confirmed') RETURNING id`, [A, recA])).rows[0].id;
  await q(`INSERT INTO coverage_campaigns (organization_id,shift_id,scheduled_start,scheduled_end,expires_at,created_by_user_id,status) SELECT organization_id,id,scheduled_start,scheduled_end,scheduled_start,$2,'open' FROM shifts WHERE id = $1`, [liveShift, adminA.id]);
  const putLive = await call("PUT", `/platform/organizations/${A}/products`, tCentral, { care: false, network: true, reason: "Hogar solo Network de prueba" });
  const getLive = await call("GET", `/platform/organizations/${A}/products`, tCentral);
  const stillCare = (await q<{ care_enabled: boolean }>(`SELECT care_enabled FROM organizations WHERE id = $1`, [A])).rows[0].care_enabled;
  const directLive = await err(() => asUser(central.id, `SELECT app_platform_set_organization_products($1,false,true,'Motivo suficiente')`, [A], "", true));
  const pendingByAdmin = await err(() => asUser(adminA.id, `SELECT app_org_care_pending_operations($1)`, [A], A));
  await q(`UPDATE coverage_campaigns SET status = 'cancelled' WHERE shift_id = $1`, [liveShift]);
  await q(`UPDATE shifts SET status = 'cancelled' WHERE id = $1`, [liveShift]);
  check("P7. Apagar Care con turnos o campañas vivas se rechaza (409 con conteos, sin datos); la base también lo impide; solo Central ve los conteos",
    putLive.status === 409 && putLive.body.error === "CARE_HAS_ACTIVE_OPERATIONS" && putLive.body.pending?.shifts === 1 && putLive.body.pending?.coverageCampaigns === 1
      && putLive.body.pending?.total === 2 && getLive.body.carePendingOperations?.total === 2 && stillCare === true
      && directLive.includes("CARE_HAS_ACTIVE_OPERATIONS") && pendingByAdmin.includes("PLATFORM_ADMIN_REQUIRED"),
    [putLive.status, putLive.body, getLive.body.carePendingOperations, stillCare, directLive, pendingByAdmin]);
  const putOk = await call("PUT", `/platform/organizations/${A}/products`, tCentral, { care: false, network: true, reason: "Hogar solo Network de prueba" });
  const putAgain = await call("PUT", `/platform/organizations/${A}/products`, tCentral, { care: false, network: true, reason: "Hogar solo Network de prueba" });
  const putC = await call("PUT", `/platform/organizations/${C}/products`, tCentral, { care: true, network: true, reason: "Agencia con Care y Network" });
  const putI = await call("PUT", `/platform/organizations/${I}/products`, tCentral, { care: true, network: true, reason: "Independiente con Network" });
  const events = (await q<{ product: string; enabled: boolean; actor_user_id: string }>(`SELECT product, enabled, actor_user_id FROM organization_product_events WHERE organization_id = $1 ORDER BY product`, [A])).rows;
  const getP = await call("GET", `/platform/organizations/${A}/products`, tCentral);
  check("P5. ETNARA Central cambia productos por HTTP (403 a quien no es Central, 400 sin productos, idempotente, 409 independiente)",
    putNo.status === 403 && putBad.status === 400 && putOk.status === 200 && putOk.body.products?.changed === 2 && putAgain.body.products?.changed === 0
      && putC.status === 200 && putI.status === 409 && putI.body.error === "PRODUCT_NOT_AVAILABLE_FOR_MODALITY",
    [putNo.status, putBad.status, putOk.status, putOk.body, putAgain.body, putC.status, putI.status]);
  check("P6. Cada cambio queda en el historial con quién y por qué; el historial no se edita ni se borra",
    events.length === 2 && events.every((e) => e.actor_user_id === central.id) && events.some((e) => e.product === "CARE" && !e.enabled) && events.some((e) => e.product === "NETWORK" && e.enabled)
      && getP.body.care === false && getP.body.network === true && getP.body.history?.length === 2
      && (await err(() => q(`UPDATE organization_product_events SET enabled = true WHERE organization_id = $1`, [A]))).includes("APPEND_ONLY")
      && (await err(() => q(`DELETE FROM organization_product_events WHERE organization_id = $1`, [A]))).includes("APPEND_ONLY")
      && (await err(() => asUser(central.id, `INSERT INTO organization_product_events (organization_id,product,enabled,reason,actor_user_id) VALUES ($1,'CARE',true,'Motivo inventado',$2)`, [A, central.id], "", true))).includes("permission denied"),
    events);

  // --- Inventario: organización sin Care con datos históricos ------------------------------------------------------
  const routes: string[] = [];
  const walk = (stack: Layer[]) => { for (const l of stack) { if (l.route) for (const m of Object.keys(l.route.methods)) routes.push(`${m.toUpperCase()} ${l.route.path}`); else if (l.handle?.stack) walk(l.handle.stack); } };
  walk((appInstance as unknown as { router: { stack: Layer[] } }).router.stack);
  const orgRoutes = routes.filter((r) => r.split(" ")[1].startsWith("/organizations/:"));
  const filler = randomUUID();
  const concrete = (p: string, o: string) => { let n = 0; return p.replace(/:[A-Za-z]+/g, () => (n++ === 0 ? o : filler)); };
  const ALLOWED = new Set(["GET /organizations/:organizationId/team", "POST /organizations/:organizationId/team/invitations", "POST /organizations/:organizationId/team/invitations/:invitationId/revoke"]);
  // B8 (R3 de 198): lista exacta de las rutas de Network abiertas a organizaciones sin Care (13 de 198 + 3 de 215, N5C: pausar, liberar e historial de decisiones + 1 de 219: la foto de perfil); cualquier otra ruta nueva bajo /network/ se comprueba como el resto.
  const NETWORK_ROUTES = new Set([/* 219: foto de perfil autorizada en una solicitud activa (solo GET) */ "GET /organizations/:organizationId/network/applications/:applicationId/photo", /* 215 (N5C) */ "GET /organizations/:organizationId/network/offers/:offerId/decisions", "POST /organizations/:organizationId/network/applications/:applicationId/release", "POST /organizations/:organizationId/network/offers/:offerId/pause", "GET /organizations/:organizationId/network/identity", "GET /organizations/:organizationId/network/offers", "POST /organizations/:organizationId/network/offers", "GET /organizations/:organizationId/network/offers/:offerId", "PUT /organizations/:organizationId/network/offers/:offerId", "POST /organizations/:organizationId/network/offers/:offerId/publish", "POST /organizations/:organizationId/network/offers/:offerId/resume", "POST /organizations/:organizationId/network/offers/:offerId/close", "GET /organizations/:organizationId/network/offers/:offerId/applications", "GET /organizations/:organizationId/network/applications/:applicationId/credentials", "POST /organizations/:organizationId/network/applications/:applicationId/decision", "POST /organizations/:organizationId/network/applications/:applicationId/hire", "GET /organizations/:organizationId/network/applications/:applicationId/contact"]);
  const isNetwork = (r: string) => NETWORK_ROUTES.has(r);
  check("H0. Las rutas de Network abiertas sin Care son exactamente las 17 previstas (13 de 198, 3 de 215 y 1 de 219)", orgRoutes.filter((r) => r.split(" ")[1].startsWith("/organizations/:organizationId/network/")).every(isNetwork) && [...NETWORK_ROUTES].every((r) => orgRoutes.includes(r)), orgRoutes.filter((r) => r.includes("/network/") && !isNetwork(r)));
  const leaks: string[] = []; const outsiders: string[] = []; const anon: string[] = [];
  for (const r of orgRoutes) {
    if (ALLOWED.has(r)) continue;
    if (isNetwork(r)) continue; // 198: las 13 rutas de Network abiertas sin Care; las cubre verifyNetworkOffers198
    const [m, p] = r.split(" ");
    const asAdmin = await call(m, concrete(p, A), tA, m === "GET" ? undefined : {});
    if (!(asAdmin.status === 403 && asAdmin.body.error === "PRODUCT_NOT_AVAILABLE")) leaks.push(`${r} → ${asAdmin.status} ${asAdmin.body.error ?? ""}`);
    const asOther = await call(m, concrete(p, A), tB, m === "GET" ? undefined : {});
    if (asOther.status !== 403 || asOther.body.error === "PRODUCT_NOT_AVAILABLE") outsiders.push(`${r} → ${asOther.status} ${asOther.body.error ?? ""}`);
    const noToken = await call(m, concrete(p, A), "", m === "GET" ? undefined : {});
    const moduleOff = /\/(contracts|role-terms)(\/|$)/.test(r) && noToken.status === 404; // 152: módulo contractual apagado responde 404 antes de autenticar (comportamiento previo)
    if (noToken.status !== 401 && !moduleOff) anon.push(`${r} → ${noToken.status}`);
  }
  check(`H1. Organización sin Care (con residentes, personal y familia): las ${orgRoutes.filter((r) => !isNetwork(r)).length - ALLOWED.size} rutas de organización restantes (las de Network, 198, aparte) responden 403 PRODUCT_NOT_AVAILABLE a su administración`,
    leaks.length === 0 && orgRoutes.length > 300, leaks.slice(0, 10));
  check("H2. A quien no es miembro, el 403 de siempre (no revela qué productos tiene la organización)", outsiders.length === 0, outsiders.slice(0, 10));
  check("H3. Sin token, cada ruta responde su propio 401 (o el 404 previo del módulo contractual apagado)", anon.length === 0, anon.slice(0, 10));
  const supA403 = await call("GET", `/organizations/${A}/care-recipients`, tSupA);
  const wrkA403 = await call("GET", `/organizations/${A}/me/shifts`, tWrkA);
  check("H4. Supervisión y personal históricos también quedan fuera", supA403.status === 403 && wrkA403.status === 403, [supA403.status, wrkA403.status]);

  // --- La base cierra Care aunque no existiera la guarda ---------------------------------------------------------
  const dbCare = await err(() => withTenantContext({ userId: adminA.id, organizationId: A }, async (trx) => (await (await import("kysely")).sql`SELECT count(*) FROM care_recipients`.execute(trx)).rows));
  let isProductErr = false; try { await withTenantContext({ userId: adminA.id, organizationId: A }, async () => true); } catch (e) { isProductErr = e instanceof ProductNotEnabledError; }
  const dbAny = await err(() => withTenantContext({ userId: adminA.id, organizationId: A, product: "ANY" }, async () => true));
  const dbNet = await err(() => withTenantContext({ userId: adminA.id, organizationId: A, product: "NETWORK" }, async () => true));
  const dbNetB = await err(() => withTenantContext({ userId: adminB.id, organizationId: B, product: "NETWORK" }, async () => true));
  const dbCareB = await err(() => withTenantContext({ userId: adminB.id, organizationId: B }, async () => true));
  check("H5. withTenantContext exige Care por defecto antes de cualquier consulta (sin depender de la guarda)",
    dbCare.includes("does not have CARE") && isProductErr && dbAny === "OK" && dbNet === "OK" && dbNetB.includes("does not have NETWORK") && dbCareB === "OK",
    [dbCare, dbAny, dbNet, dbNetB, dbCareB]);

  // --- Lista permitida y roles --------------------------------------------------------------------------------------
  const team = await call("GET", `/organizations/${A}/team`, tA);
  const invSup = await call("POST", `/organizations/${A}/team/invitations`, tA, { email: email("nuevo-sup"), role: "SUPERVISOR" });
  const invAdm = await call("POST", `/organizations/${A}/team/invitations`, tA, { email: email("nuevo-adm"), role: "ORGANIZATION_ADMIN" });
  const revoke = await call("POST", `/organizations/${A}/team/invitations/${invAdm.body.invitation?.id}/revoke`, tA);
  const teamRoles = await call("POST", `/organizations/${A}/team/roles`, tA, { membershipId: adminAm, role: "SUPERVISOR", enabled: true });
  check("H6. Lista permitida: ver el equipo, invitar solo administración y revocar; roles y supervisión, no",
    team.status === 200 && invSup.status === 409 && invSup.body.error === "ROLE_NOT_AVAILABLE" && invAdm.status === 201 && revoke.status === 200
      && teamRoles.status === 403 && teamRoles.body.error === "PRODUCT_NOT_AVAILABLE",
    [team.status, invSup.status, invSup.body.error, invAdm.status, revoke.status, teamRoles.status]);
  const newUser = await user("rol-nuevo"); const newM = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [newUser.id, A])).rows[0].id;
  const supRole = await err(() => q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code='SUPERVISOR'`, [newM, A]));
  const famRole = await err(() => q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code='FAMILY'`, [newM, A]));
  const admRole = await err(() => q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code='ORGANIZATION_ADMIN'`, [newM, A]));
  const rolesAfter = (await q<{ n: string }>(`SELECT count(*) n FROM user_roles WHERE organization_id = $1`, [A])).rows[0].n;
  check("H7. En la base: sin Care solo se añaden roles de administración; los roles que ya existían no se tocan",
    supRole.includes("NETWORK_ONLY_ADMIN_ROLE") && famRole.includes("NETWORK_ONLY_ADMIN_ROLE") && admRole === "OK" && Number(rolesAfter) === Number(rolesBefore) + 1,
    [supRole, famRole, admRole, rolesBefore, rolesAfter]);

  // --- Lo que ven las personas ---------------------------------------------------------------------------------------
  const meA = await call("GET", "/me", tA), meFam = await call("GET", "/me", tFamA), meWrk = await call("GET", "/me", tWrkA);
  const famRec = await call("GET", "/me/care-recipients", tFamA);
  const famRecOne = await call("GET", `/me/care-recipients/${recA}`, tFamA);
  const orgA = (meA.body.organizations ?? []).find((o: Json) => o.id === A);
  check("H8. /me: la administración ve la organización con sus productos; personal y familia ya no la ven",
    orgA?.products?.join(",") === "NETWORK" && !(meFam.body.organizations ?? []).some((o: Json) => o.id === A) && !(meWrk.body.organizations ?? []).some((o: Json) => o.id === A),
    [orgA?.products, meFam.body.organizations?.length, meWrk.body.organizations?.length]);
  const selWrk = await call("POST", "/me/active-organization", tWrkA, { organizationId: A });
  const selAdm = await call("POST", "/me/active-organization", tA, { organizationId: A });
  check("H8b. Sesión ya abierta: personal no puede elegir la organización sin Care; la administración sí",
    selWrk.status === 403 && selAdm.status === 200, [selWrk.status, selWrk.body.error, selAdm.status]);
  check("H9. La familia deja de ver a su familiar de esa organización (los datos siguen en la base, sin acceso)",
    famRec.status === 200 && !(famRec.body.careRecipients ?? famRec.body.items ?? famRec.body ?? []).toString().includes(recA)
      && JSON.stringify(famRec.body).indexOf(recA) === -1 && famRecOne.status !== 200
      && (await q<{ n: string }>(`SELECT count(*) n FROM care_recipients WHERE id = $1`, [recA])).rows[0].n === "1",
    [famRec.status, famRecOne.status]);

  // --- Organizaciones con Care: sin cambios ---------------------------------------------------------------------------
  const bRec = await call("GET", `/organizations/${B}/care-recipients`, tB);
  const bTeam = await call("GET", `/organizations/${B}/team`, tB);
  const bInvSup = await call("POST", `/organizations/${B}/team/invitations`, tB, { email: email("sup-b"), role: "SUPERVISOR" });
  const meB = await call("GET", "/me", tB);
  check("H10. Una organización con Care funciona igual que antes (residentes, equipo, invitar supervisión, /me con CARE)",
    bRec.status === 200 && JSON.stringify(bRec.body).includes(recB) && bTeam.status === 200 && bInvSup.status === 201
      && (meB.body.organizations ?? []).find((o: Json) => o.id === B)?.products?.join(",") === "CARE",
    [bRec.status, bTeam.status, bInvSup.status]);
  const cRec = await call("GET", `/organizations/${C}/care-recipients`, tC);
  const meC = await call("GET", "/me", tC);
  check("H11. Care y Network juntos: Care sigue disponible y /me muestra los dos productos",
    cRec.status === 200 && (meC.body.organizations ?? []).find((o: Json) => o.id === C)?.products?.join(",") === "CARE,NETWORK", [cRec.status]);

  // --- Volver a encender Care ----------------------------------------------------------------------------------------
  const back = await call("PUT", `/platform/organizations/${A}/products`, tCentral, { care: true, network: false, reason: "Vuelve a ser solo Care" });
  const aRec = await call("GET", `/organizations/${A}/care-recipients`, tA);
  const famBack = await call("GET", "/me/care-recipients", tFamA);
  check("H12. Al volver a encender Care, la organización recupera sus datos intactos", back.status === 200 && aRec.status === 200 && JSON.stringify(aRec.body).includes(recA)
    && JSON.stringify(famBack.body).includes(recA), [back.status, aRec.status, famBack.status]);

  // --- Rendimiento de la guarda ---------------------------------------------------------------------------------------
  const N = 2000;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) await rt.query(`SELECT app_org_has_product($1::uuid, 'CARE') AS care`, [B]);
  const perCall = Number(process.hrtime.bigint() - t0) / 1e6 / N;
  const plan = (await q<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) SELECT care_enabled FROM organizations WHERE id = $1`, [B])).rows.map((r) => r["QUERY PLAN"]).join(" | ");
  check(`R1. Coste de la guarda para una organización con Care: una consulta por clave primaria (${perCall.toFixed(3)} ms de media en ${N} llamadas, ida y vuelta incluida)`,
    perCall < 5 && /Index Scan|Seq Scan/.test(plan), plan.slice(0, 160));

  // --- Independientes: su práctica no publica en Network, pero la persona sigue siendo profesional -------------------
  const indep = await user("indep"); const indepM = await member(indep, I, ["ORGANIZATION_ADMIN"]);
  await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code = 'WORKER'`, [indepM, I]);
  await q(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Profesional Ficticia')`, [indep.id]);
  const tIndep = await login(indep.email);
  const indepProfile = await call("GET", "/me/professional-profile/status", tIndep);
  const indepWallet = await call("GET", "/me/wallet", tIndep);
  const indepOrg = await call("GET", `/organizations/${I}/team`, tIndep);
  const indepProducts = (await q<{ care_enabled: boolean; network_enabled: boolean }>(`SELECT care_enabled, network_enabled FROM organizations WHERE id = $1`, [I])).rows[0];
  check("H13. Independiente: su práctica sigue solo con Care (no publica en Network) y la persona usa su perfil profesional sin bloqueo de producto (Wallet y equipo responden como antes)",
    // La Wallet responde 404 NOT_AVAILABLE porque su interruptor sigue apagado (comportamiento previo, no de 197).
    indepProducts.care_enabled && !indepProducts.network_enabled && indepProfile.status === 200
      && ![indepProfile, indepWallet, indepOrg].some((r) => r.body.error === "PRODUCT_NOT_AVAILABLE" || r.status >= 500),
    [indepProfile.status, indepProfile.body.error, indepWallet.status, indepWallet.body.error, indepOrg.status]);

  check("Z1. Ningún 500 en todo el recorrido", errors500.length === 0, errors500.slice(0, 10));
  check("Z2. Ninguna contraseña ni token en los registros", !logged.some((l) => l.includes(password) || (tA && l.includes(tA))));

  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  const failed = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  process.stdout.write(`${results.length - failed.length}/${results.length} PASS\n`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { process.stdout.write(`ERROR ${(e as Error).stack}\n`); process.exit(1); });
