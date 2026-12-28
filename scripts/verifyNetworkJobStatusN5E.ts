/**
 * N5E · indicador interno de la tarea de Network (GET /platform/network/job-status).
 *
 * Comprueba, contra una base desechable con todas las migraciones y el backend real en proceso:
 *   J1 sin sesión 401; administración de organización y cuidadora 403 (solo ETNARA Central).
 *   J2 antes de arrancar la tarea: networkJob "on", 0 ejecuciones, no saludable.
 *   J3 tras arrancarla: al menos una ejecución terminada bien, sin atrasos, saludable.
 *   J4 un aviso diferido cuya ventana ya pasó lo marca: overdueNotices 1 y no saludable; al entregarse, 0.
 *   J5 la respuesta solo tiene las claves previstas (sin variables, secretos, direcciones ni datos personales) y no se guarda en caché.
 *   Z1 ningún 500.
 *
 *   MIGRATIONS_DATABASE_URL=postgres://postgres@localhost:5432/postgres ETNARA_DISPOSABLE_DB=true npx tsx scripts/verifyNetworkJobStatusN5E.ts
 */
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");
process.env.NETWORK_JOB = "on";

const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ALLOWED_KEYS = ["networkJob", "startedAt", "lastTickAt", "lastTickOk", "lastTickDeliveredNotices", "ticks", "failedTicks", "intervalMinutes",
  "minutesSinceLastTick", "overdueNotices", "healthy"].sort();

async function main() {
  const own = `etnara_n5e_job_${randomBytes(4).toString("hex")}`;
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect(); await srv.query(`CREATE DATABASE ${own}`);
  const u = new URL(serverUrl!); u.pathname = `/${own}`; const adminUrl = u.toString();
  { const m = new pg.Client({ connectionString: adminUrl }); await m.connect(); const log = console.log; console.log = () => undefined;
    try { await applyPendingMigrations(m, join(process.cwd(), "migrations")); } finally { console.log = log; await m.end(); } }
  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const rt = new URL(adminUrl); rt.username = "app_runtime"; rt.password = runtimePassword; process.env.DATABASE_URL = rt.toString();

  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { startNetworkWorker, networkTrackedTick } = await import("../src/modules/network/network.worker.js");
  const { pool } = await import("../src/config/db.js");
  const app = createApp(); const server = app.listen(0); await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex"); const hash = await hashPassword(password);
  const errors500: string[] = [];
  const call = async (path: string, token = "", method = "GET", body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    let json: Record<string, unknown> = {}; try { json = JSON.parse(await res.text()); } catch { /* vacío */ }
    if (res.status >= 500) errors500.push(`${path} ${res.status}`);
    return { status: res.status, body: json, cache: res.headers.get("cache-control") };
  };
  const user = async (email: string) => (await q<{ id: string }>(`INSERT INTO users (email,password_hash,status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
  const login = async (email: string) => (await call("/auth/login", "", "POST", { email, password })).body.token as string;
  const org = (await q<{ id: string }>(`INSERT INTO organizations (name,organization_type,status) VALUES ('Agencia Ficticia Indicador','HOME_CARE_AGENCY','active') RETURNING id`)).rows[0].id;
  const adminId = await user("admin.indicador@ficticio.invalid");
  const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id,organization_id,status) VALUES ($1,$2,'active') RETURNING id`, [adminId, org])).rows[0].id;
  await q(`INSERT INTO user_roles (organization_membership_id,organization_id,role_id) SELECT $1,$2,id FROM roles WHERE code='ORGANIZATION_ADMIN'`, [m, org]);
  const cgId = await user("cuidadora.indicador@ficticio.invalid"); await q(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Cuidadora Ficticia')`, [cgId]);
  const centralId = await user("central.indicador@ficticio.invalid"); await q(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [centralId]);
  const [tA, tW, tC] = [await login("admin.indicador@ficticio.invalid"), await login("cuidadora.indicador@ficticio.invalid"), await login("central.indicador@ficticio.invalid")];
  const P = "/platform/network/job-status";

  const [anon, asAdmin, asWorker] = [await call(P), await call(P, tA), await call(P, tW)];
  check("J1. Solo Central: sin sesión 401; administración de organización y cuidadora 403", anon.status === 401 && asAdmin.status === 403 && asWorker.status === 403,
    [anon.status, asAdmin.status, asWorker.status]);

  const before = await call(P, tC);
  check("J2. Antes de arrancar la tarea: encendida por la variable, 0 ejecuciones, no saludable (la variable sola no basta)",
    before.status === 200 && before.body.networkJob === "on" && before.body.ticks === 0 && before.body.healthy === false, before.body);

  const stop = startNetworkWorker();
  let after = await call(P, tC);
  for (let i = 0; i < 50 && !(Number(after.body.ticks) >= 1); i++) { await sleep(200); after = await call(P, tC); }
  check("J3. Tras arrancar: al menos una ejecución terminada bien, sin atrasos, saludable",
    after.body.ticks === 1 && after.body.lastTickOk === true && after.body.failedTicks === 0 && after.body.overdueNotices === 0 && after.body.healthy === true
      && after.body.minutesSinceLastTick === 0 && after.body.intervalMinutes === 5, after.body);

  // Un borrador ficticio y un aviso diferido cuya ventana pasó hace 20 minutos (como si la tarea hubiera estado parada).
  const offer = (await q<{ id: string }>(`INSERT INTO network_offers (organization_id, created_by_user_id, title, role, care_setting, municipality, starts_at, ends_at,
      pay_type, pay_amount_cents, estimated_total_cents) VALUES ($1,$2,'Borrador ficticio','Cuidador/a','DOMICILIO','Ponce', now() + interval '3 days',
      now() + interval '3 days 8 hours','HOURLY',1500,12000) RETURNING id`, [org, adminId])).rows[0].id;
  const ins = await q<{ id: string }>(`INSERT INTO network_deferred_org_notices (organization_id, offer_id, deliver_at, created_at, notice_type, entity_type)
    VALUES ($1, $2, now() - interval '20 minutes', now() - interval '3 hours', 'NETWORK_OFFERS_PAUSED', 'network_offer') RETURNING id`, [org, offer]);
  const late = await call(P, tC);
  // Durante los 10 minutos siguientes a las 07:00 o 17:00 de Puerto Rico hay margen (la próxima ejecución los entrega).
  const pr = new Date(Date.now() - 4 * 3_600_000); const mod = pr.getUTCHours() * 60 + pr.getUTCMinutes();
  const inGrace = [420, 1020].some((w) => mod >= w && mod < w + 10);
  check("J4a. Un aviso diferido cuya ventana pasó hace 20 minutos: overdueNotices 1 y no saludable (salvo en el margen tras una ventana)",
    ins.rows.length === 1 && late.body.overdueNotices === 1 && late.body.healthy === inGrace, { inserted: ins.rows.length, inGrace, body: late.body });
  await q(`UPDATE network_deferred_org_notices SET delivered_at = now(), delivered_count = 1 WHERE id = $1`, [ins.rows[0].id]);
  const fixed = await call(P, tC);
  check("J4b. Entregado el aviso, overdueNotices vuelve a 0 y saludable", fixed.body.overdueNotices === 0 && fixed.body.healthy === true, fixed.body);

  // J6: una entrega de avisos que falla (sin permiso para la función de la 216) cuenta como ejecución fallida.
  await q(`REVOKE EXECUTE ON FUNCTION public.app_network_deferred_notices_tick() FROM app_runtime`);
  await networkTrackedTick();
  const failedTick = await call(P, tC);
  await q(`GRANT EXECUTE ON FUNCTION public.app_network_deferred_notices_tick() TO app_runtime`);
  await networkTrackedTick();
  const recovered = await call(P, tC);
  check("J6. Una entrega de avisos fallida marca la ejecución como fallida (lastTickOk false, failedTicks +1, no saludable); la siguiente correcta lo restablece",
    failedTick.body.lastTickOk === false && failedTick.body.failedTicks === 1 && failedTick.body.healthy === false
      && recovered.body.lastTickOk === true && recovered.body.failedTicks === 1 && recovered.body.healthy === true, { failedTick: failedTick.body, recovered: recovered.body });
  const keys = Object.keys(fixed.body).sort();
  const text = JSON.stringify(fixed.body);
  check("J5. Solo las claves previstas; nada de variables, secretos, direcciones de base de datos ni correos; Cache-Control no-store",
    JSON.stringify(keys) === JSON.stringify(ALLOWED_KEYS) && !/postgres|password|secret|token|@|DATABASE|RESEND/i.test(text) && fixed.cache === "no-store", { keys, cache: fixed.cache });
  check("Z1. Ningún 500", errors500.length === 0, errors500);

  stop(); server.close(); await pool.end(); await db.end(); await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`${results.length - failed}/${results.length} PASS`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
