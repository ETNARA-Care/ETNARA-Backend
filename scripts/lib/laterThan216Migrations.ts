/**
 * Verificadores de Network (212–216): la reversión de la 216 (ops/216_network_privacidad_horas.rollback.sql) se niega
 * mientras exista cualquier migración 217 o posterior. Con `main` combinado hay migraciones posteriores que no son de
 * Network (217 Passkeys, 220 RLS, 228 formulario de demostración): ninguna referencia objetos de Network ni Network las
 * referencia, así que se pueden revertir antes de la 216 y reaplicarse después sin cambiar lo que se prueba.
 *
 * - No modifica ninguna migración ni ningún archivo de reversión: usa los de ops/ tal cual.
 * - La 218 y la 219 son de la línea Network y cada verificador las gestiona como hasta ahora; aquí se excluyen.
 * - Orden: se revierten de mayor a menor número y se reaplican de menor a mayor, cada una en su propia transacción y
 *   registrada en schema_migrations igual que lo hace scripts/lib/runMigrations.ts.
 * - Algunas reversiones (220, 228) no borran su fila de schema_migrations: se borra aquí, tras revertir.
 * - Si una migración posterior no tiene reversión en ops/, se detiene con un error explícito (no se salta nada).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;

const NETWORK_LINE = new Set(["218_network_disparador_auditoria_pg16.sql", "219_caregiver_profile_photo.sql"]);

/** Revierte (mayor → menor) las migraciones 217+ que no son de Network. Devuelve lo revertido, para reaplicarlo. */
export async function revertLaterThan216(q: Query): Promise<string[]> {
  const applied = (await q(
    `SELECT filename FROM schema_migrations WHERE filename ~ '^(21[7-9]|2[2-9][0-9]|[3-9][0-9][0-9])_' ORDER BY filename DESC`,
  )).rows.map((r) => String(r.filename)).filter((f) => !NETWORK_LINE.has(f));
  const reverted: string[] = [];
  for (const file of applied) {
    const rollback = join(process.cwd(), "ops", file.replace(/\.sql$/, ".rollback.sql"));
    if (!existsSync(rollback)) throw new Error(`${file}: no tiene reversión en ops/; no se puede revertir la 216 sin ella`);
    await q(readFileSync(rollback, "utf8"));
    await q(`DELETE FROM schema_migrations WHERE filename = $1`, [file]);
    reverted.push(file);
  }
  return reverted;
}

/** Reaplica (menor → mayor) las migraciones indicadas, como el ejecutor: una transacción y su fila en schema_migrations. */
export async function reapplyMigrations(q: Query, files: string[]): Promise<void> {
  for (const file of [...files].sort()) {
    await q("BEGIN");
    try {
      await q(readFileSync(join(process.cwd(), "migrations", file), "utf8"));
      await q(`INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING`, [file]);
      await q("COMMIT");
    } catch (e) {
      await q("ROLLBACK");
      throw e;
    }
  }
}
