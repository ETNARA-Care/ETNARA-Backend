/**
 * Bootstrap seguro de despliegue: aplica migraciones pendientes, rota la
 * contraseña de app_runtime y separa la identidad administrativa de ETNARA
 * Plataforma. Los datos demo NO forman parte del bootstrap automático.
 *
 * Para sembrar datos demo se debe ejecutar scripts/seedDemo.ts explícitamente
 * en un entorno de demostración autorizado.
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { applyPendingMigrations } from "./lib/runMigrations.js";
import { runtimePasswordCheck } from "./lib/runtimePasswordCheck.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, "..", "migrations");

async function main() {
  const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
  const runtimePassword = process.env.APP_RUNTIME_PASSWORD;
  if (!adminUrl) throw new Error("MIGRATIONS_DATABASE_URL is required for bootstrap.");
  if (!runtimePassword) throw new Error("APP_RUNTIME_PASSWORD is required for bootstrap.");
  // Auditoría 8-dic-2026 (punto 8): nunca dejar app_runtime con la contraseña de ejemplo de la migración 017 ni con
  // un marcador. Se registra una comprobación SIN el valor (ni longitud exacta ni fragmentos), para verificar desde
  // los registros del despliegue que la contraseña real no es la de ejemplo.
  const passwordCheck = runtimePasswordCheck(runtimePassword);
  console.log(`APP_RUNTIME_PASSWORD_CHECK ${JSON.stringify(passwordCheck)}`);
  if (passwordCheck.placeholder) throw new Error("APP_RUNTIME_PASSWORD is a placeholder value; refusing to set it (configure a real secret).");

  const client = new Client({ connectionString: adminUrl });
  await client.connect();

  console.log("Aplicando migraciones pendientes (idempotente, no borra ni resetea nada)...");
  await applyPendingMigrations(client, MIGRATIONS_DIR);

  console.log("Rotando password placeholder de app_runtime...");
  await client.query(`ALTER ROLE app_runtime PASSWORD '${runtimePassword.replace(/'/g, "''")}'`);

  await client.end();

  const { execSync } = await import("node:child_process");
  const childEnv = { ...process.env, DATABASE_URL: adminUrl };

  console.log("Seed demo omitido: nunca se ejecuta como parte del bootstrap automatico.");

  console.log("Separando ETNARA Plataforma de las membresias de organizaciones...");
  execSync("npx tsx scripts/decouplePlatformAdmin.ts", {
    cwd: join(__dirname, ".."),
    env: childEnv,
    stdio: "inherit",
  });

  const url = new URL(adminUrl);
  console.log("\nBootstrap completo.");
  console.log("DATABASE_URL de la app en ejecucion (rol app_runtime, nunca el superusuario):");
  console.log(`  postgres://app_runtime:<APP_RUNTIME_PASSWORD>@${url.host}${url.pathname}`);
}

main().catch((err) => {
  console.error("Bootstrap fallo:", err);
  process.exit(1);
});
