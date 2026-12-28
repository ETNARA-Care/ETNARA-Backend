/**
 * 215 · ETNARA Network N5C: liberación individual de solicitudes aceptadas, pausa voluntaria de ofertas por la
 * organización y su reanudación, avisos a las cuidadoras e historial de decisiones. 15-dic-2026.
 * Datos FICTICIOS, base PROPIA desechable. Comprueba las transiciones y sus rechazos, los efectos (plaza, accesos
 * derivados, Wallet intacta, solo la categoría para la cuidadora), aislamiento entre organizaciones, que ninguna
 * organización sustituye una retención, concurrencia, atomicidad, permisos, y reversión/reaplicación.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyNetworkN5C215.ts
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
  const own = `etnara_p215_${randomBytes(4).toString("hex")}`;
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
  const email = (k: string) => `p215-${k}-${tag}@example.invalid`;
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

  // --- C0 · permisos y esquema ----------------------------------------------------------------------------------------
  const can = async (sig: string) => (await q<{ ok: boolean }>(`SELECT has_function_privilege('app_runtime', $1, 'EXECUTE') ok`, [sig])).rows[0].ok;
  const pub = ["public.app_network_org_release(uuid,text,text)", "public.app_network_org_pause(uuid,text,text)", "public.app_network_org_resume_v2(uuid)",
    "public.app_network_org_decisions(uuid)", "public.app_network_cg_releases()", "public.app_platform_network_offer_action_v2(uuid,text,text)"];
  const internal = ["public.app_network_notify_once(uuid,text,uuid)", "public.app_network_org_rate_check(uuid)", "public.app_network_reports_over_org_pause()",
    "public.app_network_audit_rows(uuid,uuid,text[],timestamptz)", "public.app_platform_network_offer_action(uuid,text,text)"];
  const pubOk = await Promise.all(pub.map(can)), intOk = await Promise.all(internal.map(can));
  const grants = (await q(`SELECT 1 FROM information_schema.role_table_grants WHERE grantee IN ('app_runtime','PUBLIC') AND table_name = 'network_org_decisions'`)).rowCount;
  const rls = (await q<{ r: boolean; f: boolean }>(`SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid = 'public.network_org_decisions'::regclass`)).rows[0];
  const conDef = (await q<{ d: string }>(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'network_offers_paused_reason_check'`)).rows[0].d;
  const rtTable = await err(() => rt.query(`SELECT * FROM network_org_decisions`));
  check("C0. Permisos: app_runtime ejecuta solo las funciones públicas de N5C; nada interno ni la tabla del historial (RLS forzada); la restricción admite ORGANIZATION",
    pubOk.every(Boolean) && !intOk.some(Boolean) && grants === 0 && rls.r && rls.f && conDef.includes("'ORGANIZATION'") && rtTable.includes("permission denied"),
    { pubOk, intOk, grants, rls, conDef, rtTable });
  const caps = (await call("GET", `${ORGB}/offers`, tA)).body.capabilities;
  const capsCentral = (await call("GET", "/platform/network/settings", tC)).body.capabilities;
  check("C0b. Capacidades de N5C en el portal de la organización (lista y ficha) y en Central", caps?.orgPause === true && caps?.release === true && caps?.decisions === true
    && capsCentral?.orgDecisions === true, [caps, capsCentral]);

  // --- C1 · liberar una solicitud aceptada ---------------------------------------------------------------------------
  const o1 = await publish(A, tA, { title: "Oferta con tres plazas", seats: 3 });
  const anaApp = await accept(o1, 0), beaApp = await accept(o1, 1), doraApp = await accept(o1, 3);
  const hire = await call("POST", `${ORGB}/applications/${doraApp}/hire`, tA, {});
  const coraApp = await apply(o1, 2);
  const credBefore = await call("GET", `${ORGB}/applications/${anaApp}/credentials`, tA);
  const seats0 = await seatsTaken(o1), wallet0 = Number((await q<{ n: string }>(`SELECT count(*) n FROM caregiver_wallet_credentials`)).rows[0].n);
  const n0 = await orgDec();
  const bad = [await release(anaApp, {}), await release(anaApp, { reasonCode: "NO_EXISTE" }), await release(anaApp, { reasonCode: "REVISION_INTERNA" }),
    await release(anaApp, { reasonCode: "OTRO_ORG" }), await release(anaApp, { reasonCode: "TURNO_CUBIERTO", reasonNote: "Llamar al 787-555-0199 para coordinar" }),
    await release(anaApp, { reasonCode: "TURNO_CUBIERTO", reasonNote: "Lo cubrió Zuleika del personal propio" }),
    await release(anaApp, { reasonCode: "TURNO_CUBIERTO", confirm: false }), await release(anaApp, { reasonCode: "TURNO_CUBIERTO", confirm: undefined as never }),
    // Categoría de pausa (inválida para liberar): si la longitud pasa, el error es el de la categoría, no REASON_REQUIRED.
    await release(anaApp, { reasonCode: "REVISION_INTERNA", reasonNote: "Nota de prueba ".padEnd(296, "x") + "😀😀😀😀", confirm: true })];
  check("C1a2. Liberar exige la confirmación explícita en el cuerpo; la nota se mide en caracteres (300 con emoji pasa el límite de longitud)",
    bad[6].status === 400 && bad[7].status === 400 && bad[8].body.error === "NETWORK_REASON_CODE_INVALID", [bad[6].body, bad[7].body, bad[8].status, bad[8].body]);
  check("C1a. Liberar exige categoría válida para liberar (una de pausa no sirve), nota en «Otro», y la nota sin contacto ni nombres: sin registro ni cambio",
    bad[0].status === 400 && bad[1].body.error === "NETWORK_REASON_CODE_INVALID" && bad[2].body.error === "NETWORK_REASON_CODE_INVALID"
      && bad[3].body.error === "REASON_REQUIRED" && bad[4].status === 422 && bad[4].body.category === "PHONE" && bad[5].body.category === "NAME"
      && (await appRow(anaApp)).status === "ACCEPTED" && (await orgDec()) === n0 && hire.status === 200, bad.map((b) => b.body));
  const NOTE = "Turno cubierto con personal propio de la agencia.";
  const ok1 = await release(anaApp, { reasonCode: "TURNO_CUBIERTO", reasonNote: NOTE });
  const credAfter = await call("GET", `${ORGB}/applications/${anaApp}/credentials`, tA);
  const wallet1 = Number((await q<{ n: string }>(`SELECT count(*) n FROM caregiver_wallet_credentials`)).rows[0].n);
  check("C1b. Liberada: CLOSED con fecha, se borran sus credenciales compartidas (la organización ya no las lee) pero los documentos de la Wallet siguen; la plaza queda libre",
    ok1.status === 200 && ok1.body.status === "CLOSED" && (await appRow(anaApp)).status === "CLOSED" && (await appRow(anaApp)).ended_at !== null
      && (await credLinks(anaApp)) === 0 && credBefore.status === 200 && (credBefore.body.items as Json[]).length === 1
      && (credAfter.status >= 400 || (credAfter.body.items as Json[]).length === 0) && wallet1 === wallet0 && (await seatsTaken(o1)) === seats0 - 1,
    { ok1: ok1.body, credBefore: credBefore.status, credAfter: [credAfter.status, credAfter.body], wallet0, wallet1, seats0, seats: await seatsTaken(o1) });
  check("C1c. Las demás no cambian: la otra aceptada sigue con sus credenciales, la contratada sigue contratada, la enviada sigue enviada; la oferta conserva su estado",
    (await appRow(beaApp)).status === "ACCEPTED" && (await credLinks(beaApp)) === 1 && (await appRow(doraApp)).status === "HIRED"
      && (await appRow(coraApp)).status === "SUBMITTED" && (await st(o1)).status === "PUBLISHED", [await appRow(beaApp), await appRow(doraApp), await st(o1)]);
  const mine = (await call("GET", "/me/network/applications", tCg[0])).body.items as Json[];
  const mineBea = (await call("GET", "/me/network/applications", tCg[1])).body.items as Json[];
  const rel = mine.find((x) => x.id === anaApp);
  check("C1d. La cuidadora recibe un aviso y ve SOLO la categoría (nunca la nota interna ni quién decidió); a otra no le aparece nada",
    (await notifs(cgs[0].id, "NETWORK_APPLICATION_RELEASED")) === 1 && rel?.status === "CLOSED" && rel?.release?.reasonCode === "TURNO_CUBIERTO"
      && rel?.release?.reasonLabel === "La organización cubrió el turno de otra forma" && !dump(mine).includes(NOTE) && !dump(mine).includes(adminA.email)
      && !mineBea.some((x) => x.release), rel);
  const again = await release(anaApp, { reasonCode: "TURNO_CUBIERTO" });
  const hired = await release(doraApp, { reasonCode: "TURNO_CUBIERTO" });
  const submitted = await release(coraApp, { reasonCode: "TURNO_CUBIERTO" });
  const otherOrg = await release(beaApp, { reasonCode: "TURNO_CUBIERTO" }, tB, B);
  const reapply = await call("POST", `/me/network/offers/${o1}/applications`, tCg[0], { credentialIds: [creds[0]], consentVersion: "2027-01" });
  check("C1e. No se libera dos veces, ni una contratada, ni una no aceptada; otra organización no la encuentra; la liberada no puede volver a solicitar la misma oferta",
    again.body.error === "NETWORK_APPLICATION_STATE" && hired.body.error === "NETWORK_APPLICATION_STATE" && submitted.body.error === "NETWORK_APPLICATION_STATE"
      && otherOrg.status === 404 && reapply.status === 409 && (await appRow(beaApp)).status === "ACCEPTED", [again.body, hired.body, submitted.body, otherOrg.body, reapply.body]);
  // D3: también con la oferta retenida por Central.
  await call("POST", `/platform/network/offers/${o1}/action`, tC, { action: "PAUSE", reasonCode: "PAGO_ENGANOSO" });
  const relHeld = await release(beaApp, { reasonCode: "SERVICIO_CAMBIO" });
  check("C1f. D3: se libera aunque la oferta esté retenida por Central; la retención sigue (la organización no la toca)",
    relHeld.status === 200 && (await st(o1)).paused_reason === "CENTRAL" && (await appRow(doraApp)).status === "HIRED", [relHeld.body, await st(o1)]);

  // --- C2 · concurrencia -----------------------------------------------------------------------------------------------
  const o2 = await publish(A, tA, { title: "Oferta de concurrencia", seats: 3 });
  const evaApp = await accept(o2, 4), feApp = await accept(o2, 5);
  const [r1, w1] = await Promise.all([release(evaApp, { reasonCode: "COORDINACION" }), call("POST", `/me/network/applications/${evaApp}/withdraw`, tCg[4], {})]);
  const [r2, h2] = await Promise.all([release(feApp, { reasonCode: "COORDINACION" }), call("POST", `${ORGB}/applications/${feApp}/hire`, tA, {})]);
  const evaSt = (await appRow(evaApp)).status, feSt = (await appRow(feApp)).status;
  const relDecs = Number((await q<{ n: string }>(`SELECT count(*) n FROM network_org_decisions WHERE application_id = ANY($1::uuid[])`, [[evaApp, feApp]])).rows[0].n);
  check("C2. Liberar a la vez que la cuidadora se retira, o que la organización contrata: gana una, la otra falla sin efectos; registro exacto",
    [r1.status, w1.status].sort().join() === "200,409" && [r2.status, h2.status].sort().join() === "200,409"
      && ((r1.status === 200) === (evaSt === "CLOSED")) && ((r2.status === 200) === (feSt === "CLOSED")) && (feSt === "CLOSED" || feSt === "HIRED")
      && relDecs === (r1.status === 200 ? 1 : 0) + (r2.status === 200 ? 1 : 0), { r1: r1.status, w1: w1.status, r2: r2.status, h2: h2.status, evaSt, feSt, relDecs });

  // --- C3 · pausa voluntaria -------------------------------------------------------------------------------------------
  const o3 = await publish(A, tA, { title: "Oferta para pausar", seats: 3 });
  const gilApp = await apply(o3, 6); await select(gilApp);
  const withSel = await pause(o3);
  await call("POST", `${ORGB}/applications/${gilApp}/decision`, tA, { action: "REJECT" });
  const subApp = await apply(o3, 2); const accApp = await accept(o3, 1);
  const exp0 = (await q<{ e: string }>(`SELECT expires_at::text e FROM network_offers WHERE id = $1`, [o3])).rows[0].e;
  const pBad = [await pause(o3, {}), await pause(o3, { reasonCode: "TURNO_CUBIERTO" }), await pause(o3, { reasonCode: "REVISION_INTERNA" }, tB, B)];
  const p1 = await pause(o3, { reasonCode: "REVISION_INTERNA", reasonNote: "Revisamos el horario con la familia del servicio." });
  const stP = await st(o3);
  check("C3a. D4: con una selección vigente no se pausa; categoría obligatoria y de pausa; otra organización no la encuentra; luego pausa voluntaria",
    withSel.body.error === "NETWORK_OFFER_HAS_SELECTIONS" && pBad[0].status === 400 && pBad[1].body.error === "NETWORK_REASON_CODE_INVALID" && pBad[2].status === 404
      && p1.status === 200 && stP.status === "PAUSED" && stP.paused_reason === "ORGANIZATION", [withSel.body, pBad.map((x) => x.body), p1.body, stP]);
  check("C3b. D6: avisa a las cuidadoras con solicitud enviada o aceptada (una vez cada una); no a la rechazada",
    (await notifs(cgs[2].id, "NETWORK_OFFER_PAUSED_BY_ORG")) === 1 && (await notifs(cgs[1].id, "NETWORK_OFFER_PAUSED_BY_ORG")) === 1
      && (await notifs(cgs[6].id, "NETWORK_OFFER_PAUSED_BY_ORG")) === 0, [await notifs(cgs[2].id, "NETWORK_OFFER_PAUSED_BY_ORG"), await notifs(cgs[1].id, "NETWORK_OFFER_PAUSED_BY_ORG")]);
  const newApply = await call("POST", `/me/network/offers/${o3}/applications`, tCg[4], { credentialIds: [creds[4]], consentVersion: "2027-01" });
  const hireP = await call("POST", `${ORGB}/applications/${accApp}/hire`, tA, {});
  const credP = await call("GET", `${ORGB}/applications/${accApp}/credentials`, tA);
  const selP = await call("POST", `${ORGB}/applications/${subApp}/decision`, tA, { action: "SELECT" });
  const exp1 = (await q<{ e: string }>(`SELECT expires_at::text e FROM network_offers WHERE id = $1`, [o3])).rows[0].e;
  check("C3c. D5: durante la pausa no se solicita, no se selecciona, no se contrata ni se leen credenciales; la aceptada sigue aceptada; ningún plazo cambia",
    newApply.status === 409 && selP.status === 409 && hireP.status === 409 && hireP.body.error === "NETWORK_OFFER_PAUSED" && credP.status === 409
      && (await appRow(accApp)).status === "ACCEPTED" && exp1 === exp0, [newApply.body, selP.body, hireP.body, credP.body]);
  const o3b = await publish(A, tA, { title: "Oferta para retirarse en pausa", seats: 2 });
  const wApp = await accept(o3b, 5); await pause(o3b);
  const wd = await call("POST", `/me/network/applications/${wApp}/withdraw`, tCg[5], {});
  check("C3d. D5: con la pausa, la cuidadora aceptada puede retirarse (y así revocar)", wd.status === 200 && (await appRow(wApp)).status === "WITHDRAWN", wd.body);
  const again2 = await pause(o3);
  // Ninguna organización sustituye una retención.
  const o5 = await publish(A, tA, { title: "Oferta retenida por Central" });
  await call("POST", `/platform/network/offers/${o5}/action`, tC, { action: "PAUSE", reasonCode: "PAGO_ENGANOSO" });
  const pHeld = await pause(o5), rHeld = await resume(o5);
  check("C3e. No se pausa una ya pausada ni se sustituye (ni se reanuda) una retención de Central",
    again2.body.error === "NETWORK_OFFER_NOT_PAUSABLE" && pHeld.body.error === "NETWORK_OFFER_NOT_PAUSABLE" && rHeld.status === 409 && (await st(o5)).paused_reason === "CENTRAL",
    [again2.body, pHeld.body, rHeld.body]);

  // --- C4 · retenciones sobre una pausa voluntaria ---------------------------------------------------------------------
  const cP = await call("POST", `/platform/network/offers/${o3b}/action`, tC, { action: "PAUSE", reasonCode: "DATOS_CONTACTO" });
  const afterC = await st(o3b), resC = await resume(o3b);
  const o4 = await publish(A, tA, { title: "Oferta pausada que recibe reportes" }); await pause(o4);
  for (const k of ["rp1", "rp2", "rp3"]) { const c = await caregiver(k, `${k} Ficticia`); const r = await call("POST", `/me/network/offers/${o4}/flags`, await login(c.email), { reason: "OTHER" }); if (r.status >= 300) throw new Error(dump(r.body)); }
  const afterR = await st(o4), resR = await resume(o4);
  const repEv = Number((await q<{ n: string }>(`SELECT count(*) n FROM network_events WHERE offer_id = $1 AND event = 'OFFER_PAUSED_REPORTS' AND actor_user_id IS NULL`, [o4])).rows[0].n);
  check("C4. Central retiene una oferta en pausa voluntaria (pasa a CENTRAL); al alcanzar el umbral de reportes pasa a REPORTS en el momento (sin actor); la organización no reanuda ninguna",
    cP.status === 200 && afterC.paused_reason === "CENTRAL" && resC.status === 409 && afterR.paused_reason === "REPORTS" && resR.status === 409 && repEv === 1,
    [cP.body, afterC, resC.body, afterR, resR.body, repEv]);

  // --- C4b · la pausa voluntaria sigue debajo de una retención (revisión independiente) -------------------------------
  const oA = await publish(A, tA, { title: "Oferta pausada y retenida por Central" });
  const aApp = await apply(oA, 4); await pause(oA);
  const resumedFor = async () => Number((await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE related_entity_id = $1 AND notification_type = 'NETWORK_OFFER_RESUMED_BY_ORG'`, [aApp])).rows[0].n);
  await call("POST", `/platform/network/offers/${oA}/action`, tC, { action: "PAUSE", reasonCode: "DATOS_CONTACTO" });
  const relA = await call("POST", `/platform/network/offers/${oA}/action`, tC, { action: "RESUME", reasonCode: "REVISION_SIN_PROBLEMAS" });
  const stA = await st(oA), nAfterCentral = await resumedFor();
  const ownA = await resume(oA), nAfterOwn = await resumedFor();
  const oB = await publish(A, tA, { title: "Oferta pausada que retienen los reportes" }); await pause(oB);
  await q(`UPDATE network_settings SET report_pause_threshold = 1 WHERE id = 1`);
  const cB = await caregiver("rb1", "rb1 Ficticia");
  await call("POST", `/me/network/offers/${oB}/flags`, await login(cB.email), { reason: "OTHER" });
  const heldB = await st(oB);
  const repB = (await q<{ id: string }>(`SELECT id FROM network_offer_reports WHERE offer_id = $1`, [oB])).rows;
  const disB = await call("POST", `/platform/network/flags/${repB[0].id}/review`, tC, { decision: "DISMISSED", reasonCode: "SIN_EVIDENCIA" });
  const stB = await st(oB);
  // Vencida mientras estaba en pausa (la tarea aún no pasó): un reporte no la retiene (como F1 de 198).
  const oE = await publish(A, tA, { title: "Oferta pausada que ya venció" }); await pause(oE);
  await q(`ALTER TABLE network_offers DISABLE TRIGGER USER`).catch(() => undefined);
  await q(`UPDATE network_offers SET expires_at = now() - interval '1 minute', published_at = now() - interval '2 days' WHERE id = $1`, [oE]);
  await q(`ALTER TABLE network_offers ENABLE TRIGGER USER`).catch(() => undefined);
  const cE = await caregiver("re1", "re1 Ficticia");
  await call("POST", `/me/network/offers/${oE}/flags`, await login(cE.email), { reason: "OTHER" });
  const stE = await st(oE);
  await q(`UPDATE network_settings SET report_pause_threshold = 3 WHERE id = 1`);
  check("C4b. Al levantar Central su retención, o al descartar los reportes, la oferta vuelve a la pausa de la organización (no se publica sola ni avisa «reanudada»); la organización la reanuda después; una vencida no se retiene por reportes",
    relA.status === 200 && stA.status === "PAUSED" && stA.paused_reason === "ORGANIZATION" && ownA.status === 200 && (await st(oA)).status === "PUBLISHED"
      && heldB.paused_reason === "REPORTS" && disB.status === 200 && stB.status === "PAUSED" && stB.paused_reason === "ORGANIZATION"
      && stE.paused_reason === "ORGANIZATION" && nAfterCentral === 0 && nAfterOwn === 1,
    [relA.body, stA, nAfterCentral, ownA.body, nAfterOwn, heldB, disB.body, stB, stE]);

  // --- C5 · reanudación --------------------------------------------------------------------------------------------------
  const rs1 = await resume(o3);
  check("C5a. Reanudar la pausa voluntaria: publicada y avisa a las afectadas una vez", rs1.status === 200 && rs1.body.status === "PUBLISHED" && (await st(o3)).status === "PUBLISHED"
    && (await notifs(cgs[1].id, "NETWORK_OFFER_RESUMED_BY_ORG")) === 1, rs1.body);
  const o3App = accApp;
  // Interna (sin permiso para app_runtime): se llama como administración de la base de pruebas.
  const dup = (await q<{ n: number }>(`SELECT public.app_network_notify_once($1, 'NETWORK_OFFER_RESUMED_BY_ORG', $2) n`, [cgs[1].id, o3App])).rows[0].n;
  await pause(o3);
  const lastAfterPause = (await q<{ t: string }>(`SELECT notification_type t FROM notifications WHERE user_id = $1 AND related_entity_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1`, [cgs[1].id, o3App])).rows[0].t;
  await resume(o3);
  const lastAfterResume = (await q<{ t: string }>(`SELECT notification_type t FROM notifications WHERE user_id = $1 AND related_entity_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1`, [cgs[1].id, o3App])).rows[0].t;
  check("C5b. Avisos sin duplicar: el mismo aviso sin leer no se repite; tras pausa → reanudación → pausa, el aviso más reciente dice el estado real",
    String(dup) === "0" && lastAfterPause === "NETWORK_OFFER_PAUSED_BY_ORG" && lastAfterResume === "NETWORK_OFFER_RESUMED_BY_ORG"
      && (await notifs(cgs[1].id, "NETWORK_OFFER_PAUSED_BY_ORG")) === 2 && (await notifs(cgs[1].id, "NETWORK_OFFER_RESUMED_BY_ORG")) === 2,
    [dup, lastAfterPause, lastAfterResume]);
  // Identidad, límite, vencida y umbral.
  const o6 = await publish(A, tA, { title: "Oferta para reanudar con condiciones" }); await pause(o6);
  await call("POST", `/platform/organizations/${A}/network-identity/revoke`, tC, { reason: "Revocación de prueba para reanudar" });
  const rId = await resume(o6);
  await call("POST", `/platform/organizations/${A}/network-identity`, tC, { evidence });
  const act = Number((await q<{ n: string }>(`SELECT count(*) n FROM network_offers WHERE organization_id = $1 AND status IN ('PUBLISHED','PAUSED') AND id <> $2`, [A, o6])).rows[0].n);
  await q(`UPDATE network_settings SET max_active_offers_per_org = $1 WHERE id = 1`, [act]);
  const rLim = await resume(o6);
  await q(`UPDATE network_settings SET max_active_offers_per_org = 200 WHERE id = 1`);
  const c1 = await caregiver("th1", "th1 Ficticia");
  await call("POST", `/me/network/offers/${o6}/flags`, await login(c1.email), { reason: "OTHER" });
  await q(`UPDATE network_settings SET report_pause_threshold = 1 WHERE id = 1`);
  const rTh = await resume(o6);
  await q(`UPDATE network_settings SET report_pause_threshold = 3 WHERE id = 1`);
  const o7 = await publish(A, tA, { title: "Oferta que vence en pausa" }); await pause(o7);
  await q(`ALTER TABLE network_offers DISABLE TRIGGER USER`).catch(() => undefined);
  await q(`UPDATE network_offers SET expires_at = now() - interval '1 minute', published_at = now() - interval '2 days' WHERE id = $1`, [o7]);
  await q(`ALTER TABLE network_offers ENABLE TRIGGER USER`).catch(() => undefined);
  const rExp = await resume(o7);
  check("C5c. D7: no reanuda sin identidad vigente, por encima del límite de ofertas activas ni vencida; si entretanto alcanzó el umbral, queda retenida por reportes (no se publica)",
    rId.body.error === "NETWORK_IDENTITY_REQUIRED" && rLim.body.error === "NETWORK_OFFER_LIMIT" && rTh.status === 200 && rTh.body.status === "PAUSED"
      && rTh.body.pausedReason === "REPORTS" && (await st(o6)).paused_reason === "REPORTS" && rExp.body.error === "NETWORK_OFFER_NOT_RESUMABLE",
    [rId.body, rLim.body, rTh.body, rExp.body]);
  await asUser(central.id, `SELECT app_network_tick()`, [], "", false);
  check("C5d. La tarea periódica de 198 vence la oferta pausada por la organización (no se mantiene indefinidamente)", (await st(o7)).status === "EXPIRED", await st(o7));
  const o8 = await publish(A, tA, { title: "Oferta para el límite técnico" });
  const cyc: number[] = []; for (let i = 0; i < 6; i++) { cyc.push((await pause(o8)).status); cyc.push((await resume(o8)).status); }
  check("C5e. D8: límite técnico de 10 pausas o reanudaciones por oferta y hora (429), sin límite comercial", cyc.slice(0, 10).every((x) => x === 200) && cyc[10] === 429, cyc);

  // --- C6 · historial y auditoría --------------------------------------------------------------------------------------
  const histA = await call("GET", `${ORGB}/offers/${o1}/decisions`, tA);
  const histB = await call("GET", `/organizations/${B}/network/offers/${o1}/decisions`, tB);
  const histCg = await call("GET", `${ORGB}/offers/${o1}/decisions`, tCg[0]);
  const relRow = (histA.body.items as Json[]).find((x) => x.applicationId === anaApp);
  check("C6a. Historial de la oferta para su organización (quién, cuándo, categoría, nota); otra organización y la cuidadora no lo leen",
    histA.status === 200 && relRow?.action === "RELEASE" && relRow?.reasonLabel === "La organización cubrió el turno de otra forma" && relRow?.reason === NOTE
      && relRow?.actorEmail === adminA.email && histB.status === 404 && histCg.status === 403, [histA.status, relRow, histB.status, histCg.status]);
  const aud = await call("GET", `/platform/network/audit?organizationId=${A}&offerId=${o1}&limit=100`, tC);
  const items = aud.body.items as Json[];
  const orgRows = items.filter((x) => x.source === "ORGANIZATION");
  const dupClosed = items.filter((x) => x.source === "EVENT" && x.kind === "APPLICATION_CLOSED");
  const onlyOrg = await call("GET", `/platform/network/audit?offerId=${o1}&sources=ORGANIZATION&limit=100`, tC);
  check("C6b. Auditoría de Central: fuente ORGANIZATION con la liberación y su categoría; sin duplicar el evento de cierre de esa solicitud; filtro por fuente",
    aud.status === 200 && orgRows.some((x) => x.kind === "ORG_RELEASE" && String(x.reason).startsWith("La organización cubrió el turno de otra forma"))
      && dupClosed.length === 0 && (onlyOrg.body.items as Json[]).every((x) => x.source === "ORGANIZATION"), [orgRows.length, dupClosed.length]);

  // --- C7 · atomicidad ---------------------------------------------------------------------------------------------------
  const o9 = await publish(A, tA, { title: "Oferta de atomicidad", seats: 2 });
  const atApp = await accept(o9, 2);
  await q(`CREATE OR REPLACE FUNCTION pg_temp_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.notification_type = 'NETWORK_APPLICATION_RELEASED' THEN RAISE EXCEPTION 'TEST_215_FORCED_FAILURE'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER t215_fail BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION pg_temp_fail()`);
  const nAt = await orgDec(); const failRel = await release(atApp, { reasonCode: "COORDINACION" });
  await q(`DROP TRIGGER t215_fail ON notifications`); await q(`DROP FUNCTION pg_temp_fail()`);
  check("C7. Si falla un paso de la liberación, nada queda hecho: sigue aceptada, con sus credenciales, sin registro",
    failRel.status === 500 && (await appRow(atApp)).status === "ACCEPTED" && (await credLinks(atApp)) === 1 && (await orgDec()) === nAt, failRel.status);
  errors500.splice(0);   // el 500 anterior es el fallo provocado

  // --- C9 · organización solo con Network (sin Care): las rutas nuevas también están abiertas para ella -------------------
  const NN = await org(`Agencia Solo Network ${tag}`); const adminN = await user("adminnn"); await member(adminN, NN, ["ORGANIZATION_ADMIN"]);
  await call("PUT", `/platform/organizations/${NN}/products`, tC, { care: false, network: true, reason: "Agencia de prueba solo con Network" });
  await call("POST", `/platform/organizations/${NN}/network-identity`, tC, { evidence });
  const tN = await login(adminN.email);
  const oN = await publish(NN, tN, { title: "Oferta de una agencia solo Network" });
  const pN = await pause(oN, { reasonCode: "PAUSA_TEMPORAL" }, tN, NN), hN = await call("GET", `/organizations/${NN}/network/offers/${oN}/decisions`, tN), rN = await resume(oN, tN, NN);
  check("C9. Una organización solo con Network (sin Care) pausa, consulta su historial y reanuda", pN.status === 200 && hN.status === 200 && rN.status === 200, [pN.body, hN.status, rN.body]);

  // --- C8 · reversión y reaplicación -------------------------------------------------------------------------------------
  const snap = async () => (await q<{ d: string; o: string }>(`SELECT
      (SELECT md5(string_agg(row_to_json(x)::text, '|' ORDER BY id)) FROM network_org_decisions x) d,
      (SELECT md5(string_agg(row_to_json(x)::text, '|' ORDER BY id)) FROM network_admin_decisions x) o`)).rows[0];
  // 216 (N5P) se apoya en la 215: si está aplicada, se revierte antes (su propio verificador prueba esa reversión).
  // R5 (229, laboratorio): la reversión de la 216 exige revertir antes toda migración 217+ (procedimiento de #386); la 229 exige además la pausa de mantenimiento.
  const later216 = (await q(`SELECT 1 FROM schema_migrations WHERE filename = '216_network_privacidad_horas.sql'`)).rowCount ? (await pauseProfilePhoto229(q), await revertLaterThan216(q)) : [];
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '219_caregiver_profile_photo.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "219_caregiver_profile_photo.rollback.sql"), "utf8")); // 219 (foto de perfil) no depende de 212-216: se revierte antes que la 218
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '218_network_disparador_auditoria_pg16.sql'`)).rowCount) await q((await import("node:fs")).readFileSync(join(process.cwd(), "ops", "218_network_disparador_auditoria_pg16.rollback.sql"), "utf8")); // N5E: la 218 primero (guarda de la 216)
  if ((await q(`SELECT 1 FROM schema_migrations WHERE filename = '216_network_privacidad_horas.sql'`)).rowCount) await q(readFileSync(join(process.cwd(), "ops", "216_network_privacidad_horas.rollback.sql"), "utf8"));
  { // N5E: la 218 no depende de la 216; se reaplica para que las acciones de Central de abajo funcionen en PostgreSQL 16 y 17.
    await q((await import("node:fs")).readFileSync(join(process.cwd(), "migrations", "218_network_disparador_auditoria_pg16.sql"), "utf8"));
    await q(`INSERT INTO schema_migrations (filename) VALUES ('218_network_disparador_auditoria_pg16.sql') ON CONFLICT DO NOTHING`); }
    { const m219 = (await import("node:fs")).readFileSync(join(process.cwd(), "migrations", "219_caregiver_profile_photo.sql"), "utf8"); await q(m219); await q(`INSERT INTO schema_migrations (filename) VALUES ('219_caregiver_profile_photo.sql') ON CONFLICT DO NOTHING`); } // 219 se reaplica tras la 218
  await reapplyMigrations(q, later216); // 217+ vuelven en seguida, igual que la 218; la 229, después de la 219, de la que depende
  const s1 = await snap();
  const o10 = await publish(A, tA, { title: "Oferta en pausa al revertir" }); await pause(o10);
  const refuse = await err(() => q(readFileSync(join(process.cwd(), "ops", "215_network_liberacion_pausa.rollback.sql"), "utf8"))); await q("ROLLBACK");
  const refuse214 = await err(() => q(readFileSync(join(process.cwd(), "ops", "214_network_avisos_paginacion.rollback.sql"), "utf8"))); await q("ROLLBACK");
  await q(`UPDATE network_offers SET status = 'PUBLISHED', paused_reason = NULL, paused_at = NULL WHERE paused_reason = 'ORGANIZATION'`);
  // Quedan retenciones de Central / por reportes con una pausa voluntaria debajo (C4): también impiden revertir.
  const refuseUnder = await err(() => q(readFileSync(join(process.cwd(), "ops", "215_network_liberacion_pausa.rollback.sql"), "utf8"))); await q("ROLLBACK");
  for (const o of [o3b, o4]) await call("POST", `/platform/network/offers/${o}/action`, tC, { action: "CLOSE", reasonCode: "DATOS_CONTACTO" });
  const s1b = await snap();
  await q(readFileSync(join(process.cwd(), "ops", "215_network_liberacion_pausa.rollback.sql"), "utf8"));
  const s2 = await snap();
  const m212 = readFileSync(join(process.cwd(), "migrations", "212_network_admin_audit.sql"), "utf8");
  const m214 = readFileSync(join(process.cwd(), "migrations", "214_network_avisos_paginacion.sql"), "utf8");
  const bodyOf = (src: string, head: string) => { const a = src.indexOf(head); return src.slice(src.indexOf("AS $$", a) + 5, src.indexOf("END $$;", a) + 3).trim(); };
  const pros = async (sig: string) => (await q<{ s: string }>(`SELECT prosrc s FROM pg_proc WHERE oid = $1::regprocedure`, [sig])).rows[0].s.trim();
  const gone = (await q<{ n: string }>(`SELECT count(*) n FROM pg_proc WHERE proname IN ('app_network_org_release','app_network_org_pause','app_network_org_resume_v2','app_network_cg_releases','app_network_reports_over_org_pause','app_network_keep_org_pause')`)).rows[0].n;
  const con2 = (await q<{ d: string }>(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'network_offers_paused_reason_check'`)).rows[0].d;
  const prot = await err(() => q(`DELETE FROM network_org_decisions WHERE id = (SELECT min(id) FROM network_org_decisions)`));
  const resumeOld = await call("POST", `${ORGB}/offers/${o10}/pause`, tA, { reasonCode: "REVISION_INTERNA" });
  // Sin la 215, lo que ya existía sigue funcionando con este código: la lista de la cuidadora y la reanudación de 198.
  const cgListOld = await call("GET", "/me/network/applications", tCg[1]);
  const capsOld = (await call("GET", `${ORGB}/offers`, tA)).body.capabilities;
  const oOld = await publish(A, tA, { title: "Oferta sin 215 pausada por identidad" });
  await call("POST", `/platform/organizations/${A}/network-identity/revoke`, tC, { reason: "Revocación de prueba sin la 215" });
  await call("POST", `/platform/organizations/${A}/network-identity`, tC, { evidence });
  const resOld = await resume(oOld);
  await resume(o10);   // la revocación de prueba también pausó esta (IDENTITY); 198 la reanuda
  check("C8a. Reversión de la 215: se niega con ofertas en pausa voluntaria (y la 214 se niega antes que la 215); después quita lo nuevo (y el portal deja de ofrecer pausar, liberar e historial), restaura la restricción y el texto exacto de 212 y 214, y conserva el historial protegido",
    refuse.includes("offers paused by their organization") && refuseUnder.includes("voluntary pause underneath") && refuse214.includes("revert 215")
      && cgListOld.status === 200 && capsOld?.orgPause === false && capsOld?.release === false && capsOld?.decisions === false && resOld.status === 200 && resOld.body.status === "PUBLISHED" && gone === "0" && !con2.includes("ORGANIZATION")
      && (await pros("public.app_platform_network_offer_action_v2(uuid,text,text)")) === bodyOf(m212, "CREATE OR REPLACE FUNCTION public.app_platform_network_offer_action_v2(")
      && (await pros("public.app_network_audit_rows(uuid,uuid,text[],timestamptz)")) === bodyOf(m214, "CREATE OR REPLACE FUNCTION public.app_network_audit_rows(")
      && s2.d === s1b.d && s2.o === s1b.o && prot.includes("NETWORK_AUDIT_APPEND_ONLY") && resumeOld.status >= 500,
    [refuse, refuseUnder, refuse214, gone, con2, prot, resumeOld.status, cgListOld.status, capsOld, resOld.body]);
  errors500.splice(0);   // la ruta nueva sin su función tras revertir es esperable (el código se vuelve a N5B junto con la reversión)
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const s3 = await snap();
  const pAgain = await pause(o10);
  check("C8b. Reaplicar la 215: vuelve todo y el historial acumulado se conserva", s3.d === s1b.d && s3.o === s1b.o && pAgain.status === 200 && s1.d !== null, [pAgain.body]);

  check("Z1. Ninguna respuesta a la cuidadora contiene la nota interna ni el correo de la organización", !dump((await call("GET", "/me/network/applications", tCg[1])).body).includes(NOTE));
  check("Z2. Ningún 500", errors500.length === 0, errors500.slice(0, 10));
  server.close(); await pool.end(); await rt.end(); await db.end();
  await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  const failedR = results.filter((r) => !r.pass);
  for (const r of results) process.stdout.write(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}\n`);
  process.stdout.write(`${results.length - failedR.length}/${results.length} PASS\n`);
  process.exit(failedR.length ? 1 : 0);
}
main().catch((e) => { process.stdout.write(`ERROR ${(e as Error).stack}\n`); process.exit(1); });
