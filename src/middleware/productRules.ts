import { gatePathCandidates } from "./gatePath.js";

/**
 * 197 · ETNARA Network N0: rutas de organización que SÍ responden a una organización sin Care (solo Network).
 * Es una lista PERMITIDA: cualquier otra ruta /organizations/:id/* queda cerrada para esa organización, incluidas
 * las rutas de Care que se añadan en el futuro (cerrado por defecto). Puro: lo usa productGate.
 * N1 (198) añadió las rutas de Network. Cada entrada nueva necesita su prueba en el inventario de rutas.
 */
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const ORG_PREFIX = new RegExp(`^/organizations/(${UUID})(?:/|$)`, "i");

export const NETWORK_ONLY_ALLOWED: ReadonlyArray<{ pattern: RegExp; methods: readonly string[]; why: string }> = [
  { pattern: new RegExp(`^/organizations/${UUID}/team$`, "i"), methods: ["GET", "HEAD"], why: "ver a las personas de administración" },
  { pattern: new RegExp(`^/organizations/${UUID}/team/invitations$`, "i"), methods: ["POST"], why: "invitar administración (solo ORGANIZATION_ADMIN)" },
  { pattern: new RegExp(`^/organizations/${UUID}/team/invitations/${UUID}/revoke$`, "i"), methods: ["POST"], why: "revocar una invitación" },
  // 198 · N1: ETNARA Network (ofertas, solicitudes, identidad). Cada ruta exige además Network en withTenantContext.
  // 215 · N5C: pausar, historial de decisiones y liberar una solicitud aceptada (también sin Care).
  // 219: la foto de perfil que la cuidadora autorizó en una solicitud activa (solo GET; la regla vive en la base).
  { pattern: new RegExp(`^/organizations/${UUID}/network/(identity|offers|offers/${UUID}|offers/${UUID}/(publish|resume|close|applications|pause|decisions)|applications/${UUID}/(credentials|decision|hire|contact|release|photo))$`, "i"),
    methods: ["GET", "HEAD", "POST", "PUT"], why: "ETNARA Network" },
];

/** La organización de una ruta /organizations/:id/*, en minúsculas; null si no es una ruta de organización. */
export function organizationIdFromPath(path: string): string | null {
  for (const candidate of gatePathCandidates(path)) {
    const m = ORG_PREFIX.exec(candidate);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/** true si la ruta está permitida a una organización sin Care. Exige que TODAS las formas de la ruta coincidan. */
export function allowedWithoutCare(path: string, method = "GET"): boolean {
  const m = method.toUpperCase();
  // Reconocer de más solo puede cerrar: si la forma canónica o la original no coinciden con una regla, se cierra.
  return gatePathCandidates(path).every((candidate) =>
    NETWORK_ONLY_ALLOWED.some((rule) => rule.pattern.test(candidate) && rule.methods.includes(m)));
}
