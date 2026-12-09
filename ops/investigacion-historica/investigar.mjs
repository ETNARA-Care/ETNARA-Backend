// Investigación histórica de evidencia de servicio — ejecución única y autocontenida (9-dic-2026). NO EJECUTADO.
// Requiere la autorización expresa de Rafa. Se ejecuta dentro del contenedor del backend existente
// (etnara-care-backend-staging) con `railway ssh`: no crea ningún servicio, no abre la base a internet y usa la red
// privada que el backend ya tiene. Pasos:
//   1. Con la conexión de migraciones (MIGRATIONS_DATABASE_URL), en UNA transacción: crea los roles temporales
//      (01_preparar.sql), una contraseña aleatoria que nunca se imprime ni se guarda, caducidad a 2 h, permiso de
//      conexión, la función (02_funcion.sql, creada como etnara_inv_owner) y comprueba los privilegios.
//   2. Con el rol lector (sin BYPASSRLS ni privilegios sobre tablas): BEGIN READ ONLY, una sola llamada a la función,
//      ROLLBACK. Imprime solo el JSON de conteos agregados.
//   3. SIEMPRE (finally): elimina función, esquema y roles (03_eliminar.sql) y comprueba que no queda nada.
// Uso: node investigar.mjs            (todo)
//      node investigar.mjs --solo-eliminar
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = dirname(fileURLToPath(import.meta.url));
const sqlFile = (f) => readFileSync(join(here, f), "utf8");
const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl) { console.error("Falta MIGRATIONS_DATABASE_URL"); process.exit(2); }
const log = (m) => console.error(`[investigación] ${m}`); // nunca credenciales, URL ni datos

async function withAdmin(fn) {
  const c = new pg.Client({ connectionString: adminUrl, application_name: "etnara-investigacion-admin", statement_timeout: 30000 });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

async function eliminar() {
  await withAdmin(async (c) => {
    await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query(sqlFile("03_eliminar.sql"));
    await c.query("COMMIT");
    const left = (await c.query("SELECT (SELECT count(*) FROM pg_roles WHERE rolname LIKE 'etnara_inv_%') + (SELECT count(*) FROM pg_namespace WHERE nspname = 'etnara_inv') AS n")).rows[0].n;
    if (Number(left) !== 0) throw new Error("quedan restos de la investigación");
  });
  log("roles, función y esquema eliminados; comprobado que no queda nada");
}

async function preparar(password) {
  await withAdmin(async (c) => {
    await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout = '5s'"); await c.query("SET LOCAL statement_timeout = '30s'");
    await c.query(sqlFile("01_preparar.sql"));
    const { rows: [p] } = await c.query("SELECT format('ALTER ROLE etnara_inv_reader PASSWORD %L VALID UNTIL %L', $1::text, (now() + interval '2 hours')::text) AS q", [password]);
    await c.query(p.q);
    const { rows: [g] } = await c.query("SELECT format('GRANT CONNECT ON DATABASE %I TO etnara_inv_reader', current_database()) AS q");
    await c.query(g.q);
    await c.query("SET LOCAL ROLE etnara_inv_owner");
    await c.query(sqlFile("02_funcion.sql"));
    await c.query("RESET ROLE");
    await c.query("REVOKE ALL ON FUNCTION etnara_inv.resumen() FROM PUBLIC");
    await c.query("GRANT EXECUTE ON FUNCTION etnara_inv.resumen() TO etnara_inv_reader");
    const bad = (await c.query(`
      SELECT (SELECT rolsuper OR rolbypassrls OR NOT rolcanlogin FROM pg_roles WHERE rolname = 'etnara_inv_reader')
          OR (SELECT rolsuper OR rolcanlogin OR NOT rolbypassrls FROM pg_roles WHERE rolname = 'etnara_inv_owner')
          OR EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE grantee = 'etnara_inv_reader')
          OR EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE grantee = 'etnara_inv_owner' AND privilege_type <> 'SELECT') AS bad`)).rows[0].bad;
    if (bad) throw new Error("privilegios de los roles de investigación distintos de lo previsto");
    await c.query("COMMIT");
  });
  log("roles temporales preparados (lector sin BYPASSRLS, sin tablas, solo lectura, 1 conexión, caduca en 2 h)");
}

async function consultar(password) {
  const u = new URL(adminUrl); u.username = "etnara_inv_reader"; u.password = password;
  const c = new pg.Client({ connectionString: u.toString(), application_name: "etnara-investigacion-lectura" });
  await c.connect();
  try {
    await c.query("BEGIN READ ONLY");
    const r = (await c.query("SELECT etnara_inv.resumen() AS r")).rows[0].r;
    await c.query("ROLLBACK");
    return r;
  } finally { await c.end(); }
}

if (process.argv.includes("--solo-eliminar")) {
  await eliminar();
} else {
  let resultado = null; let fallo = null;
  try {
    const password = randomBytes(32).toString("hex");
    await preparar(password);
    resultado = await consultar(password);
  } catch (e) {
    fallo = e;
  } finally {
    await eliminar();
  }
  if (fallo) { log(`fallo: ${fallo.message}`); process.exit(1); }
  process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
}
