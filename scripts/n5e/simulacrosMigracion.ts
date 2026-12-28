/**
 * N5E · L4 — Simulacros de la integración EN BLOQUE de Network (198, 212–216) sobre una base equivalente a producción.
 *
 * Base P0 = todas las migraciones de esta rama SIN las de Network, que deben ser EXACTAMENTE las de main (se comprueba
 * contra N5E_MAIN_WORKTREE: hoy incluyen la 217 Passkeys, la 220 RLS y la 228 demostración) + seedDemo (datos ficticios de
 * Care) + datos ficticios de Passkeys. Cada simulacro trabaja sobre un clon de P0 (CREATE DATABASE … TEMPLATE) con el
 * runner real del preDeploy.
 *
 * PRODUCCIÓN frente a LABORATORIO (revisión GPT, 24-dic): con la 217, la 220 y la 228 ya aplicadas en producción, la
 * reversión del esquema de Network se niega por la guarda de la 216 y la 217 NUNCA se revierte (decisión de Rafa, 16-dic
 * 19:23). En producción la única recuperación permitida es la del CÓDIGO (volver a la imagen de main con el esquema de
 * Network aplicado, S6-PROD y S7). La reversión ordinaria 218 → 212 solo se ejecuta en LABORATORIO (S6-LAB), sobre un clon
 * desechable en el que antes se revierten 228 → 220 → 217: prueba que los guiones de reversión siguen funcionando, pero NO
 * es un procedimiento de producción (revertir la 217 borra las llaves de acceso; revertir la 228, las solicitudes).
 *
 *   S1  Bloque normal: las 6 se aplican en un despliegue; duración; datos de Care intactos; idempotente.
 *   S2  Fallo inyectado al final de CADA migración de Network: esa se revierte entera, las anteriores quedan (cada archivo
 *       va en su transacción), el esquema es exactamente el del paso anterior, los datos de Care intactos; al reintentar
 *       con los archivos buenos se completa y queda idéntico a S1.
 *   S3  Proceso muerto (kill -9) a mitad de la 214: nada a medias, el candado de migraciones se libera, reintento completo.
 *   S4  Dos despliegues a la vez: el candado los ordena; cada archivo una vez; resultado idéntico a S1.
 *   S5  Código anterior (main, worktree en N5E_MAIN_WORKTREE) sirviendo con las 6 ya aplicadas (la ventana del preDeploy) y
 *       con un despliegue parcial (tras un fallo en la 214): inicia sesión, /me, avisos; una notificación de Care no se difiere.
 *   S6  Con datos de Network (N5E_DATOS: plantilla con el escenario de L3, scripts/n5e/servidorE2E.ts): evidencia exportada
 *       antes (CSV con sha256, permisos 600).
 *       S6-PROD (producción): la reversión de la 216 se niega sin cambiar nada (esquema y datos idénticos) y el código de
 *       main funciona sobre el esquema completo de Network: esa es la recuperación permitida.
 *       S6-LAB (laboratorio histórico, clon aparte): 228 → 220 → 217 revertidas solo ahí; reversión ordinaria 218 → 212
 *       (conserva la evidencia); 217, 220 y 228 reaplicadas; la 198 con confirmación no puede borrar Network mientras exista
 *       esa evidencia y se deshace entera; datos de Care idénticos (salvo las tablas de 217/228, que esa reversión vacía);
 *       código de main funciona.
 *   S7  Passkeys (217 de main): ya está en P0; Network se aplica encima sin errores y la 218 queda en vigor; sin dependencias
 *       de objetos; los datos de Passkeys intactos; la reversión del esquema de Network se niega y la recuperación es la del
 *       código (humo de main). Orden histórico (laboratorio): Network primero y la 217 después también funciona.
 *
 *   SIM_SERVER_URL=postgres://postgres@localhost:5434/postgres ETNARA_DISPOSABLE_DB=true \
 *   N5E_MAIN_WORKTREE=/tmp/wt-main N5E_DATOS=etnara_n5e_datos npx tsx scripts/n5e/simulacrosMigracion.ts
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { reapplyMigrations, revertLaterThan216 } from "../lib/laterThan216Migrations.js";
import { pauseProfilePhoto229 } from "../lib/profilePhotoPause229.js";
import { applyPendingMigrations } from "../lib/runMigrations.js";

const SERVER = process.env.SIM_SERVER_URL;
if (!SERVER || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires SIM_SERVER_URL and ETNARA_DISPOSABLE_DB=true");
if (!/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)(:\d+)?\//.test(SERVER)) throw new Error("Only a local database is allowed");
const ROOT = join(import.meta.dirname, "..", "..");
const MIG = join(ROOT, "migrations");
const NETWORK = ["198_network_job_offers.sql", "212_network_admin_audit.sql", "213_network_admin_audit_required.sql", "214_network_avisos_paginacion.sql",
  "215_network_liberacion_pausa.sql", "216_network_privacidad_horas.sql", "218_network_disparador_auditoria_pg16.sql"];
// Integración de laboratorio (28-dic): el despliegue aplica Network + la foto de perfil (219, #365) + la limpieza de fotos
// (229, R5 corregido). BLOCK es ese bloque en el orden del runner; P0 (= main) no tiene ninguna de las nueve.
const FOTO = ["219_caregiver_profile_photo.sql", "229_profile_photo_storage_cleanup.sql"];
const BLOCK = [...NETWORK, ...FOTO].sort();
const ROLLBACK_219 = join(ROOT, "ops", "219_caregiver_profile_photo.rollback.sql");
const ROLLBACKS = ["218_network_disparador_auditoria_pg16", "216_network_privacidad_horas", "215_network_liberacion_pausa", "214_network_avisos_paginacion", "213_network_admin_audit_required",
  "212_network_admin_audit", "198_network_job_offers"].map((f) => join(ROOT, "ops", `${f}.rollback.sql`));
const WORK = "/tmp/n5e-simulacros";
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
const BASE = ALL.filter((f) => !BLOCK.includes(f));
// Tablas que crean la 217 (Passkeys) y la 228 (demostración): su reversión en LABORATORIO las vacía (S6-LAB).
const LATER_TABLES = new Set(["217_mfa_passkeys.sql", "228_demo_requests.sql"].filter((f) => ALL.includes(f))
  .flatMap((f) => [...readFileSync(join(MIG, f), "utf8").matchAll(/CREATE TABLE IF NOT EXISTS public\.([a-z_]+)/g)].map((m) => m[1])));
const asQuery = (c: pg.Client) => (sql: string, params?: unknown[]) => c.query(sql, params as unknown[]);
const dirBase = migrateDir("base", BASE), dirFull = migrateDir("completa", ALL);
const upTo = (k: number) => migrateDir(`hasta_${BLOCK[k].slice(0, 3)}`, [...BASE, ...BLOCK.slice(0, k + 1)]);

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
// La 219 da de alta su interruptor CAREGIVER_PROFILE_PHOTO (apagado). No es un cambio de datos de Care: se acepta solo si las
// filas previas de platform_feature_switches quedan idénticas y la única fila nueva es ese interruptor, apagado.
const SWITCHES_P0 = "SELECT md5(string_agg(md5(row(x.*)::text), '' ORDER BY x.code)) h, count(*)::int n FROM platform_feature_switches x";
const careChanged = async (c: pg.Client, f0: Map<string, string>, f: Map<string, string>, p0Switches: { h: string; n: number }) => {
  const ch = changed(f0, f); if (!ch.includes("platform_feature_switches")) return ch;
  const prev = (await c.query<{ h: string; n: number }>(`${SWITCHES_P0} WHERE code <> 'CAREGIVER_PROFILE_PHOTO'`)).rows[0];
  const add = (await c.query<{ e: boolean }>(`SELECT enabled e FROM platform_feature_switches WHERE code = 'CAREGIVER_PROFILE_PHOTO'`)).rows;
  const onlyNewSwitchOff = prev.h === p0Switches.h && prev.n === p0Switches.n && add.length === 1 && add[0].e === false;
  return onlyNewSwitchOff ? ch.filter((t) => t !== "platform_feature_switches") : ch;
};
// Un objeto «de Network» por su NOMBRE (no por su definición): la tabla/índice network_* al que pertenece, o la función
// app_network_* / app_platform_network_* (revisión N5E, N4).
const isNet = (k: string) => { const [kind, name] = k.split(":");
  return kind === "fn" || kind === "fngrant" ? /^app_(platform_)?network_/.test(name.split("(")[0]) : /^network_/.test(name); };
const applied = async (c: pg.Client) => (await c.query<{ filename: string }>(`SELECT filename FROM schema_migrations WHERE filename = ANY($1) ORDER BY 1`, [BLOCK])).rows.map((r) => r.filename);
// Proceso propio (grupo aparte) para poder matarlo de verdad: matar solo «npx» dejaba vivo al hijo que migraba.
const runChild = (db: string, dir: string) => spawn(process.execPath, ["--import", "tsx", join(ROOT, "scripts/n5e/aplicarMigraciones.ts"), urlOf(db), dir],
  { cwd: ROOT, env: { ...process.env, ETNARA_DISPOSABLE_DB: "true" }, detached: true });
const advisoryLocks = async () => Number((await srv.query(`SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND objid = 1847201038`)).rows[0].n);

// ---- P0: equivalente a producción (main) con datos ficticios de Care --------------------------------------------
const P0 = "n5e_sim_p0";
await createDb(P0);
{ const c = await connect(P0); await quiet(() => applyPendingMigrations(c, dirBase)); await c.end(); }
execFileSync("npx", ["tsx", "scripts/seedDemo.ts"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: urlOf(P0), DEMO_PASSWORD }, stdio: ["ignore", "ignore", "inherit"] });
// Datos FICTICIOS de Passkeys (217) para comprobar que Network no los toca: una llave activa y un dispositivo de confianza
// (en otra cuenta de demostración, para no cambiar el inicio de sesión de admin@demo que usa el humo del código de main).
{ const c = await connect(P0);
  await c.query(`INSERT INTO webauthn_credentials (user_id, credential_id, public_key, backup_eligible, backup_state, device_label, status, approval_required, approved_at, approval_method, anchored)
    SELECT id, 'n5eFicticiaCredencial_0001', decode(repeat('ab', 64), 'hex'), true, false, 'Llave ficticia N5E', 'active', false, now(), 'bootstrap', true FROM users WHERE email <> 'admin@demo.etnara.care' AND email IS NOT NULL ORDER BY email LIMIT 1`);
  await c.query(`INSERT INTO trusted_devices (user_id, token_hash) SELECT id, repeat('d', 64) FROM users WHERE email <> 'admin@demo.etnara.care' AND email IS NOT NULL ORDER BY email LIMIT 1`);
  await c.end(); }
const c0 = await connect(P0); const S0 = await snapshot(c0); const COLS = await columnsOf(c0); const F0 = await fingerprint(c0, COLS);
const SW0 = (await c0.query<{ h: string; n: number }>(SWITCHES_P0)).rows[0];
const nRows = [...F0.values()].reduce((s, v) => s + Number(v.split(":")[0]), 0); await c0.end();
{ const WTM = process.env.N5E_MAIN_WORKTREE; const mainMig = WTM && existsSync(join(WTM, "migrations")) ? readdirSync(join(WTM, "migrations")).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort() : [];
  const same = mainMig.length > 0 && JSON.stringify(mainMig) === JSON.stringify(BASE) && mainMig.every((f) => readFileSync(join(WTM!, "migrations", f), "utf8") === readFileSync(join(MIG, f), "utf8"));
  const pk = await (async () => { const c = await connect(P0); const r = (await c.query(`SELECT (SELECT count(*) FROM schema_migrations WHERE filename IN ('217_mfa_passkeys.sql','220_rls_selected_helpers_once_per_statement.sql','228_demo_requests.sql'))::int m, (SELECT count(*) FROM webauthn_credentials)::int k, (SELECT count(*) FROM trusted_devices)::int d`)).rows[0]; await c.end(); return r; })();
  check("P0a. P0 = main actual: mismas migraciones y mismo contenido que N5E_MAIN_WORKTREE (incluidas 217, 220 y 228), con datos ficticios de Passkeys",
    same && pk.m === 3 && pk.k === 1 && pk.d === 1, { main: mainMig.length, base: BASE.length, igual: same, ...pk }); }
check("P0. Base equivalente a producción: migraciones de main + datos ficticios de Care, sin Network", (await (async () => { const c = await connect(P0); const n = (await applied(c)).length; await c.end(); return n; })()) === 0 && nRows > 0, { tablas: COLS.size, filas: nRows });

// Esquemas de referencia tras cada paso
const REF: string[][] = [];
{ await createDb("n5e_sim_ref", P0); const c = await connect("n5e_sim_ref");
  for (let k = 0; k < BLOCK.length; k++) { await quiet(() => applyPendingMigrations(c, upTo(k))); REF.push(await snapshot(c)); }
  await c.end(); }
const SFULL = REF[BLOCK.length - 1];

// ---- S1 ----------------------------------------------------------------------------------------------------------
{ await createDb("n5e_sim_s1", P0); const c = await connect("n5e_sim_s1");
  const t0 = Date.now(); await quiet(() => applyPendingMigrations(c, dirFull)); const ms = Date.now() - t0;
  const a = await applied(c); const s = await snapshot(c); const f = await fingerprint(c, COLS);
  await quiet(() => applyPendingMigrations(c, dirFull)); const s2 = await snapshot(c);
  check(`S1. Bloque: las ${BLOCK.length} migraciones (Network 198, 212–216, 218 + foto 219 y 229) en un solo despliegue, esquema esperado, idempotente`, a.length === BLOCK.length && JSON.stringify(s) === JSON.stringify(SFULL) && JSON.stringify(s2) === JSON.stringify(s), { ms, aplicadas: a.length });
  { const cc = await careChanged(c, F0, f, SW0);
    check("S1b. Los datos de Care (todas las tablas y columnas previas) quedan idénticos (la 219 solo da de alta su interruptor, apagado)", cc.length === 0, { cambiadas: changed(F0, f), noPermitidas: cc }); }
  writeFileSync(join(WORK, "s1_duracion_ms.txt"), String(ms));
  await c.end(); }

// ---- S2 ----------------------------------------------------------------------------------------------------------
for (let k = 0; k < BLOCK.length; k++) {
  const X = BLOCK[k]; const db = `n5e_sim_s2_${X.slice(0, 3)}`; await createDb(db, P0); const c = await connect(db);
  const bad = migrateDir(`fallo_${X.slice(0, 3)}`, ALL, (f, s) => f === X ? `${s}\nDO $$ BEGIN RAISE EXCEPTION 'N5E_FALLO_INYECTADO_${X.slice(0, 3)}'; END $$;\n` : s);
  let err = ""; try { await quiet(() => applyPendingMigrations(c, bad)); } catch (e) { err = (e as Error).message; }
  const a = await applied(c); const s = await snapshot(c); const f = await fingerprint(c, COLS);
  const expectedSnap = k === 0 ? S0 : REF[k - 1];
  check(`S2.${X.slice(0, 3)} Fallo inyectado en la ${X.slice(0, 3)}: el despliegue se detiene, esa migración no deja nada, las anteriores quedan aplicadas y el esquema es el del paso previo`,
    err.includes(`N5E_FALLO_INYECTADO_${X.slice(0, 3)}`) && JSON.stringify(a) === JSON.stringify(BLOCK.slice(0, k)) && JSON.stringify(s) === JSON.stringify(expectedSnap),
    { err: err.slice(0, 80), aplicadas: a, ...diff(expectedSnap, s) });
  { const cc = await careChanged(c, F0, f, SW0); check(`S2.${X.slice(0, 3)}b Datos de Care intactos tras el fallo (salvo el alta del interruptor de la 219, apagado, si ya se aplicó)`, cc.length === 0, { cambiadas: changed(F0, f), noPermitidas: cc }); }
  await quiet(() => applyPendingMigrations(c, dirFull));
  check(`S2.${X.slice(0, 3)}c Reintento con los archivos correctos: completo e idéntico a S1`, JSON.stringify(await snapshot(c)) === JSON.stringify(SFULL) && (await applied(c)).length === BLOCK.length);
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
  check("S3. Proceso muerto a mitad de la 214: la 214 no deja nada, 198–213 quedan, el candado de migraciones se libera", seen && JSON.stringify(a) === JSON.stringify(BLOCK.slice(0, 3)) && JSON.stringify(s) === JSON.stringify(REF[2]) && locks === 0,
    { vista: seen, aplicadas: a, candados: locks });
  await quiet(() => applyPendingMigrations(c, dirFull));
  check("S3b. Reintento tras el reinicio: completo e idéntico a S1; datos de Care intactos", JSON.stringify(await snapshot(c)) === JSON.stringify(SFULL) && (await careChanged(c, F0, await fingerprint(c, COLS), SW0)).length === 0);
  await c.end(); }

// ---- S4 ----------------------------------------------------------------------------------------------------------
{ const db = "n5e_sim_s4"; await createDb(db, P0);
  const out: string[] = []; const codes = await Promise.all([0, 1].map(() => new Promise<number>((res) => { const ch = runChild(db, dirFull); let o = "";
    ch.stdout.on("data", (d) => { o += d; }); ch.stderr.on("data", (d) => { o += d; }); ch.once("exit", (code) => { out.push(o); res(code ?? -1); }); })));
  const c = await connect(db); const s = await snapshot(c);
  const skips = out.map((o) => (o.match(/SKIP \(ya registrada\): (198|21[2-6]|218|219|229)_/g) ?? []).length);
  check("S4. Dos despliegues a la vez: ambos terminan bien, el candado los ordena (uno aplica, el otro omite las 9) y el resultado es idéntico a S1",
    codes.every((x) => x === 0) && JSON.stringify(s) === JSON.stringify(SFULL) && (await applied(c)).length === BLOCK.length && skips.includes(BLOCK.length) && skips.includes(0), { codes, skips });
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
  check("S5. Código de main con las 9 migraciones del bloque ya aplicadas (ventana del preDeploy): inicia sesión, /me y avisos 200; una notificación de Care se guarda y no se difiere",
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
      r.every((x) => x === "OK") && dp.every(isNet) && JSON.stringify(ap) === JSON.stringify([BLOCK[0]]), { r, aplicadas: ap, noNetwork: dp.filter((k) => !isNet(k)).slice(0, 6) }); }
  check("S5b. Código de main tras un despliegue parcial (falló la 214; 198–213 aplicadas): sigue funcionando", partial.login === 200 && partial.me === 200 && partial.avisos === 200 && partial.insercion === "OK", partial);
} else check("S5. Código de main (N5E_MAIN_WORKTREE no indicado)", false);

// ---- S6 ----------------------------------------------------------------------------------------------------------
const DATOS = process.env.N5E_DATOS;
const runRbOn = (db: string, f: string, prefix = "") => { const tmp = join(WORK, `rb_${db}.sql`); writeFileSync(tmp, prefix + readFileSync(f, "utf8"));
  try { execFileSync("psql", [urlOf(db), "-v", "ON_ERROR_STOP=1", "-q", "-f", tmp], { stdio: ["ignore", "pipe", "pipe"] }); return "OK"; }
  catch (e) { const t = String((e as { stderr?: Buffer }).stderr ?? ""); return (t.split("\n").find((l) => l.includes("ERROR")) ?? "error") + " | " + (t.split("\n").find((l) => l.startsWith("DETAIL")) ?? ""); } };
if (DATOS) {
  const db = "n5e_sim_s6"; await createDb(db, DATOS); const c = await connect(db);
  await quiet(() => applyPendingMigrations(c, dirFull)); // la plantilla de L3 puede no tener aún alguna migración: se aplica como en un despliegue
  const cols = await columnsOf(c);
  const netTables = (await c.query<{ t: string }>(`SELECT tablename t FROM pg_tables WHERE schemaname='public' AND (tablename LIKE 'network\\_%' OR tablename = 'organization_identity_verifications') ORDER BY 1`)).rows.map((r) => r.t);
  const careCols = new Map([...cols].filter(([t]) => COLS.has(t)));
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
  // Un aviso diferido PENDIENTE (ventana futura): S6-LAB comprueba que la reversión de la 216 lo entrega una vez.
  const pend = (await c.query<{ id: string; org: string }>(`INSERT INTO network_deferred_org_notices (organization_id, offer_id, deliver_at, created_at, notice_type, entity_type)
      SELECT o.organization_id, o.id, now() + interval '6 hours', now(), 'NETWORK_OFFERS_PAUSED', 'network_offer' FROM network_offers o ORDER BY o.created_at LIMIT 1
      RETURNING id, organization_id AS org`)).rows[0];
  await c.end();

  // ===== S6-PROD: lo que se permite en producción (217, 220 y 228 aplicadas) =====
  const dbLab = "n5e_sim_s6_lab"; await createDb(dbLab, db); // el clon de laboratorio parte del MISMO estado
  const dbCtl = "n5e_sim_s6_ctl"; await createDb(dbCtl, db); // control: solo revierte y reaplica las 217+ y la 219, sin tocar Network
  const cp = await connect(db);
  const sBefore = await snapshot(cp); const fBefore = await fingerprint(cp, careCols); const nBefore = await fingerprint(cp, new Map([...cols].filter(([t]) => netTables.includes(t))));
  await cp.end();
  const prod216 = runRbOn(db, ROLLBACKS[1]);
  const cp2 = await connect(db);
  const sAfter = await snapshot(cp2); const fAfter = await fingerprint(cp2, careCols); const nAfter = await fingerprint(cp2, new Map([...cols].filter(([t]) => netTables.includes(t))));
  const appliedProd = (await cp2.query<{ f: string }>(`SELECT filename f FROM schema_migrations WHERE filename ~ '^(198|21[2-8]|220|228)_' ORDER BY 1`)).rows.map((r) => r.f);
  await cp2.end();
  check("S6b-PROD. Producción: con 217, 220 y 228 aplicadas, la reversión de la 216 se niega («revert later migrations first») sin cambiar nada: esquema, datos de Care y de Network idénticos",
    prod216.includes("revert later migrations first") && JSON.stringify(sAfter) === JSON.stringify(sBefore) && changed(fBefore, fAfter).length === 0 && changed(nBefore, nAfter).length === 0,
    { prod216: prod216.slice(0, 120), migraciones: appliedProd });
  if (humoRunRef) { const h = humoRunRef(db);
    check("S6c-PROD. Recuperación permitida en producción = la del código: el código de main sobre el esquema completo de Network (217, 220 y 228 intactas) inicia sesión, /me y avisos 200; una notificación de Care se guarda",
      h.login === 200 && h.me === 200 && h.avisos === 200 && h.insercion === "OK", h); }

  // ===== S6-LAB: reversión ordinaria histórica, SOLO en laboratorio =====
  const cl = await connect(dbLab);
  const careBefore = await fingerprint(cl, careCols);
  const notesBefore = Number((await cl.query(`SELECT count(*)::int n FROM notifications WHERE organization_id = $1 AND notification_type = 'NETWORK_OFFERS_PAUSED'`, [pend.org])).rows[0].n);
  // LABORATORIO (nunca en producción): toda 217+ que no es de la línea Network, de mayor a menor (la 229 exige antes su
  // pausa de mantenimiento), y la 219, que la guarda de la 216 también cuenta. Lista esperada: la de schema_migrations.
  const expectedLater = (await cl.query<{ f: string }>(`SELECT filename f FROM schema_migrations WHERE filename ~ '^(21[7-9]|2[2-9][0-9])_'
    AND filename NOT IN ('218_network_disparador_auditoria_pg16.sql', '219_caregiver_profile_photo.sql') ORDER BY 1 DESC`)).rows.map((r) => r.f);
  const paused = await pauseProfilePhoto229(asQuery(cl));
  const later = await revertLaterThan216(asQuery(cl));
  const rb219 = runRbOn(dbLab, ROLLBACK_219);
  const steps = ROLLBACKS.slice(0, 6).map((f) => `${f.split("/").pop()!.slice(0, 3)}:${runRbOn(dbLab, f)}`);
  check("S6b-LAB. Laboratorio histórico (NO producción): con la pausa de la 229, revertidas antes 229 → … → 217 (todas las 217+ ajenas a Network) y la 219, la reversión ordinaria 218 → 216 → 215 → 214 → 213 → 212 termina",
    paused && JSON.stringify(later) === JSON.stringify(expectedLater) && later[0] === FOTO[1] && later.at(-1) === "217_mfa_passkeys.sql" && rb219 === "OK" && steps.every((x) => x.endsWith(":OK")),
    { later, rb219, steps });
  const notesAfter = Number((await cl.query(`SELECT count(*)::int n FROM notifications WHERE organization_id = $1 AND notification_type = 'NETWORK_OFFERS_PAUSED'`, [pend.org])).rows[0].n);
  const pendRow = (await cl.query(`SELECT delivered_count FROM network_deferred_org_notices WHERE id = $1`, [pend.id])).rows[0];
  check("S6b2-LAB. La reversión de la 216 entrega el aviso pendiente una sola vez (y conserva la fila como evidencia)", notesAfter === notesBefore + 1 && pendRow?.delivered_count === 1, { notesBefore, notesAfter, pendRow });
  // S6c-LAB (1): con la 219 y las 217+ aún revertidas, la 198 con confirmación la frena la evidencia (como en #386).
  const pre198 = await snapshot(cl);
  const rb198pre = runRbOn(dbLab, ROLLBACKS[6], "SET etnara.rollback_198_confirm = 'BORRAR_NETWORK_198';\n");
  const post198 = await snapshot(cl);
  check("S6c-LAB. La 198 con confirmación NO puede borrar Network mientras exista la evidencia conservada (FK de la cola de avisos de la 216) y se deshace entera: el esquema no cambia",
    rb198pre.includes("cannot drop table network_offers") && JSON.stringify(post198) === JSON.stringify(pre198), rb198pre);
  await reapplyMigrations(asQuery(cl), [FOTO[0], ...later]); // vuelven la 219 y las 217+ (en orden: la 229 después de la 219, de la que depende)
  const mid = await snapshot(cl);
  const rb198 = runRbOn(dbLab, ROLLBACKS[6], "SET etnara.rollback_198_confirm = 'BORRAR_NETWORK_198';\n");
  const after = await snapshot(cl);
  check("S6c2-LAB. Con la foto (219) reaplicada, la 198 con confirmación también se niega (las fotos compartidas en postulaciones dependen de network_applications) y se deshace entera: el esquema no cambia",
    /cannot drop table network_(applications|offers)/.test(rb198) && JSON.stringify(after) === JSON.stringify(mid), rb198);
  // Delta esperado EXPLÍCITO (revisión N5E, N4): frente al esquema tras la 198 (REF[0]), solo pueden diferir objetos cuyo
  // NOMBRE es de Network; y frente a P0, el delta es exactamente el de la 198.
  // Referencia = P0 + 198 + 219 + 229 (lo que debe quedar tras revertir 218 → 212 y reaplicar la foto).
  await createDb("n5e_sim_ref198f", P0);
  const R198F = await (async () => { const r = await connect("n5e_sim_ref198f"); await quiet(() => applyPendingMigrations(r, migrateDir("ref_198_foto", [...BASE, BLOCK[0], ...FOTO].sort())));
    const sn = await snapshot(r); await r.end(); return sn; })();
  const d = diff(R198F, after);
  const delta = [...R198F.filter((k) => !after.includes(k)), ...after.filter((k) => !R198F.includes(k))];
  const s198 = [...S0.filter((k) => !R198F.includes(k)), ...R198F.filter((k) => !S0.includes(k))].sort();
  const now198 = [...S0.filter((k) => !after.includes(k)), ...after.filter((k) => !S0.includes(k))].filter((k) => !delta.includes(k)).sort();
  check("S6d-LAB. Frente al esquema P0 + 198 + foto (219, 229) solo difieren objetos con nombre de Network (la evidencia conservada); el resto del delta frente a P0 es exactamente el de 198 + 219 + 229",
    delta.every(isNet) && JSON.stringify(now198) === JSON.stringify(s198.filter((k) => !delta.includes(k))), { noNetwork: delta.filter((k) => !isNet(k)).slice(0, 6), ...d });
  const afterF = await fingerprint(cl, careCols);
  const ch = changed(careBefore, afterF);
  // Control: el mismo estado, revertidas y reaplicadas SOLO las 217+ y la 219 (sin tocar Network). Lo que cambia ahí es el
  // efecto de esas reversiones de laboratorio (tablas o columnas suyas que se vacían): por eso no se hacen en producción.
  const ctlChanged = await (async () => { const k = await connect(dbCtl); const before = await fingerprint(k, careCols);
    await pauseProfilePhoto229(asQuery(k)); const l = await revertLaterThan216(asQuery(k)); const r = runRbOn(dbCtl, ROLLBACK_219);
    if (r !== "OK") throw new Error(`S6e control: 219 ${r}`); await reapplyMigrations(asQuery(k), [FOTO[0], ...l]);
    const out = changed(before, await fingerprint(k, careCols)); await k.end(); return out; })();
  const notifPlusOne = Number(afterF.get("notifications")!.split(":")[0]) === Number(careBefore.get("notifications")!.split(":")[0]) + 1;
  const chCare = ch.filter((t) => !ctlChanged.includes(t) && !(t === "notifications" && notifPlusOne));
  check("S6e-LAB. Datos de Care: la reversión de Network no cambia nada más que el aviso entregado por la 216 (una fila más en notifications); el resto de cambios es exactamente el del control (las reversiones 217+/219 de laboratorio, que vacían sus tablas o columnas: por eso no se hacen en producción)",
    chCare.length === 0 && notifPlusOne && ch.filter((t) => t !== "notifications").every((t) => ctlChanged.includes(t)), { fueraDelControl: chCare, control: ctlChanged, cambiadas: ch });
  const ev = (await cl.query<{ n: number }>(`SELECT (SELECT count(*) FROM network_offer_reports) + (SELECT count(*) FROM network_admin_decisions) + (SELECT count(*) FROM network_events)::int AS n`)).rows[0].n;
  check("S6f-LAB. La evidencia sigue en la base, protegida (reportes, decisiones y eventos)", Number(ev) > 0 && Number(ev) === (counts.network_offer_reports ?? 0) + (counts.network_admin_decisions ?? 0) + (counts.network_events ?? 0), { filas: ev });
  const ok = Object.entries(manifest).every(([n, m]) => createHash("sha256").update(readFileSync(join(EV, `${n}.csv`))).digest("hex") === m.sha256);
  check("S6g. La evidencia exportada sigue íntegra después de revertir (sha256 sin cambios)", ok);
  await cl.end();
  if (humoRunRef) { const h = humoRunRef(dbLab);
    check("S6h-LAB. Código de main tras la reversión de laboratorio (esquema de la 198 + evidencia, 217+ y foto reaplicadas): inicia sesión, /me y avisos 200; una notificación de Care se guarda",
      h.login === 200 && h.me === 200 && h.avisos === 200 && h.insercion === "OK", h); }
} else check("S6. Reversión con datos (N5E_DATOS no indicado)", false);

// ---- S7 ----------------------------------------------------------------------------------------------------------
// La 217 (Passkeys) ya está en main y por tanto en P0: S1 es «Passkeys primero, Network después».
{ const db = "n5e_sim_s7"; await createDb(db, P0); const c = await connect(db); // P0 recién clonado: sin el humo de S5, que inicia sesión
  let e7 = ""; try { await quiet(() => applyPendingMigrations(c, dirFull)); } catch (e) { e7 = (e as Error).message; }
  const defOf = async (cc: pg.Client) => (await cc.query<{ d: boolean }>(`SELECT prosecdef d FROM pg_proc WHERE oid = 'public.app_network_decision_audit_required()'::regprocedure`)).rows[0]?.d;
  const pkTables = [...LATER_TABLES].filter((t) => /^(webauthn_|mfa_|trusted_devices|auth_failure_counters)/.test(t));
  const pkCols = new Map([...COLS].filter(([t]) => pkTables.includes(t)));
  const pkNow = await fingerprint(c, pkCols); const pkP0 = new Map([...F0].filter(([t]) => pkTables.includes(t)));
  const has217 = Number((await c.query(`SELECT count(*)::int n FROM schema_migrations WHERE filename = '217_mfa_passkeys.sql'`)).rows[0].n) === 1;
  check("S7a. Passkeys (217 de main) ya aplicada en P0: las 9 del bloque se aplican encima sin errores, la 218 queda en vigor (SECURITY DEFINER) y los datos de Passkeys siguen idénticos",
    !e7 && has217 && (await applied(c)).length === BLOCK.length && await defOf(c) === true && pkTables.length >= 5 && changed(pkP0, pkNow).length === 0,
    { e7: e7.slice(0, 120), has217, tablasPasskeys: pkTables.length, cambiadas: changed(pkP0, pkNow), llaves: pkNow.get("webauthn_credentials") });
  const deps = (await c.query<{ n: number }>(`
    SELECT count(*)::int n FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace
     WHERE s.nspname='public' AND p.prokind='f' AND (p.proname LIKE '%webauthn%' OR p.proname LIKE '%passkey%' OR p.proname LIKE 'app_mfa%') AND pg_get_functiondef(p.oid) ~* '(network_|organization_identity_verifications)'`)).rows[0].n;
  check("S7b. Ningún objeto de Passkeys depende de objetos de Network (la única relación es la guarda por número de la reversión de la 216)", deps === 0, { funcionesQueMencionanNetwork: deps });
  await c.end();
  const rb216 = runRbOn(db, ROLLBACKS[1]);
  check("S7d. Con la 217 aplicada, la reversión del esquema de Network se niega (guarda por número): la recuperación es la del código, nunca revertir la 217", rb216.includes("revert later migrations first"), rb216.slice(0, 120));
  if (humoRunRef) { const h = humoRunRef(db);
    check("S7e. Código de main sobre Network + 218 + Passkeys 217: inicia sesión, /me y avisos 200; una notificación de Care se guarda (reversión del código sin tocar Passkeys)",
      h.login === 200 && h.me === 200 && h.avisos === 200 && h.insercion === "OK", h); }
  // Orden histórico, solo LABORATORIO: P0 con 228 → 220 → 217 revertidas, Network después y por último 217, 220 y 228.
  const db2 = "n5e_sim_s7_hist"; await createDb(db2, P0); const c2 = await connect(db2);
  let e1 = "", e2 = "", later: string[] = [];
  try { later = await revertLaterThan216(asQuery(c2)); await quiet(() => applyPendingMigrations(c2, migrateDir("sin_posteriores", ALL.filter((f) => !later.includes(f))))); } catch (e) { e1 = (e as Error).message; }
  try { await reapplyMigrations(asQuery(c2), later); } catch (e) { e2 = (e as Error).message; }
  const a2 = await applied(c2);
  check("S7c-LAB. Orden histórico (laboratorio): el bloque primero y las 217+ de main después: sin errores, las 9 del bloque aplicadas y la 218 en vigor",
    !e1 && !e2 && JSON.stringify([...later].sort()) === JSON.stringify(BASE.filter((f) => /^(21[7-9]|2[2-9][0-9])_/.test(f))) && a2.length === BLOCK.length && await defOf(c2) === true, { e1: e1.slice(0, 120), e2: e2.slice(0, 120), later, aplicadas: a2.length });
  await c2.end(); }

if (WT) rmSync(join(WT, "scripts", "_n5e_humo_codigo_anterior.ts"), { force: true });
for (const d of created) await srv.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`).catch(() => undefined);
await srv.end();
const failed = results.filter((r) => !r.pass).length;
writeFileSync(join(WORK, "resultados.json"), JSON.stringify(results, null, 1));
console.log(`${results.length - failed}/${results.length} PASS — detalle en ${WORK}/resultados.json`);
process.exit(failed ? 1 : 0);
