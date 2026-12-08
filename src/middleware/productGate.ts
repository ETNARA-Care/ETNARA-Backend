import type { NextFunction, Request, Response } from "express";
import { sql } from "kysely";
import { db } from "../config/db.js";
import { withTenantContext } from "../context/tenantContext.js";
import { InvalidTenantContextError } from "../context/errors.js";
import { SessionInvalidError, validateSessionToken } from "../modules/auth/auth.service.js";
import { respondGateUnavailable } from "./gatePath.js";
import { isTenantAccessDenied, TENANT_ACCESS_DENIED_BODY } from "../security/tenantAccessDenied.js";
import { allowedWithoutCare, organizationIdFromPath } from "./productRules.js";

export { allowedWithoutCare, organizationIdFromPath };

/**
 * 197 · ETNARA Network N0: toda ruta /organizations/:id/* de una organización SIN Care responde 403
 * PRODUCT_NOT_AVAILABLE, salvo la lista permitida de productRules (cerrado por defecto). Con Care, la petición sigue
 * exactamente igual que antes: una sola consulta por clave primaria (app_org_has_product) y nada más.
 * Igual que las demás guardas: quien no es miembro recibe el 403 de siempre (no se revela qué productos tiene la
 * organización) y sin token la ruta responde su propio 401. Si la consulta falla, se cierra (503).
 * No es la única barrera: withTenantContext exige Care por defecto en la base de datos, con o sin esta guarda.
 */
export async function productGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.method === "OPTIONS") { next(); return; }
  const organizationId = organizationIdFromPath(req.path);
  if (!organizationId || allowedWithoutCare(req.path, req.method)) { next(); return; }
  let care: boolean | null;
  try {
    care = (await sql<{ care: boolean | null }>`SELECT app_org_has_product(${organizationId}::uuid, 'CARE') AS care`.execute(db)).rows[0]?.care ?? null;
  } catch (error) {
    respondGateUnavailable(res, "productGate", "check", error, { error: "PRODUCT_CHECK_UNAVAILABLE" }); return;
  }
  // Con Care, o si la organización no existe, la ruta decide como siempre.
  if (care !== false) { next(); return; }
  const auth = req.headers.authorization ?? "";
  if (!auth.startsWith("Bearer ")) { next(); return; }
  let userId: string;
  try {
    ({ userId } = await validateSessionToken(auth.slice("Bearer ".length).trim()));
  } catch (error) {
    if (error instanceof SessionInvalidError) { next(); return; }
    respondGateUnavailable(res, "productGate", "session", error, { error: "PRODUCT_CHECK_UNAVAILABLE" }); return;
  }
  try {
    await withTenantContext({ userId, organizationId, product: "ANY" }, async () => true);
  } catch (error) {
    if (isTenantAccessDenied(error)) { res.status(403).json(TENANT_ACCESS_DENIED_BODY); return; }
    if (error instanceof InvalidTenantContextError) { res.status(400).json({ error: "INVALID_ORGANIZATION_ID" }); return; }
    respondGateUnavailable(res, "productGate", "check", error, { error: "PRODUCT_CHECK_UNAVAILABLE" }); return;
  }
  res.status(403).json({ error: "PRODUCT_NOT_AVAILABLE" });
}
