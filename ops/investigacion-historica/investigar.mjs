// Investigación histórica de evidencia de servicio — ejecución única (9-dic-2026, revisión: todo dentro de una
// transacción que siempre se deshace). NO EJECUTADO. Requiere la autorización expresa de Rafa.
//
// Se ejecuta dentro del contenedor del backend existente (etnara-care-backend-staging) con `railway ssh`: no crea
// ningún servicio, no abre la base a internet y usa la red privada que el backend ya tiene.
//
// Una sola conexión (MIGRATIONS_DATABASE_URL), una sola transacción:
//   BEGIN → límites de tiempo → roles temporales NOLOGIN, esquema y función (01, 02) → comprobación de privilegios →
//   SET LOCAL ROLE etnara_inv_reader → una llamada a la función → ROLLBACK (siempre).
// Nada se confirma: ninguna otra sesión llega a ver los roles ni la función, no hay contraseñas, y si la sesión se
// corta en cualquier punto PostgreSQL deshace la transacción (idle_in_transaction_session_timeout la cierra a los 60 s
// si el cliente se queda colgado). Solo se imprime el JSON de conteos agregados.
//
// Uso: node investigar.mjs                 (investigación)
//      node investigar.mjs --solo-eliminar (red de seguridad: borra restos confirmados por error; no debería hacer falta)
// INV_PRUEBA_PAUSA_S (solo para la prueba de interrupción del verificador): espera N s antes de la consulta.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = dirname(fileURLToPath(import.meta.url));
const sqlFile = (f) => readFileSync(join(here, f), "utf8");
const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl) { console.error("Falta MIGRATIONS_DATABASE_URL"); process.exit(2); }
const log = (m) => console.error(`[investigación] ${m}`); // nunca credenciales, URL ni datos
const leftoversSql = "SELECT (SELECT count(*) FROM pg_roles WHERE rolname LIKE 'etnara_inv_%') + (SELECT count(*) FROM pg_namespace WHERE nspname = 'etnara_inv') AS n";

async function client() {
  const c = new pg.Client({ connectionString: adminUrl, application_name: "etnara-investigacion" });
  await c.connect();
  return c;
}

async function eliminar() {
  const c = await client();
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query(sqlFile("03_eliminar.sql"));
    await c.query("COMMIT");
    if (Number((await c.query(leftoversSql)).rows[0].n) !== 0) throw new Error("quedan restos de la investigación");
  } finally { await c.end(); }
  log("comprobado: no queda ningún rol, esquema ni función etnara_inv");
}

async function investigar() {
  const c = await client();
  let resultado;
  try {
    if (Number((await c.query(leftoversSql)).rows[0].n) !== 0) throw new Error("hay restos etnara_inv confirmados: revisar antes de seguir");
    await c.query("BEGIN");
    await c.query("SET LOCAL statement_timeout = '30s'");
    await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query("SET LOCAL idle_in_transaction_session_timeout = '60s'");
    await c.query("SET LOCAL work_mem = '16MB'");
    await c.query(sqlFile("01_preparar.sql"));
    await c.query("SET LOCAL ROLE etnara_inv_owner");
    await c.query(sqlFile("02_funcion.sql"));
    await c.query("RESET ROLE");
    await c.query("REVOKE ALL ON FUNCTION etnara_inv.resumen() FROM PUBLIC");
    await c.query("GRANT EXECUTE ON FUNCTION etnara_inv.resumen() TO etnara_inv_reader");
    const bad = (await c.query(`
      SELECT (SELECT rolsuper OR rolbypassrls OR rolcanlogin FROM pg_roles WHERE rolname = 'etnara_inv_reader')
          OR (SELECT rolsuper OR rolcanlogin OR NOT rolbypassrls FROM pg_roles WHERE rolname = 'etnara_inv_owner')
          OR EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE grantee = 'etnara_inv_reader')
          OR EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE grantee = 'etnara_inv_owner' AND privilege_type <> 'SELECT') AS bad`)).rows[0].bad;
    if (bad) throw new Error("privilegios de los roles de investigación distintos de lo previsto");
    log("roles temporales preparados dentro de la transacción (NOLOGIN; el lector sin BYPASSRLS ni tablas)");
    const pausa = Number(process.env.INV_PRUEBA_PAUSA_S ?? 0);
    if (pausa > 0) await c.query("SELECT pg_sleep($1)", [pausa]);
    await c.query("SET LOCAL ROLE etnara_inv_reader");
    resultado = (await c.query("SELECT etnara_inv.resumen() AS r")).rows[0].r;
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    // Comprobación desde la misma conexión, ya fuera de la transacción: no queda nada confirmado.
    const n = Number((await c.query(leftoversSql).catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n);
    await c.end().catch(() => undefined);
    if (n !== 0) { log("ATENCIÓN: no se pudo comprobar que no quedan restos; ejecutar --solo-eliminar"); process.exitCode = 1; }
    else log("transacción deshecha; comprobado: no queda ningún rol, esquema ni función");
  }
  return resultado;
}

if (process.argv.includes("--solo-eliminar")) {
  await eliminar();
} else {
  try {
    const r = await investigar();
    if (process.exitCode !== 1) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  } catch (e) {
    log(`fallo: ${e.message}`);
    process.exitCode = 1;
  }
}
