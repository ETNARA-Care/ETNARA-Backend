/**
 * N5E · L4 — Aplica las migraciones de un directorio a una base LOCAL con el runner real (scripts/lib/runMigrations.ts,
 * el mismo que usa el preDeploy). Lo usan los simulacros para lanzar procesos aparte (reinicio a mitad y concurrencia).
 *
 *   ETNARA_DISPOSABLE_DB=true npx tsx scripts/n5e/aplicarMigraciones.ts <url-de-la-base> <directorio>
 */
import pg from "pg";
import { applyPendingMigrations } from "../lib/runMigrations.js";

const [url, dir] = process.argv.slice(2);
if (!url || !dir || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Uso: ETNARA_DISPOSABLE_DB=true aplicarMigraciones.ts <url> <dir>");
if (!/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) throw new Error("Only a local database is allowed");

const c = new pg.Client({ connectionString: url });
await c.connect();
try {
  await applyPendingMigrations(c, dir);
  console.log("APLICADAS_OK");
} finally {
  await c.end();
}
