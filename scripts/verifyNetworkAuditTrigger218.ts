/**
 * 218 · ETNARA Network (N5E) — la comprobación de auditoría de la 213 funciona igual en PostgreSQL 16, 17 y 18, sin dar
 * privilegios nuevos y sin debilitar la regla «toda acción de Central tiene su decisión con motivo».
 *
 *   T1 Catálogo: SECURITY DEFINER, search_path fijo, propietario = propietario de network_events, sin EXECUTE para
 *      app_runtime ni PUBLIC, el disparador sigue siendo diferido.
 *   T2 No invocable: app_runtime no puede ejecutarla; ni el propietario puede llamarla fuera de un disparador.
 *   T3 Una acción auditada de Central (ajustes v3) confirmada como app_runtime: COMMIT correcto y una decisión con motivo.
 *   T4 La regla sigue viva: un evento de Central sin decisión se rechaza al confirmar con NETWORK_AUDIT_REQUIRED.
 *   T5 Sin escalamiento: app_runtime sigue sin SELECT/INSERT/UPDATE/DELETE sobre network_events y network_admin_decisions,
 *      y la RLS de ambas sigue forzada con su política para app_runtime.
 *   T6 Aislamiento: una organización (contexto de organización, no Central) no puede hacer la acción de Central.
 *   T7 Reversión (ops/218…rollback.sql) e idempotencia: vuelve a INVOKER; reaplicar la 218 deja el mismo estado.
 *
 *   MIGRATIONS_DATABASE_URL=postgres://postgres@localhost:5432/postgres ETNARA_DISPOSABLE_DB=true npx tsx scripts/verifyNetworkAuditTrigger218.ts
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");

const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
const FN = "public.app_network_decision_audit_required()";
const MIG = "218_network_disparador_auditoria_pg16.sql";

async function main() {
  const own = `etnara_n5e_218_${randomBytes(4).toString("hex")}`;
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect(); await srv.query(`CREATE DATABASE ${own}`);
  const u = new URL(serverUrl!); u.pathname = `/${own}`; const adminUrl = u.toString();
  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  { const l = console.log; console.log = () => undefined; try { await applyPendingMigrations(db, join(process.cwd(), "migrations")); } finally { console.log = l; } }
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const version = (await q<{ v: string }>(`SELECT current_setting('server_version') v`)).rows[0].v;
  const pw = randomBytes(18).toString("hex"); await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${pw}'`);
  const rtUrl = new URL(adminUrl); rtUrl.username = "app_runtime"; rtUrl.password = pw;
  const rt = new pg.Client({ connectionString: rtUrl.toString() }); await rt.connect();
  const err = async (c: pg.Client, sqls: string[], params: unknown[][] = []) => {
    try { for (let i = 0; i < sqls.length; i++) await c.query(sqls[i], params[i] ?? []); return "OK"; }
    catch (e) { await c.query("ROLLBACK").catch(() => undefined); return (e as Error).message; } };
  const catalog = async () => (await q<{ secdef: boolean; cfg: string[] | null; same_owner: boolean; rt_exec: boolean; pub_exec: boolean; deferred: boolean }>(`
    SELECT p.prosecdef secdef, p.proconfig cfg, p.proowner = (SELECT relowner FROM pg_class WHERE oid='public.network_events'::regclass) same_owner,
           has_function_privilege('app_runtime', $1, 'EXECUTE') rt_exec, has_function_privilege('public', $1, 'EXECUTE') pub_exec,
           (SELECT tgdeferrable AND tginitdeferred FROM pg_trigger WHERE tgname='network_events_decision_audit_required') deferred
      FROM pg_proc p WHERE p.oid = $1::regprocedure`, [FN])).rows[0];

  const c1 = await catalog();
  check(`T1. [PostgreSQL ${version}] SECURITY DEFINER, search_path fijo, mismo propietario que network_events, sin EXECUTE para app_runtime ni PUBLIC, disparador diferido`,
    c1.secdef && (c1.cfg ?? []).includes("search_path=pg_catalog, public") && c1.same_owner && !c1.rt_exec && !c1.pub_exec && c1.deferred, c1);

  const t2a = await err(rt, [`SELECT ${FN}`]);
  const t2b = await err(db, [`SELECT ${FN}`]);
  check("T2. No invocable: app_runtime sin permiso; ni el propietario puede llamarla fuera de un disparador", /permission denied/.test(t2a) && /trigger/i.test(t2b), { t2a, t2b });

  await q(`INSERT INTO users (email,password_hash,status) VALUES ('central.218@ficticio.invalid','x','active')`);
  await q(`INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email='central.218@ficticio.invalid'`);
  const uid = (await q<{ id: string }>(`SELECT id FROM users WHERE email='central.218@ficticio.invalid'`)).rows[0].id;
  const t = (await q<{ t: string }>(`SELECT updated_at::text t FROM network_settings`)).rows[0].t;
  const t3 = await err(rt, ["BEGIN", "SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','true',true)",
    "SELECT public.app_platform_network_set_settings_v3(41,20,3,'AJUSTE_OPERATIVO','Ajuste de prueba ficticio',$1::timestamptz)", "COMMIT"], [[], [uid], [t]]);
  const dec = Number((await q(`SELECT count(*)::int n FROM network_admin_decisions WHERE actor_user_id=$1 AND kind='SETTINGS_CHANGE' AND NOT reason_missing`, [uid])).rows[0].n);
  check("T3. Acción auditada de Central confirmada como app_runtime: COMMIT correcto y una decisión con motivo", t3 === "OK" && dec === 1, { t3, dec });

  const t4 = await err(db, ["BEGIN", `INSERT INTO network_events (event, actor_user_id, offer_id, occurred_at) VALUES ('SETTINGS_UPDATED', $1, NULL, now())`, "COMMIT"], [[], [uid]]);
  check("T4. Un evento de Central sin su decisión con motivo se rechaza al confirmar (NETWORK_AUDIT_REQUIRED)", /NETWORK_AUDIT_REQUIRED/.test(t4), t4);

  const priv = (await q<{ p: boolean; rls: boolean; pol: number }>(`SELECT
      has_table_privilege('app_runtime','public.network_events','SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('app_runtime','public.network_admin_decisions','SELECT,INSERT,UPDATE,DELETE') p,
      (SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class WHERE relname IN ('network_events','network_admin_decisions')) rls,
      (SELECT count(*)::int FROM pg_policies WHERE tablename IN ('network_events','network_admin_decisions') AND 'app_runtime' = ANY(roles)) pol`)).rows[0];
  const t5 = await err(rt, ["SELECT count(*) FROM network_events"]);
  check("T5. Sin escalamiento: app_runtime sin privilegios sobre las dos tablas (lectura directa denegada); RLS forzada con su política", !priv.p && priv.rls && priv.pol === 2 && /permission denied/.test(t5), { ...priv, t5 });

  const t6 = await err(rt, ["BEGIN", "SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','false',true)",
    "SELECT public.app_platform_network_set_settings_v3(42,20,3,'AJUSTE_OPERATIVO','Intento sin Central',$1::timestamptz)", "COMMIT"], [[], [uid], [t]]);
  check("T6. Sin contexto de Central (organización o cuidadora), la acción de Central se rechaza con PLATFORM_ADMIN_REQUIRED", /PLATFORM_ADMIN_REQUIRED/.test(t6), t6);

  const rb = join(process.cwd(), "ops", "218_network_disparador_auditoria_pg16.rollback.sql");
  execFileSync("psql", [adminUrl, "-v", "ON_ERROR_STOP=1", "-q", "-f", rb], { stdio: ["ignore", "ignore", "pipe"] });
  const c2 = await catalog();
  // Control negativo: sin la 218, en PostgreSQL 16 y 17 la misma acción auditada de Central falla al confirmar (el fallo que
  // corrige la 218); en 18 funciona. Así el verificador demuestra que detecta el problema.
  const major = Number(version.split(".")[0]);
  const t2 = (await q<{ t: string }>(`SELECT updated_at::text t FROM network_settings`)).rows[0].t;
  const neg = await err(rt, ["BEGIN", "SELECT set_config('app.current_user_id',$1,true), set_config('app.is_superadmin','true',true)",
    "SELECT public.app_platform_network_set_settings_v3(43,20,3,'AJUSTE_OPERATIVO','Ajuste de prueba ficticio',$1::timestamptz)", "COMMIT"], [[], [uid], [t2]]);
  check(`T7a. Control negativo sin la 218 (PostgreSQL ${major}): ${major <= 17 ? "la acción de Central falla con permission denied" : "funciona (comportamiento de 18)"}`,
    major <= 17 ? /permission denied for table network_events/.test(neg) : neg === "OK", neg);
  const sql218 = readFileSync(join(process.cwd(), "migrations", MIG), "utf8");
  await q(sql218); await q(sql218); await q(`INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING`, [MIG]);
  const c3 = await catalog();
  check("T7b. La reversión vuelve a INVOKER (sin tocar permisos); reaplicar dos veces la 218 deja el mismo estado que T1",
    !c2.secdef && !c2.rt_exec && !c2.pub_exec && JSON.stringify(c3) === JSON.stringify(c1), { reversion: c2, reaplicada: c3 });

  await rt.end(); await db.end(); await srv.query(`DROP DATABASE ${own} WITH (FORCE)`); await srv.end();
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.check}${r.pass ? "" : ` — ${r.detail}`}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`${results.length - failed}/${results.length} PASS`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
