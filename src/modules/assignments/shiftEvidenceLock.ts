import { sql, type Transaction } from "kysely";

/**
 * 8-dic-2026 · Cerrojo de evidencia por turno. Retirar una asignación y registrar evidencia de servicio en el mismo
 * turno (ponches, correcciones, actividades, marcas de asistencia; las hojas de horas e informes se crean dentro de
 * esas mismas transacciones) se serializan con este cerrojo transaccional. Cada operación lo toma AL INICIO de su
 * transacción, antes de cualquier comprobación:
 *   - si el escritor llega primero, el retiro ve su evidencia y responde 409 ASSIGNMENT_HAS_SERVICE_RECORD;
 *   - si el retiro llega primero, el escritor ya no encuentra la asignación y la rechaza con su error habitual.
 * Se libera solo al terminar la transacción (commit o rollback). No cambia permisos ni datos.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function lockShiftEvidence(trx: Transaction<any>, organizationId: string, shiftId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`shift-evidence:${organizationId}:${shiftId}`}, 0))`.execute(trx);
}
