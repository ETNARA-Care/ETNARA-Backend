/**
 * ESTAB-193-K3 · Carrera asignación ↔ revocación de la cartera (193).
 *
 * La asignación evalúa la elegibilidad (verificación vigente), inserta y luego guarda la base con
 * app_wallet_record_assignment_basis, que vuelve a comprobar la vigencia. Si la cuidadora revoca el acceso justo entre
 * ambos pasos, la base lanza WALLET_BASIS_INVALID y la transacción se deshace: la asignación no se crea y nunca queda
 * apoyada en una verificación revocada. Es un conflicto (409), no un fallo del servidor: la administración vuelve a
 * evaluar a la persona.
 */
export const WALLET_VERIFICATION_CHANGED_BODY = { error: "WALLET_VERIFICATION_CHANGED" } as const;

export function isWalletBasisChanged(error: unknown): boolean {
  const e = error as { message?: unknown; code?: unknown } | null;
  return !!e && typeof e.message === "string" && e.message === "WALLET_BASIS_INVALID"
    && (e.code === "P0001" || e.code === "P0002");
}
