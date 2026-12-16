/**
 * N5E · L4 — Simulacros de la integración EN BLOQUE de Network (198, 212–216) sobre una base equivalente a producción.
 *
 * Base P0 = todas las migraciones de esta rama SIN las de Network (lo que hoy tiene main) + seedDemo (datos ficticios de
 * Care). Cada simulacro trabaja sobre un clon de P0 (CREATE DATABASE … TEMPLATE) con el runner real del preDeploy.
 *
 *   S1  Bloque normal: las 6 se aplican en un despliegue; duración; datos de Care intactos; idempotente.
 *   S2  Fallo inyectado al final de CADA migración de Network: esa se revierte entera, las anteriores quedan (cada archivo
 *       va en su transacción), el esquema es exactamente el del paso anterior, los datos de Care intactos; al reintentar
 *       con los archivos buenos se completa y queda idéntico a S1.
 *   S3  Proceso muerto (kill -9) a mitad de la 214: nada a medias, el candado de migraciones se libera, reintento completo.
 *   S4  Dos despliegues a la vez: el candado los ordena; cada archivo una vez; resultado idéntico a S1.
 *   S5  Código anterior (main, worktree en N5E_MAIN_WORKTREE) sirviendo con las 6 ya aplicadas (la ventana del preDeploy) y
 *       con un despliegue parcial (tras un fallo en la 214): inicia sesión, /me, avisos; una notificación de Care no se difiere.
 *   S6  Reversión con datos de Network (N5E_DATOS: plantilla con el escenario de L3): evidencia exportada antes (CSV con
 *       sha256, permisos 600); reversión ordinaria 216 → 212 (conserva la evidencia); la 198 con confirmación no puede
 *       borrar Network mientras exista esa evidencia y se deshace entera; datos de Care idénticos; código de main funciona.
 *   S7  Passkeys (217, rama 3B-P, fijada): se aplica sobre Network; sin dependencias de objetos; la 218 sigue en vigor tanto
 *       si la 217 va después como antes; con la 217 aplicada la reversión del esquema de Network se niega y la recuperación
 *       es la del código (humo de main). Nunca se revierte la 217 (decisión de Rafa, 16-dic 19:23).
 *
 *   SIM_SERVER_URL=postgres://postgres@localhost:5434/postgres ETNARA_DISPOSABLE_DB=true \
 *   N5E_MAIN_WORKTREE=/tmp/wt-main N5E_DATOS=etnara_n5e_datos npx tsx scripts/n5e/simulacrosMigracion.ts
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "../lib/runMigrations.js";

const SERVER = process.env.SIM_SERVER_URL;
if (!SERVER || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires SIM_SERVER_URL and ETNARA_DISPOSABLE_DB=true");
if (!/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)(:\d+)?\//.test(SERVER)) throw new Error("Only a local database is allowed");
const ROOT = join(import.meta.dirname, "..", "..");
const MIG = join(ROOT, "migrations");
const NETWORK = ["198_network_job_offers.sql", "212_network_admin_audit.sql", "213_network_admin_audit_required.sql", "214_network_avisos_paginacion.sql",
  "215_network_liberacion_pausa.sql", "216_network_privacidad_horas.sql", "218_network_disparador_auditoria_pg16.sql"];
const ROLLBACKS = ["218_network_disparador_auditoria_pg16", "216_network_privacidad_horas", "215_network_liberacion_pausa", "214_network_avisos_paginacion", "213_network_admin_audit_required",
  "212_network_admin_audit", "198_network_job_offers"].map((f) => join(ROOT, "ops", `${f}.rollback.sql`));
const WORK = "/tmp/n5e-simulacros";
const PASSKEYS_SHA = process.env.N5E_PASSKEYS_SHA ?? "d02ce85"; // cabeza revisada de #357 (3B-P), fijada para que el simulacro sea reproducible
const DEMO_PASSWORD = "Ficticia-N5E-2026!";
rmSync(WORK, { recursive: true, force: true }); mkdirSync(WORK, { recursive: true });

const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => { results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail) }); console.log(`${pass ? "PASS" : "FAIL"} ${name}${pass ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`.slice(0, 600)}`); };
const urlOf = (db: string) => { const u = new URL(SERVER); u.pathname = `/${db}`; return u.toString(); };
const srv = new pg.Client({ connectionString: SERVER }); await srv.connect();
const created: string[] = [];
const createDb = async (name: string, template?: string) => { await srv.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await srv.query(`CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ""}`); created.push(name); };
const connect = async (db: string) => { const c = new pg.Client({ connectionString: urlOf(db) }); await c.connect(); return c; };
const quiet = async <T>(fn: () => Promise<T>) => { const l = console.log; console.log = () => undefined; try { return await fn(); } finally { console.log = l; } };
const migrateDir = (name: string, files: string[], edit?: (file: string, sql: string) => string) => {
  const d = join(WORK, name); mkdirSync(d, { recursive: true });
  for (const f of files) writeFileSync(join(d, f), edit ? edit(f, readFileSync(join(MIG, f), "utf8")) : readFileSync(join(MIG, f), "utf8"));
  return d;
};
const ALL = readdirSync(MIG).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
// La 217 (Passkeys) no está en esta rama; los casos con ella aplicada (antes o después de Network) están en S7.
const BASE = ALL.filter((f) => !NETWORK.includes(f));
const dirBase = migrateDir("base", BASE), dirFull = migrateDir("completa", ALL);
const upTo = (k: number) => migrateDir(`hasta_${NETWORK[k].slice(0, 3)}`, [...BASE, ...NETWORK.slice(0, k + 1)]);

const SNAP = `
  SELECT 'table:'||c.relname||':rls='||c.relrowsecurity AS k FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'
  UNION ALL SELECT 'col:'||table_name||':'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') FROM information_schema.columns WHERE table_schema='public'
  UNION ALL SELECT 'con:'||conrelid::regclass||':'||conname||':'||pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace
  UNION ALL SELECT 'idx:'||indexname||':'||indexdef FROM pg_indexes WHERE schemaname='public'
  UNION ALL SELECT 'fn:'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):definer='||p.prosecdef||':'||md5(pg_get_functiondef(p.oid)) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f'
  UNION ALL SELECT 'fngrant:'||routine_name||':'||grantee FROM information_schema.routine_privileges WHERE routine_schema='public' AND grantee IN ('app_runtime','PUBLIC')
  UNION ALL SELECT 'trigger:'||c.relname||':'||t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
  UNION ALL SELECT 'policy:'||tablename||':'||policyname||':'||cmd||':'||permissive||':'||coalesce(qual,'')||':'||coalesce(with_check,'') FROM pg_policies WHERE schemaname='public'
  UNION ALL SELECT 'grant:'||table_name||':'||grantee||':'||privilege_type FROM information_schema.role_table_grants WHERE table_schema='public' AND grantee IN ('app_runtime','PUBLIC')
  ORDER BY 1`;
const snapshot = async (c: pg.Client) => (await c.query<{ k: string }>(SNAP)).rows.map((r) => r.k);
const diff = (a: string[], b: string[]) => { const A = new Set(a), B = new Set(b); return { onlyBefore: a.filter((x) => !B.has(x)).slice(0, 8), onlyAfter: b.filter((x) => !A.has(x)).slice(0, 8) }; };
const columnsOf = async (c: pg.Client) => { const m = new Map<string, string[]>(); for (const r of (await c.query<{ t: string; col: string }>(`SELECT table_name t, column_name col FROM information_schema.columns
  WHERE table_schema='public' AND table_name<>'schema_migrations' AND table_name IN (SELECT relname FROM pg_class WHERE relkind='r') ORDER BY table_name, ordinal_position`)).rows) m.set(r.t, [...(m.get(r.t) ?? []), r.col]); return m; };
const fingerprint = async (c: pg.Client, cols: Map<string, string[]>) => {
  const out = new Map<string, string>();
  for (const [t, cs] of cols) {
    const exists = (await c.query(`SELECT to_regclass($1) IS NOT NULL AS e`, [`public.${t}`])).rows[0].e;
    if (!exists) { out.set(t, "AUSENTE"); continue; }
    const list = cs.map((x) => `x."${x}"`).join(",");
    const r = (await c.query<{ h: string | null; n: number }>(`SELECT md5(string_agg(md5(row(${list})::text), '' ORDER BY md5(row(${list})::text))) h, count(*)::int n FROM "${t}" x`)).rows[0];
    out.set(t, `${r.n}:${r.h ?? "-"}`);
  }
  return out;
};
const changed = (a: Map<string, string>, b: Map<string, string>) => [...a.keys()].filter((t) => a.get(t) !== b.get(t));
// Un objeto «de Network» por su NOMBRE (no por su definición): la tabla/índice network_* al que pertenece, o la función
// app_network_* / app_platform_network_* (revisión N5E, N4).
const isNet = (k: string) => { const [kind, name] = k.split(":");
  return kind === "fn" || kind === "fngrant" ? /^app_(platform_)?network_/.test(name.split("(")[0]) : /^network_/.test(name); };
const applied = async (c: pg.Client) => (await c.query<{ filename: string }>(`SELECT filename FROM schema_migrations WHERE filename = ANY($1) ORDER BY 1`, [NETWORK])).rows.map((r) => r.filename);
// Proceso propio (grupo aparte) para poder matarlo de verdad: matar solo «npx» dejaba vivo al hijo que migraba.
const runChild = (db: string, dir: string) => spawn(process.execPath, ["--import", "tsx", join(ROOT, "scripts/n5e/aplicarMigraciones.ts"), urlOf(db), dir],
  { cwd: ROOT, env: { ...process.env, ETNARA_DISPOSABLE_DB: "true" }, detached: true });
const advisoryLocks = async () => Number((await srv.query(`SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND objid = 1847201038`)).rows[0].n);

// ---- P0: equivalente a producción (main) con datos ficticios de Care --------------------------------------------
const P0 = "n5e_sim_p0";
await createDb(P0);
{ const c = await connect(P0); await quiet(() => applyPendingMigrations(c, dirBase)); await c.end(); }
execFileSync("npx", ["tsx", "scripts/seedDemo.ts"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: urlOf(P0), DEMO_PASSWORD }, stdio: ["ignore", "ignore", "inherit"] });
const c0 = await connect(P0); const S0 = await snapshot(c0); const COLS = await columnsOf(c0); const F0 = await fingerprint(c0, COLS);
const nRows = [...F0.values()].reduce((s, v) => s + Number(v.split(":")[0]), 0); await c0.end();
check("P0. Base equivalente a producción: migraciones de main + datos ficticios de Care, sin Network", (await (async () => { const c = await connect(P0); const n = (await applied(c)).length; await c.end(); return n; })()) === 0 && nRows > 0, { tablas: COLS.size, filas: nRows });

// Esquemas de referencia tras cada paso
const REF: string[][] = [];
{ await createDb("n5e_sim_ref", P0); const c = await connect("n5e_sim_ref");
  for (let k = 0; k < NETWORK.length; k++) { await quiet(() => applyPendingMigrations(c, upTo(k))); REF.push(await snapshot(c)); }
  await c.end(); }
const SFULL = REF[NETWORK.length - 1];

// ---- S1 ----------------------------------------------------------------------------------------------------------
{ await createDb("n5e_sim_s1", P0); const c = await connect("n5e_sim_s1");
  const t0 = Date.now(); await quiet(() => applyPendingMigrations(c, dirFull)); const ms = Date.now() - t0;
  const a = await applied(c); const s = await snapshot(c); const f = await fingerprint(c, COLS);
  await quiet(() => applyPendingMigrations(c, dirFull)); const s2 = await snapshot(c);
  check("S1. Bloque: las 7 migraciones de Network (198, 212–216, 218) en un solo despliegue, esquema esperado, idempotente", a.length === NETWORK.length && JSON.stringify(s) === JSON.stringify(SFULL) && JSON.stringify(s2) === JSON.stringify(s), { ms, aplicadas: a.length });
  check("S1b. Los datos de Care (todas las tablas y columnas previas) quedan idénticos", changed(F0, f).length === 0, changed(F0, f));
  writeFileSync(join(WORK, "s1_duracion_ms.txt"), String(ms));
  await c.end(); }

// ---- S2 ----------------------------------------------------------------------------------------------------------
for (let k = 0; k < NETWORK.length; k++) {
  const X = NETWORK[k]; const db = `n5e_sim_s2_${X.slice(0, 3)}`; await createDb(db, P0); const c = await connect(db);
  const bad = migrateDir(`fallo_${X.slice(0, 3)}`, ALL, (f, s) => f === X ? `${s}\nDO $$ BEGIN RAISE EXCEPTION 'N5E_FALLO_INYECTADO_${X.slice(0, 3)}'; END $$;\n` : s);
  let err = ""; try { await quiet(() => applyPendingMigrations(c, bad)); } catch (e) { err = (e as Error).message; }
  const a = await applied(c); const s = await snapshot(c); const f = await fingerprint(c, COLS);
  const expectedSnap = k === 0 ? S0 : REF[k - 1];
  check(`S2.${X.slice(0, 3)} Fallo inyectado en la ${X.slice(0, 3)}: el despliegue se detiene, esa migración no deja nada, las anteriores quedan aplicadas y el esquema es el del paso previo`,
    err.includes(`N5E_FALLO_INYECTADO_${X.slice(0, 3)}`) && JSON.stringify(a) === JSON.stringify(NETWORK.slice(0, k)) && JSON.stringify(s) === JSON.stringify(expectedSnap),
    { err: err.slice(0, 80), aplicadas: a, ...diff(expectedSnap, s) });
  check(`S2.${X.slice(0, 3)}b Datos de Care intactos tras el fallo`, changed(F0, f).length === 0, changed(F0, f));
  await quiet(() => applyPendingMigrations(c, dirFull));
  check(`S2.${X.slice(0, 3)}c Reintento con los archivos correctos: completo e idéntico a S1`, JSON.stringify(await snapshot(c)) === JSON.stringify(SFULL) && (await applied(c)).length === NETWORK.length);
  await c.end();
}

// ---- S3 ----------------------------------------------------------------------------------------------------------
{ const db = "n5e_sim_s3"; await createDb(db, P0);
  const slow = migrateDir("lenta_214", ALL, (f, s) => f === "214_network_avisos_paginacion.sql" ? `SELECT pg_sleep(8);\n${s}` : s);
  const child = runChild(db, slow);
  let seen = false; for (let i = 0; i < 300 && !seen; i++) { await new Promise((r) => setTimeout(r, 200));
    seen = (await srv.query(`SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND query LIKE 'SELECT pg_sleep(8)%'`, [db])).rowCount! > 0; }
  process.kill(-child.pid!, "SIGKILL"); await new Promise((r) => child.once("exit", r));
  for (let i = 0; i < 50 && (await srv.query(`SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND query LIKE 'SELECT pg_sleep(8)%'`, [db])).rowCount; i++) await new Promise((r) => setTimeout(r, 300));
  const c = await connect(db); const a = await applied(c); const s = await snapshot(c); const locks = await advisoryLocks();
  check("S3. Proceso muerto a mitad de la 214: la 214 no deja nada, 198–213 quedan, el candado de migraciones se libera", seen && JSON.stringify(a) === JSON.stringify(NETWORK.slice(0, 3)) && JSON.stringify(s) === JSON.stringify(REF[2]) && locks === 0,
    { vista: seen, aplicadas: a, candados: locks });
  await quiet(() => applyPendingMigrations(c, dirFull));
  check("S3b. Reintento tras el reinicio: completo e idéntico a S1; datos de Care intactos", JSON.stringify(await snapshot(c)) === JSON.stringify(SFULL) && changed(F0, await fingerprint(c, COLS)).length === 0);
  await c.end(); }

// ---- S4 ----------------------------------------------------------------------------------------------------------
{ const db = "n5e_sim_s4"; await createDb(db, P0);
  const out: string[] = []; const codes = await Promise.all([0, 1].map(() => new Promise<number>((res) => { const ch = runChild(db, dirFull); let o = "";
    ch.stdout.on("data", (d) => { o += d; }); ch.stderr.on("data", (d) => { o += d; }); ch.once("exit", (code) => { out.push(o); res(code ?? -1); }); })));
  const c = await connect(db); const s = await snapshot(c);
  const skips = out.map((o) => (o.match(/SKIP \(ya registrada\): (198|21[2-6]|218)_/g) ?? []).length);
  check("S4. Dos despliegues a la vez: ambos terminan bien, el candado los ordena (uno aplica, el otro omite las 7) y el resultado es idéntico a S1",
    codes.every((x) => x === 0) && JSON.stringify(s) === JSON.stringify(SFULL) && (await applied(c)).length === NETWORK.length && skips.includes(NETWORK.length) && skips.includes(0), { codes, skips });
  await c.end(); }

// ---- S5 ----------------------------------------------------------------------------------------------------------
const WT = process.env.N5E_MAIN_WORKTREE;
let humoRunRef: ((db: string) => Record<string, unknown>) | null = null;
if (WT && existsSync(join(WT, "src/app.ts"))) {
  const humo = join(WT, "scripts", "_n5e_humo_codigo_anterior.ts");
  writeFileSync(humo, `import { randomBytes } from "node:crypto";
import pg from "pg";
const admin = process.argv[2];
const a = new pg.Client({ connectionString: admin }); await a.connect();
const pw = randomBytes(18).toString("hex"); await a.query(\`ALTER ROLE app_runtime WITH LOGIN PASSWORD '\${pw}'\`);
const u = new URL(admin); u.username = "app_runtime"; u.password = pw; process.env.DATABASE_URL = u.toString();
const { createApp } = await import("../src/app.js"); const { pool } = await import("../src/config/db.js");
const srv = createApp().listen(0); await new Promise((r) => srv.once("listening", r)); const base = "http://127.0.0.1:" + (srv.address() as { port: number }).port;
const j = async (p: string, t = "", m = "GET", b?: unknown) => { const r = await fetch(base + p, { method: m, headers: { ...(t ? { Authorization: "Bearer " + t } : {}), ...(b ? { "Content-Type": "application/json" } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) as Record<string, unknown> }; };
const login = await j("/auth/login", "", "POST", { email: "admin@demo.etnara.care", password: ${JSON.stringify(DEMO_PASSWORD)} });
const t = String(login.b.token ?? "");
const me = await j("/me", t); const notes = await j("/me/notifications", t);
const org = (await a.query("SELECT organization_id FROM organization_memberships m JOIN users x ON x.id=m.user_id WHERE x.email='admin@demo.etnara.care' LIMIT 1")).rows[0].organization_id;
const uid = (await a.query("SELECT id FROM users WHERE email='admin@demo.etnara.care'")).rows[0].id;
const rt = new pg.Client({ connectionString: u.toString() }); await rt.connect();
let insert = "OK"; try { await rt.query("BEGIN"); await rt.query("SELECT set_config('app.current_user_id',$1,true), set_config('app.current_org_id',$2,true)", [uid, org]);
  await rt.query("INSERT INTO notifications (organization_id,user_id,notification_type,related_entity_type,related_entity_id,status,channel) VALUES ($1,$2,'INCIDENT_CREATED','incident',gen_random_uuid(),'pending','in_app')", [org, uid]); await rt.query("COMMIT"); }
  catch (e) { await rt.query("ROLLBACK"); insert = (e as Error).message; }
const deferred = (await a.query("SELECT to_regclass('public.network_deferred_org_notices') IS NOT NULL AS e")).rows[0].e ? Number((await a.query("SELECT count(*)::int n FROM network_deferred_org_notices")).rows[0].n) : 0;
console.log("HUMO " + JSON.stringify({ login: login.s, me: me.s, avisos: notes.s, insercion: insert, diferidos: deferred }));
await rt.end(); srv.close(); await pool.end(); await a.end(); process.exit(0);
`);
  const humoRun = (db: string) => { try { const o = execFileSync("npx", ["tsx", humo, urlOf(db)], { cwd: WT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(o.split("\n").find((l) => l.startsWith("HUMO "))!.slice(5)); } catch (e) { return { error: String((e as { stderr?: string }).stderr ?? e).slice(-300) }; } };
  humoRunRef = humoRun;
  const full = humoRun("n5e_sim_s1");
  check("S5. Código de main con las 7 migraciones ya aplicadas (ventana del preDeploy): inicia sesión, /me y avisos 200; una notificación de Care se guarda y no se difiere",
    full.login === 200 && full.me === 200 && full.avisos === 200 && full.insercion === "OK" && full.diferidos === 0, full);
  // Estado real tras un preDeploy que falla en la 214: 198, 212 y 213 aplicadas (cada archivo en su transacción), el resto no.
  await createDb("n5e_sim_s5_parcial", P0);
  { const c = await connect("n5e_sim_s5_parcial"); await quiet(() => applyPendingMigrations(c, upTo(2))); const a = await applied(c); await c.end();
    if (a.length !== 3) throw new Error(`S5b: estado parcial inesperado ${a}`); }
  const partial = humoRun("n5e_sim_s5_parcial");
  { const rbp = (f: string) => { try { execFileSync("psql", [urlOf("n5e_sim_s5_parcial"), "-v", "ON_ERROR_STOP=1", "-q", "-f", f], { stdio: ["ignore", "pipe", "pipe"] }); return "OK"; }
      catch (e) { return String((e as { stderr?: Buffer }).stderr ?? "").split("\n").find((l) => l.includes("ERROR")) ?? "error"; } };
    const r = [rbp(ROLLBACKS[4]), rbp(ROLLBACKS[5])];
    const c5 = await connect("n5e_sim_s5_parcial"); const sp = await snapshot(c5); const ap = await applied(c5); await c5.end();
    const dp = [...REF[0].filter((k) => !sp.includes(k)), ...sp.filter((k) => !REF[0].includes(k))];
    check("S5c. Desde el estado parcial (198–213, sin datos) la reversión 213 → 212 funciona: queda la 198 y, de más, solo objetos de Network (la evidencia que la 212 conserva)",
      r.every((x) => x === "OK") && dp.every(isNet) && JSON.stringify(ap) === JSON.stringify([NETWORK[0]]), { r, aplicadas: ap, noNetwork: dp.filter((k) => !isNet(k)).slice(0, 6) }); }
  check("S5b. Código de main tras un despliegue parcial (falló la 214; 198–213 aplicadas): sigue funcionando", partial.login === 200 && partial.me === 200 && partial.avisos === 200 && partial.insercion === "OK", partial);
} else check("S5. Código de main (N5E_MAIN_WORKTREE no indicado)", false);

// ---- S6 ----------------------------------------------------------------------------------------------------------
const DATOS = process.env.N5E_DATOS;
if (DATOS) {
  const db = "n5e_sim_s6"; await createDb(db, DATOS); const c = await connect(db);
  await quiet(() => applyPendingMigrations(c, dirFull)); // la plantilla de L3 puede no tener aún la 218: se aplica como en un despliegue
  const cols = await columnsOf(c);
  const netTables = (await c.query<{ t: string }>(`SELECT tablename t FROM pg_tables WHERE schemaname='public' AND (tablename LIKE 'network\\_%' OR tablename = 'organization_identity_verifications') ORDER BY 1`)).rows.map((r) => r.t);
  const careCols = new Map([...cols].filter(([t]) => COLS.has(t)));
  const before = await fingerprint(c, careCols);
  // Evidencia: cada tabla de Network + avisos de Network + versiones legales de Network, a CSV con sha256, solo lectura del dueño.
  const EV = join(WORK, "evidencia"); mkdirSync(EV, { recursive: true });
  const manifest: Record<string, { filas: number; sha256: string }> = {};
  const exportQ = [...netTables.map((t) => [t, `SELECT * FROM public.${t} ORDER BY 1`]), ["notifications_network", "SELECT * FROM public.notifications WHERE notification_type LIKE 'NETWORK%' ORDER BY id"],
    ["legal_network", "SELECT * FROM public.caregiver_legal_document_versions WHERE document_kind='NETWORK_APPLICATIONS' ORDER BY 1"]];
  for (const [name, q] of exportQ) {
    const file = join(EV, `${name}.csv`);
    execFileSync("psql", [urlOf(db), "-At", "-c", `\\copy (${q}) TO '${file}' WITH CSV HEADER`]);
    chmodSync(file, 0o600);
    const buf = readFileSync(file); manifest[name] = { filas: Math.max(0, buf.toString().split("\n").filter(Boolean).length - 1), sha256: createHash("sha256").update(buf).digest("hex") };
  }
  writeFileSync(join(EV, "MANIFIESTO.json"), JSON.stringify(manifest, null, 1)); chmodSync(join(EV, "MANIFIESTO.json"), 0o600);
  const counts = Object.fromEntries(await Promise.all(netTables.map(async (t) => [t, Number((await c.query(`SELECT count(*)::int n FROM public.${t}`)).rows[0].n)])));
  check("S6a. Evidencia exportada antes de revertir: cada tabla de Network, sus avisos y su documento legal, con sha256 y permisos 600",
    netTables.every((t) => manifest[t]?.filas === counts[t]) && (manifest.network_offer_reports?.filas ?? 0) > 0, { tablas: netTables.length, reportes: manifest.network_offer_reports?.filas });
  // Reversión ORDINARIA: 216 → 212. Cada guion conserva la evidencia y su protección (ver cabecera de ops/212…).
  const runRb = (f: string, prefix = "") => { const tmp = join(WORK, "rb.sql"); writeFileSync(tmp, prefix + readFileSync(f, "utf8"));
    try { execFileSync("psql", [urlOf(db), "-v", "ON_ERROR_STOP=1", "-q", "-f", tmp], { stdio: ["ignore", "pipe", "pipe"] }); return "OK"; }
    catch (e) { const t = String((e as { stderr?: Buffer }).stderr ?? ""); return (t.split("\n").find((l) => l.includes("ERROR")) ?? "error") + " | " + (t.split("\n").find((l) => l.startsWith("DETAIL")) ?? ""); } };
  // Un aviso diferido PENDIENTE (ventana futura) antes de revertir: la reversión de la 216 debe entregarlo una vez.
  const pend = (await c.query<{ id: string; org: string }>(`INSERT INTO network_deferred_org_notices (organization_id, offer_id, deliver_at, created_at, notice_type, entity_type)
      SELECT o.organization_id, o.id, now() + interval '6 hours', now(), 'NETWORK_OFFERS_PAUSED', 'network_offer' FROM network_offers o ORDER BY o.created_at LIMIT 1
      RETURNING id, organization_id AS org`)).rows[0];
  const notesBefore = Number((await c.query(`SELECT count(*)::int n FROM notifications WHERE organization_id = $1 AND notification_type = 'NETWORK_OFFERS_PAUSED'`, [pend.org])).rows[0].n);
  const careBefore = await fingerprint(c, careCols);
  const steps = ROLLBACKS.slice(0, 6).map((f) => `${f.split("/").pop()!.slice(0, 3)}:${runRb(f)}`);
  check("S6b. Reversión ordinaria con datos, en orden 218 → 216 → 215 → 214 → 213 → 212: cada guion termina", steps.every((x) => x.endsWith(":OK")), steps);
  const notesAfter = Number((await c.query(`SELECT count(*)::int n FROM notifications WHERE organization_id = $1 AND notification_type = 'NETWORK_OFFERS_PAUSED'`, [pend.org])).rows[0].n);
  const pendRow = (await c.query(`SELECT delivered_count FROM network_deferred_org_notices WHERE id = $1`, [pend.id])).rows[0];
  check("S6b2. La reversión de la 216 entrega el aviso pendiente una sola vez (y conserva la fila como evidencia)", notesAfter === notesBefore + 1 && pendRow?.delivered_count === 1, { notesBefore, notesAfter, pendRow });
  const mid = await snapshot(c);
  const rb198 = runRb(ROLLBACKS[6], "SET etnara.rollback_198_confirm = 'BORRAR_NETWORK_198';\n");
  const after = await snapshot(c);
  check("S6c. La 198 con confirmación NO puede borrar Network mientras exista la evidencia conservada (FK de la cola de avisos de la 216) y se deshace entera: el esquema no cambia",
    rb198.includes("cannot drop table network_offers") && JSON.stringify(after) === JSON.stringify(mid), rb198);
  // Delta esperado EXPLÍCITO (revisión N5E, N4): frente al esquema tras la 198 (REF[0]), solo pueden diferir objetos cuyo
  // NOMBRE (no su definición) es de Network: tablas, columnas, restricciones, índices, disparadores, políticas y permisos de
  // tablas network_*, y funciones app_network_* / app_platform_network_*. Y frente a P0, el delta es exactamente el de la 198.
  const d = diff(REF[0], after);
  const delta = [...REF[0].filter((k) => !after.includes(k)), ...after.filter((k) => !REF[0].includes(k))];
  const s198 = [...S0.filter((k) => !REF[0].includes(k)), ...REF[0].filter((k) => !S0.includes(k))].sort();
  const now198 = [...S0.filter((k) => !after.includes(k)), ...after.filter((k) => !S0.includes(k))].filter((k) => !delta.includes(k)).sort();
  check("S6d. Frente al esquema tras la 198 solo difieren objetos con nombre de Network (la evidencia conservada); el resto del delta frente a P0 es exactamente el de la 198",
    delta.every(isNet) && JSON.stringify(now198) === JSON.stringify(s198.filter((k) => !delta.includes(k))), { noNetwork: delta.filter((k) => !isNet(k)).slice(0, 6), ...d });
  const afterF = await fingerprint(c, careCols);
  const ch = changed(careBefore, afterF);
  check("S6e. Datos de Care idénticos antes y después de la reversión, salvo el aviso entregado por la 216 (una fila más en notifications)",
    ch.length === 0 || (ch.length === 1 && ch[0] === "notifications" && Number(afterF.get("notifications")!.split(":")[0]) === Number(careBefore.get("notifications")!.split(":")[0]) + 1), ch);
  void before;
  const ev = (await c.query<{ n: number }>(`SELECT (SELECT count(*) FROM network_offer_reports) + (SELECT count(*) FROM network_admin_decisions) + (SELECT count(*) FROM network_events)::int AS n`)).rows[0].n;
  check("S6f. La evidencia sigue en la base, protegida (reportes, decisiones y eventos)", Number(ev) > 0 && Number(ev) === (counts.network_offer_reports ?? 0) + (counts.network_admin_decisions ?? 0) + (counts.network_events ?? 0), { filas: ev });
  const ok = Object.entries(manifest).every(([n, m]) => createHash("sha256").update(readFileSync(join(EV, `${n}.csv`))).digest("hex") === m.sha256);
  check("S6g. La evidencia exportada sigue íntegra después de revertir (sha256 sin cambios)", ok);
  await c.end();
  if (humoRunRef) { const h = humoRunRef(db);
    check("S6h. Código de main tras la reversión ordinaria (esquema de la 198 + evidencia): inicia sesión, /me y avisos 200; una notificación de Care se guarda",
      h.login === 200 && h.me === 200 && h.avisos === 200 && h.insercion === "OK", h); }
} else check("S6. Reversión con datos (N5E_DATOS no indicado)", false);

// ---- S7 ----------------------------------------------------------------------------------------------------------
{ const db = "n5e_sim_s7"; await createDb(db, "n5e_sim_s1"); const c = await connect(db);
  const show = (ref: string, path: string) => execFileSync("git", ["show", `${ref}:${path}`], { cwd: ROOT, encoding: "utf8" });
  const d217 = join(WORK, "con_217"); cpSync(dirFull, d217, { recursive: true });
  let m217 = ""; let r217 = ""; void r217;
  try { writeFileSync(join(d217, "217_mfa_passkeys.sql"), show(PASSKEYS_SHA, "migrations/217_mfa_passkeys.sql")); r217 = show(PASSKEYS_SHA, "ops/217_mfa_passkeys.rollback.sql"); }
  catch (e) { m217 = String(e).slice(0, 200); }
  let applyErr = ""; if (!m217) { try { await quiet(() => applyPendingMigrations(c, d217)); } catch (e) { applyErr = (e as Error).message; } }
  check("S7a. Passkeys (217, rama 3B-P) se aplica sin errores encima de Network", !m217 && !applyErr, m217 || applyErr);
  const deps = (await c.query<{ n: number }>(`
    SELECT count(*)::int n FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace
     WHERE s.nspname='public' AND p.prokind='f' AND (p.proname LIKE '%webauthn%' OR p.proname LIKE '%passkey%' OR p.proname LIKE 'app_mfa%') AND pg_get_functiondef(p.oid) ~* '(network_|organization_identity_verifications)'`)).rows[0].n;
  check("S7b. Ningún objeto de Passkeys depende de objetos de Network (la única relación es la guarda por número de la reversión de la 216)", deps === 0, { funcionesQueMencionanNetwork: deps });
  const tryRb = (file: string, text: string) => { const tmp = join(WORK, file); writeFileSync(tmp, text);
    try { execFileSync("psql", [urlOf(db), "-v", "ON_ERROR_STOP=1", "-q", "-f", tmp], { stdio: ["ignore", "pipe", "pipe"] }); return "OK"; }
    catch (e) { return String((e as { stderr?: Buffer }).stderr ?? "").split("\n").find((l) => l.includes("ERROR")) ?? "error"; } };
  const defOf = async (cc: pg.Client) => (await cc.query<{ d: boolean }>(`SELECT prosecdef d FROM pg_proc WHERE oid = 'public.app_network_decision_audit_required()'::regprocedure`)).rows[0]?.d;
  check("S7c. Network primero y Passkeys después (la 217 se aplica tras la 218): la 218 sigue en vigor (SECURITY DEFINER)", await defOf(c) === true);
  const rb216 = tryRb("rb216a.sql", readFileSync(ROLLBACKS[1], "utf8"));
  check("S7d. Con la 217 aplicada, la reversión del esquema de Network se niega (guarda por número): la recuperación es la del código", rb216.includes("revert later migrations first"), rb216);
  if (humoRunRef) { const h = humoRunRef(db);
    check("S7e. Código de main sobre Network + 218 + Passkeys 217: inicia sesión, /me y avisos 200; una notificación de Care se guarda (reversión del código sin tocar Passkeys)",
      h.login === 200 && h.me === 200 && h.avisos === 200 && h.insercion === "OK", h); }
  // Passkeys primero: P0 + 217, y después el bloque de Network con la 218.
  const db2 = "n5e_sim_s7b"; await createDb(db2, P0); const c2 = await connect(db2);
  const onlyPk = migrateDir("solo_217", [...BASE]); writeFileSync(join(onlyPk, "217_mfa_passkeys.sql"), show(PASSKEYS_SHA, "migrations/217_mfa_passkeys.sql"));
  let e1 = "", e2 = ""; try { await quiet(() => applyPendingMigrations(c2, onlyPk)); } catch (e) { e1 = (e as Error).message; }
  try { await quiet(() => applyPendingMigrations(c2, d217)); } catch (e) { e2 = (e as Error).message; }
  const a2 = await applied(c2);
  check("S7f. Passkeys primero y Network después (la 218 se aplica con la 217 ya aplicada): sin errores, las 7 de Network aplicadas y la 218 en vigor",
    !e1 && !e2 && a2.length === NETWORK.length && await defOf(c2) === true, { e1: e1.slice(0, 120), e2: e2.slice(0, 120), aplicadas: a2.length });
  await c2.end();
  await c.end(); }

if (WT) rmSync(join(WT, "scripts", "_n5e_humo_codigo_anterior.ts"), { force: true });
for (const d of created) await srv.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`).catch(() => undefined);
await srv.end();
const failed = results.filter((r) => !r.pass).length;
writeFileSync(join(WORK, "resultados.json"), JSON.stringify(results, null, 1));
console.log(`${results.length - failed}/${results.length} PASS — detalle en ${WORK}/resultados.json`);
process.exit(failed ? 1 : 0);
