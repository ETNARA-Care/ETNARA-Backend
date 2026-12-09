/**
 * 9-dic-2026 · Paquete de investigación histórica en solo lectura (ops/investigacion-historica). Ejecuta el procedimiento
 * completo contra una base PROPIA desechable con el esquema real, y demuestra sus garantías con controles negativos:
 *   - el resultado es JSON de conteos agregados, sin ids, nombres ni correos;
 *   - todo ocurre dentro de una transacción que siempre se deshace: otra sesión no ve nada, y si el proceso muere a mitad
 *     no queda ningún rol, esquema ni función;
 *   - ningún rol temporal inicia sesión; el lector no lee tablas, no escribe, no crea objetos ni asume el dueño; el
 *     dueño (BYPASSRLS) solo puede leer;
 *   - la investigación no modifica ninguna fila de las tablas que lee.
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db> npx tsx scripts/verifyHistoricalInvestigationReadOnly.ts
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import pg from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";

const serverUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!serverUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(serverUrl)) throw new Error("Hosted database refused");

const results: Array<{ check: string; pass: boolean; detail: string }> = [];
const check = (name: string, pass: boolean, detail: unknown = "") => results.push({ check: name, pass, detail: typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 800) });
const DIR = join(process.cwd(), "ops", "investigacion-historica");

async function main() {
  const srv = new pg.Client({ connectionString: serverUrl }); await srv.connect();
  // Los roles de PostgreSQL son del clúster entero: si ya existieran (otra ejecución a medias), se para aquí.
  if ((await srv.query(`SELECT 1 FROM pg_roles WHERE rolname LIKE 'etnara_inv_%'`)).rowCount) throw new Error("Ya existen roles etnara_inv_* en este servidor");
  const dbName = `etnara_inv_${randomBytes(4).toString("hex")}`;
  await srv.query(`CREATE DATABASE ${dbName}`);
  const su = new URL(serverUrl!); su.pathname = `/${dbName}`;
  const db = new pg.Client({ connectionString: su.toString() }); db.on("error", () => undefined);
  try {
  await db.connect();
  { const log = console.log; console.log = () => undefined; try { await applyPendingMigrations(db, join(process.cwd(), "migrations")); } finally { console.log = log; } }
  const q = (s: string, p: unknown[] = []) => db.query(s, p);

  // Datos ficticios: una agencia «real» (correo de dominio no reservado), una de demostración y una ficticia, con una
  // corrección del supervisor sin asignación (huérfana) en la «real".
  const org = async (name: string, email: string) => {
    const o = (await q(`INSERT INTO organizations (name, organization_type, status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [name])).rows[0].id;
    const u = (await q(`INSERT INTO users (email, password_hash, status) VALUES ($1,'x','active') RETURNING id`, [email])).rows[0].id;
    await q(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1,$2,'active')`, [u, o]);
    const w = (await q(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Ficticia') RETURNING id`, [u])).rows[0].id;
    const m = (await q(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','caregiver') RETURNING id`, [w, o])).rows[0].id;
    return { o, m };
  };
  const real = await org("Agencia Sintetica Uno", `persona-${randomBytes(3).toString("hex")}@agencia-sintetica.pr`);
  await org("Cuidado en Casa Demo", `demo-${randomBytes(3).toString("hex")}@demo.etnara.care`);
  await org("Agencia Ficticia", `f-${randomBytes(3).toString("hex")}@example.invalid`);
  const rec = (await q(`INSERT INTO care_recipients (organization_id, first_name, last_name, status) VALUES ($1,'Sintetica','R','active') RETURNING id`, [real.o])).rows[0].id;
  const shift = (await q(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status, required_role) VALUES ($1,$2, now()-interval '2 hours', now(), 'confirmed', 'Cuidador/a') RETURNING id`, [real.o, rec])).rows[0].id;
  const method = (await q(`SELECT id FROM verification_methods WHERE code='SUPERVISOR_OVERRIDE'`)).rows[0].id;
  await q(`INSERT INTO verification_events (organization_id, shift_id, organization_worker_membership_id, verification_method_id, event_type, actor_context, occurred_at) VALUES ($1,$2,$3,$4,'check_in','supervisor_override', now()-interval '1 hour')`, [real.o, shift, real.m, method]);

  const TABLES = ["organizations", "organization_memberships", "users", "verification_events", "verification_overrides", "assignments", "assignment_removal_audit", "shifts", "shift_attention_closures", "care_events", "attendance_punches", "organization_features", "audit_log"];
  const fp = async () => {
    const out: Record<string, string> = {};
    for (const t of TABLES) out[t] = (await q(`SELECT md5(coalesce(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) h FROM ${t} x`)).rows[0].h;
    return out;
  };
  const leftovers = async () => Number((await q(`SELECT (SELECT count(*) FROM pg_roles WHERE rolname LIKE 'etnara_inv_%') + (SELECT count(*) FROM pg_namespace WHERE nspname='etnara_inv') n`)).rows[0].n);

  // 1. Ejecución completa.
  const before = await fp();
  const run = spawnSync("node", ["investigar.mjs"], { cwd: DIR, env: { ...process.env, MIGRATIONS_DATABASE_URL: su.toString(), NODE_PATH: join(process.cwd(), "node_modules") }, encoding: "utf8" });
  const after = await fp();
  let out: Record<string, unknown> = {};
  try { out = JSON.parse(run.stdout); } catch { /* vacío */ }
  const q1 = (out.q1_correcciones_sin_asignacion ?? []) as Array<Record<string, unknown>>;
  check("R1. La ejecución termina bien y devuelve las 8 consultas y las clases de organización", run.status === 0
    && ["q1_correcciones_sin_asignacion", "q2_salidas_sueltas", "q3_correcciones_en_turnos_cancelados_o_cerrados", "q4_retiros_con_evidencia", "q5_evidencia_huerfana", "q6_ponches_manuales_irregulares", "q7_hogar_ponches", "q8_rastro_de_correcciones"].every((k) => k in out),
    { status: run.status, stderr: run.stderr.slice(-400) });
  check("R2. Clasificación: la corrección huérfana aparece en «real»; demostración y ficticia se distinguen",
    q1.some((r) => r.clase === "real" && r.n === 1) && JSON.stringify(out.organizaciones_por_clase).includes("demostracion") && JSON.stringify(out.organizaciones_por_clase).includes("ficticia"), out.organizaciones_por_clase);
  check("R3. El resultado no contiene ids, nombres ni correos", !/[0-9a-f]{8}-[0-9a-f]{4}-|@|Sintetica|Agencia/.test(run.stdout), run.stdout.slice(0, 300));
  check("R4. La salida de diagnóstico no contiene la contraseña ni la URL de conexión", !/postgres(ql)?:\/\/|password/i.test(run.stderr), run.stderr);
  check("R5. La investigación no modifica ninguna fila de las tablas que lee", TABLES.every((t) => before[t] === after[t]), TABLES.filter((t) => before[t] !== after[t]));
  check("R6. Al terminar no queda ningún rol, esquema ni función", (await leftovers()) === 0);

  // Limpieza forzada entre fases (si una mutación dejó restos, las fases siguientes se siguen evaluando).
  const forceClean = async () => { await q("DROP SCHEMA IF EXISTS etnara_inv CASCADE"); await q("DROP OWNED BY etnara_inv_reader").catch(() => undefined);
    await q("DROP OWNED BY etnara_inv_owner").catch(() => undefined); await q("DROP ROLE IF EXISTS etnara_inv_reader"); await q("DROP ROLE IF EXISTS etnara_inv_owner"); };
  await forceClean();

  // 2. Controles negativos de los permisos, dentro de una transacción que se deshace (como en producción).
  const tryIn = async (sqls: string[]) => {
    await q("SAVEPOINT t");
    try { for (const x of sqls) await q(x); await q("RELEASE SAVEPOINT t"); return { ok: true }; }
    catch (e) { await q("ROLLBACK TO SAVEPOINT t"); return { ok: false, error: (e as Error).message }; }
  };
  await q("BEGIN"); await q(readFile("01_preparar.sql"));
  await q("SET LOCAL ROLE etnara_inv_owner"); await q(readFile("02_funcion.sql")); await q("RESET ROLE");
  await q("REVOKE ALL ON FUNCTION etnara_inv.resumen() FROM PUBLIC"); await q("GRANT EXECUTE ON FUNCTION etnara_inv.resumen() TO etnara_inv_reader");
  const login = (await q(`SELECT rolname, rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname LIKE 'etnara_inv_%' ORDER BY 1`)).rows;
  const readTable = await tryIn(["SET LOCAL ROLE etnara_inv_reader", "SELECT count(*) FROM verification_events"]);
  const write = await tryIn(["SET LOCAL ROLE etnara_inv_reader", "INSERT INTO audit_log (action) VALUES ('x')"]);
  const ddl = await tryIn(["SET LOCAL ROLE etnara_inv_reader", "CREATE TABLE etnara_inv.x (a int)"]);
  const who = (await (async () => { await q("SAVEPOINT w"); await q("SET LOCAL ROLE etnara_inv_reader");
    const r = (await q("SELECT current_user AS cu, (SELECT count(*) FROM information_schema.routine_privileges WHERE grantee = 'etnara_inv_reader') AS fns")).rows[0];
    await q("ROLLBACK TO SAVEPOINT w"); return r; })());
  const ownerWrite = await tryIn(["SET LOCAL ROLE etnara_inv_owner", "UPDATE organizations SET name = name"]);
  const fnOk = await tryIn(["SET LOCAL ROLE etnara_inv_reader", "SELECT etnara_inv.resumen()"]);
  await q("ROLLBACK");
  check("N1. Ningún rol temporal puede iniciar sesión; solo el dueño tiene BYPASSRLS", login.length === 2 && login.every((r) => r.rolcanlogin === false)
    && login.find((r) => r.rolname === "etnara_inv_owner")?.rolbypassrls === true && login.find((r) => r.rolname === "etnara_inv_reader")?.rolbypassrls === false, login);
  check("N2. Con el rol lector no se puede leer ninguna tabla", !readTable.ok && /permission denied/.test(String(readTable.error)), readTable);
  check("N3. Con el rol lector no se puede escribir ni crear objetos", !write.ok && /permission denied/.test(String(write.error)) && !ddl.ok, { write, ddl });
  // La sesión es la de administración (por eso el script es fijo y revisado); lo que se comprueba es que la consulta
  // corre con los permisos del lector y que lo único que el lector puede ejecutar es la función.
  check("N4. La consulta corre como etnara_inv_reader y lo único que puede ejecutar es la función", who.cu === "etnara_inv_reader" && Number(who.fns) === 1, who);
  check("N5. El rol dueño no puede escribir (solo SELECT)", !ownerWrite.ok && /permission denied/.test(String(ownerWrite.error)), ownerWrite);
  check("N6. Con el rol lector solo se puede llamar a la función", fnOk.ok, fnOk);
  check("N7. Tras el ROLLBACK no queda ningún rol, esquema ni función", (await leftovers()) === 0);

  // 3. Invisibilidad e interrupción: mientras la investigación está en curso, otra sesión no ve nada; si el proceso
  //    muere a mitad (SIGKILL, como un corte de railway ssh), PostgreSQL deshace la transacción y no queda nada.
  const env = { ...process.env, MIGRATIONS_DATABASE_URL: su.toString(), INV_PRUEBA_PAUSA_S: "6" };
  const { spawn } = await import("node:child_process");
  const child = spawn("node", ["investigar.mjs"], { cwd: DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  // El listener se registra al lanzar: si el proceso termina antes (p. ej. una mutación que hace fallar la
  // comprobación de privilegios), la espera no se queda colgada.
  const exited = new Promise((r) => child.once("exit", r));
  let prepared = false;
  child.stderr.on("data", (d: Buffer) => { if (d.toString().includes("preparados")) prepared = true; });
  for (let i = 0; i < 100 && !prepared; i++) await new Promise((r) => setTimeout(r, 100));
  const seenByOthers = await leftovers();
  child.kill("SIGKILL");
  await exited;
  let gone = false;
  for (let i = 0; i < 200 && !gone; i++) {
    await new Promise((r) => setTimeout(r, 100));
    gone = Number((await q(`SELECT count(*) n FROM pg_stat_activity WHERE application_name = 'etnara-investigacion'`)).rows[0].n) === 0;
  }
  check("N8. Durante la investigación, otra sesión no ve los roles ni la función (no confirmados)", prepared && seenByOthers === 0, { prepared, seenByOthers });
  check("N9. Si el proceso muere a mitad, la sesión se cierra y no queda nada", gone && (await leftovers()) === 0, { gone, leftovers: await leftovers() });

  // 4. Red de seguridad: si alguien confirmara los roles por error, la investigación se niega a empezar y
  //    --solo-eliminar los borra.
  await q("BEGIN"); await q(readFile("01_preparar.sql")); await q("COMMIT");
  const refuse = spawnSync("node", ["investigar.mjs"], { cwd: DIR, env: { ...process.env, MIGRATIONS_DATABASE_URL: su.toString() }, encoding: "utf8" });
  const clean = spawnSync("node", ["investigar.mjs", "--solo-eliminar"], { cwd: DIR, env: { ...process.env, MIGRATIONS_DATABASE_URL: su.toString() }, encoding: "utf8" });
  check("N10. Con restos confirmados, la investigación no empieza ni imprime resultados; --solo-eliminar los borra",
    refuse.status === 1 && refuse.stdout.trim() === "" && clean.status === 0 && (await leftovers()) === 0, { refuse: refuse.status, clean: clean.status, err: clean.stderr.slice(-200) });

  await db.end();
  } catch (e) {
    check("Ejecución del verificador sin excepciones", false, (e as Error).message);
  } finally {
    await db.end().catch(() => undefined);
    await srv.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    // Limpieza del clúster pase lo que pase (también con una mutación que deje roles): no contamina otras ejecuciones.
    await srv.query(`DROP ROLE IF EXISTS etnara_inv_reader`); await srv.query(`DROP ROLE IF EXISTS etnara_inv_owner`);
    await srv.end();
  }
}
function readFile(f: string): string { return readFileSync(join(DIR, f), "utf8"); }

main().then(() => {
  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} | ${r.check}${r.pass ? "" : ` | ${r.detail}`}`);
  console.log(`HISTORICAL_INVESTIGATION_READONLY ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
