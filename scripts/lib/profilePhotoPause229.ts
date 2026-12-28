/**
 * Laboratorio (corrección de R5, 24-dic-2026): la reversión de la 229 se NIEGA si la pausa de mantenimiento de las fotos de
 * perfil no está activa (ops/229_profile_photo_storage_cleanup.rollback.sql). Los verificadores de Network que revierten la
 * 216 usan el procedimiento de laboratorio aprobado en el PR #386 (scripts/lib/laterThan216Migrations.ts, sin cambios), que
 * revierte las migraciones posteriores a la 216, la 229 incluida. Antes, cumplen el requisito como lo haría el operador:
 * activan la pausa. No toca la 216 ni su reversión. Al reaplicar la 229, su tabla de control vuelve sin pausa.
 */
type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;

export async function pauseProfilePhoto229(q: Query): Promise<boolean> {
  const applied = (await q(`SELECT 1 AS x FROM schema_migrations WHERE filename ~ '^[0-9]{3}_profile_photo_storage_cleanup\\.sql$'`)).rows.length > 0;
  if (!applied) return false;
  await q(`SELECT public.ops_profile_photo_cleanup_pause($1)`, ["laboratorio: reversión de la 216 (procedimiento de #386)"]);
  return true;
}
