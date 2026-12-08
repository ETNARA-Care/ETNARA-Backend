import { Router, type Response } from "express";
import { sql } from "kysely";
import { z } from "zod";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import { UnauthorizedPlatformAccessError } from "../../context/errors.js";
import { withPlatformContext } from "../../context/tenantContext.js";
import { featureCodesForOrganizationType } from "../../middleware/residentialRules.js";

/**
 * SmartMatch pilot switches (migration 108). Only ETNARA central (platform
 * admin) reads or changes them; every change needs a reason and is recorded in
 * organization_feature_events (append-only).
 */
const AGENCY_FEATURE_CODES = ["SMARTMATCH", "EN_CAMINO", "ACTIVITY_PHOTOS", "FINANZAS", "FACTURACION", "SHIFT_REPORTS", "PUSH_NOTIFICATIONS", "CONTRACTS"] as const;
// 193 (D3/D4): verificación documental de la cartera, por organización, apagada por defecto. Agencias y hogares;
// nunca independientes (la base también lo impide).
const WALLET_FEATURE_CODES = ["CARTERA_VERIFICACION"] as const;
// 170 (hogares F0): solo para RESIDENTIAL_CARE_HOME, apagados por defecto. Agencias e independientes no los ven.
const RESIDENTIAL_FEATURE_CODES = ["HOGAR_CALENDARIO", "HOGAR_ASIGNACIONES", "HOGAR_PONCHES", "DEMO_ENVIRONMENT"] as const;
export const FEATURE_CODES = [...AGENCY_FEATURE_CODES, ...RESIDENTIAL_FEATURE_CODES] as const;
/** 193: la opción de verificación de la cartera va aparte para no alterar la lista de siempre. */
export const ORG_FEATURE_CODES = [...FEATURE_CODES, ...WALLET_FEATURE_CODES] as const;
/** 193: códigos visibles para un tipo de organización (los independientes no ven CARTERA_VERIFICACION). */
function codesFor(organizationType: string) {
  const codes: string[] = [...featureCodesForOrganizationType(FEATURE_CODES, organizationType), ...WALLET_FEATURE_CODES];
  return organizationType === "INDEPENDENT_PROVIDER" ? codes.filter((c) => c !== "CARTERA_VERIFICACION") : codes;
}
const uuid = z.string().uuid();
const featureCode = z.enum(ORG_FEATURE_CODES);
const setFeatureSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().min(3).max(300),
});

export async function listOrganizationFeatures(userId: string, organizationId: string) {
  return withPlatformContext(userId, async (trx) => {
    const org = await sql<{ id: string; organization_type: string }>`SELECT id, organization_type FROM organizations WHERE id = ${organizationId}`.execute(trx);
    if (!org.rows[0]) throw new Error("ORGANIZATION_NOT_FOUND");
    // 170: cada tipo ve solo sus códigos (agencias e independientes: la lista de siempre).
    let codes = codesFor(org.rows[0].organization_type);
    // 193: CARTERA_VERIFICACION solo aparece con el interruptor de plataforma encendido o si ya está encendida en
    // la organización (para poder apagarla). Con todo apagado, Central ve exactamente la lista de siempre.
    if (codes.includes("CARTERA_VERIFICACION")) {
      const visible = await sql<{ v: boolean }>`
        SELECT public.app_platform_feature_enabled('CAREGIVER_WALLET_VERIFICATION')
            OR EXISTS (SELECT 1 FROM organization_features WHERE organization_id = ${organizationId}
                        AND feature_code = 'CARTERA_VERIFICACION' AND enabled) AS v`.execute(trx);
      if (!visible.rows[0]?.v) codes = codes.filter((c) => c !== "CARTERA_VERIFICACION");
    }
    const rows = await sql<{ feature_code: string; enabled: boolean; updated_at: string | null }>`
      SELECT c.code AS feature_code, COALESCE(f.enabled, false) AS enabled, f.updated_at
      FROM unnest(${sql.raw(`ARRAY['${codes.join("','")}']`)}::text[]) AS c(code)
      LEFT JOIN organization_features f ON f.organization_id = ${organizationId} AND f.feature_code = c.code
      ORDER BY c.code`.execute(trx);
    const history = await sql<{ feature_code: string; enabled: boolean; reason: string; occurred_at: string; actor_email: string | null }>`
      SELECT e.feature_code, e.enabled, e.reason, e.occurred_at, u.email AS actor_email
      FROM organization_feature_events e LEFT JOIN users u ON u.id = e.actor_user_id
      WHERE e.organization_id = ${organizationId}
      ORDER BY e.occurred_at DESC LIMIT 50`.execute(trx);
    return {
      features: rows.rows.map((r) => ({ code: r.feature_code, enabled: r.enabled, updatedAt: r.updated_at })),
      history: history.rows.map((h) => ({ code: h.feature_code, enabled: h.enabled, reason: h.reason, occurredAt: h.occurred_at, actorEmail: h.actor_email })),
    };
  });
}

/** false (not an error) on a database without 145. */
async function platformOrgHasLegalHolds(trx: Parameters<Parameters<typeof withPlatformContext>[1]>[0], organizationId: string): Promise<boolean> {
  const fn = await sql<{ ok: boolean }>`SELECT to_regprocedure('public.app_platform_org_has_legal_holds(uuid)') IS NOT NULL AS ok`.execute(trx);
  if (!fn.rows[0]?.ok) return false;
  return (await sql<{ h: boolean }>`SELECT app_platform_org_has_legal_holds(${organizationId}::uuid) AS h`.execute(trx)).rows[0]?.h === true;
}

/**
 * 145 (§5): asked only when central is about to switch photos off. One boolean (never how many or
 * which), and every question is audited in the database (ACTIVITY_PHOTO_LEGAL_HOLD_PRESENCE_CHECKED, readable only by the agency administration).
 */
export async function checkActivityPhotosLegalHolds(userId: string, organizationId: string) {
  return withPlatformContext(userId, async (trx) => {
    const org = await sql<{ id: string }>`SELECT id FROM organizations WHERE id = ${organizationId}`.execute(trx);
    if (!org.rows[0]) throw new Error("ORGANIZATION_NOT_FOUND");
    return { legalHolds: await platformOrgHasLegalHolds(trx, organizationId) };
  });
}

export async function setOrganizationFeature(userId: string, organizationId: string, code: (typeof ORG_FEATURE_CODES)[number], enabled: boolean, reason: string) {
  return withPlatformContext(userId, async (trx) => {
    const org = await sql<{ id: string; organization_type: string }>`SELECT id, organization_type FROM organizations WHERE id = ${organizationId} FOR UPDATE`.execute(trx);
    if (!org.rows[0]) throw new Error("ORGANIZATION_NOT_FOUND");
    // 170: encender un código de otra modalidad se rechaza (la base de datos lo impide también). Apagar, nunca.
    if (enabled && !codesFor(org.rows[0].organization_type).includes(code)) {
      throw new Error("FEATURE_NOT_AVAILABLE_FOR_MODALITY");
    }
    const before = await sql<{ enabled: boolean }>`
      SELECT enabled FROM organization_features WHERE organization_id = ${organizationId} AND feature_code = ${code}`.execute(trx);
    const changed = (before.rows[0]?.enabled ?? false) !== enabled;
    await sql`
      INSERT INTO organization_features (organization_id, feature_code, enabled, updated_by_user_id, updated_at)
      VALUES (${organizationId}, ${code}, ${enabled}, ${userId}, now())
      ON CONFLICT (organization_id, feature_code)
      DO UPDATE SET enabled = EXCLUDED.enabled, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`.execute(trx);
    if (changed) {
      await sql`
        INSERT INTO organization_feature_events (organization_id, feature_code, enabled, reason, actor_user_id)
        VALUES (${organizationId}, ${code}, ${enabled}, ${reason}, ${userId})`.execute(trx);
    }
    // F2.1: an agency with a single administrator receives the initial billing
    // permissions when FACTURACION is turned on (several: ETNARA designates the manager).
    let initialBillingPermissions = 0;
    if (code === "FACTURACION" && enabled) {
      initialBillingPermissions = (await sql<{ n: number }>`SELECT app_billing_bootstrap_permissions(${organizationId}::uuid) AS n`.execute(trx)).rows[0]?.n ?? 0;
    }
    // 145 (§5): never blocks switching photos off (an emergency must be possible); only warns.
    const legalHoldsKept = code === "ACTIVITY_PHOTOS" && !enabled ? await platformOrgHasLegalHolds(trx, organizationId) : false;
    return { code, enabled, changed, initialBillingPermissions, legalHoldsKept };
  });
}

/**
 * F2.1 — ETNARA central and billing: it only sees the agency's administrators
 * (email, whether they manage billing permissions) and can designate the
 * billing permission manager. Never invoices, rates or amounts (SECURITY
 * DEFINER functions of migration 123 return nothing else).
 */
export async function listBillingAdmins(userId: string, organizationId: string) {
  return withPlatformContext(userId, async (trx) => {
    const org = await sql<{ id: string }>`SELECT id FROM organizations WHERE id = ${organizationId}`.execute(trx);
    if (!org.rows[0]) throw new Error("ORGANIZATION_NOT_FOUND");
    const enabled = (await sql<{ e: boolean }>`SELECT app_org_billing_enabled(${organizationId}::uuid) AS e`.execute(trx)).rows[0]?.e === true;
    const admins = await sql<{ membership_id: string; email: string; is_manager: boolean; capabilities: string[] }>`
      SELECT membership_id, email, is_manager, capabilities FROM app_platform_billing_admins(${organizationId}::uuid)`.execute(trx);
    return { billingEnabled: enabled, admins: admins.rows.map((a) => ({ membershipId: a.membership_id, email: a.email, isManager: a.is_manager })) };
  });
}

export async function designateBillingManager(userId: string, organizationId: string, membershipId: string, reason: string) {
  return withPlatformContext(userId, async (trx) => {
    const org = await sql<{ id: string }>`SELECT id FROM organizations WHERE id = ${organizationId}`.execute(trx);
    if (!org.rows[0]) throw new Error("ORGANIZATION_NOT_FOUND");
    const added = (await sql<{ n: number }>`SELECT app_platform_designate_billing_manager(${organizationId}::uuid, ${membershipId}::uuid, ${reason}) AS n`.execute(trx)).rows[0]?.n ?? 0;
    return { membershipId, granted: added };
  });
}

/**
 * 197 · ETNARA Network N0: productos de la organización (Care y Network), independientes entre sí. Solo ETNARA Central
 * los lee o los cambia; cada cambio exige un motivo y queda en organization_product_events (solo se añade). La base
 * repite todas las reglas (al menos un producto, independiente siempre con Care y sin Network, solo Central).
 */
export async function listOrganizationProducts(userId: string, organizationId: string) {
  return withPlatformContext(userId, async (trx) => {
    const org = await sql<{ care_enabled: boolean; network_enabled: boolean; organization_type: string }>`
      SELECT care_enabled, network_enabled, organization_type FROM organizations WHERE id = ${organizationId}`.execute(trx);
    if (!org.rows[0]) throw new Error("ORGANIZATION_NOT_FOUND");
    const history = await sql<{ product: string; enabled: boolean; reason: string; occurred_at: string; actor_email: string | null }>`
      SELECT e.product, e.enabled, e.reason, e.occurred_at, u.email AS actor_email
      FROM organization_product_events e LEFT JOIN users u ON u.id = e.actor_user_id
      WHERE e.organization_id = ${organizationId} ORDER BY e.occurred_at DESC LIMIT 50`.execute(trx);
    const pending = org.rows[0].care_enabled
      ? (await sql<{ p: Record<string, number> }>`SELECT app_org_care_pending_operations(${organizationId}::uuid) AS p`.execute(trx)).rows[0]?.p ?? null
      : null;
    return {
      care: org.rows[0].care_enabled, network: org.rows[0].network_enabled,
      networkAvailable: org.rows[0].organization_type !== "INDEPENDENT_PROVIDER",
      carePendingOperations: pending,
      history: history.rows.map((h) => ({ product: h.product, enabled: h.enabled, reason: h.reason, occurredAt: h.occurred_at, actorEmail: h.actor_email })),
    };
  });
}

export async function setOrganizationProducts(userId: string, organizationId: string, care: boolean, network: boolean, reason: string) {
  return withPlatformContext(userId, async (trx) => {
    const changed = (await sql<{ n: number }>`
      SELECT app_platform_set_organization_products(${organizationId}::uuid, ${care}, ${network}, ${reason}) AS n`.execute(trx)).rows[0]?.n ?? 0;
    return { care, network, changed };
  });
}

const KNOWN_DB_CODES: Record<string, number> = {
  PRODUCT_NOT_AVAILABLE_FOR_MODALITY: 409, ORGANIZATION_PRODUCT_REQUIRED: 400, PRODUCT_CHANGE_REASON_REQUIRED: 400,
  FEATURE_REQUIRES_FINANZAS: 409, FEATURE_NOT_ENABLED: 409, FEATURE_NOT_AVAILABLE_FOR_MODALITY: 409, BILLING_PERMISSION_ADMIN_ONLY: 409, REASON_REQUIRED: 400,
};

function handle(error: unknown, res: Response) {
  // 197: apagar Care con operaciones vivas → 409 con los conteos (nunca datos) para que Central sepa qué cerrar.
  if (error instanceof Error && error.message.includes("CARE_HAS_ACTIVE_OPERATIONS")) {
    let pending: unknown = null;
    try { pending = JSON.parse(String((error as { detail?: unknown }).detail ?? "null")); } catch { pending = null; }
    res.status(409).json({ error: "CARE_HAS_ACTIVE_OPERATIONS", pending }); return;
  }
  if (error instanceof UnauthorizedPlatformAccessError) { res.status(403).json({ error: "PLATFORM_ADMIN_REQUIRED" }); return; }
  if (error instanceof Error && (error.message === "ORGANIZATION_NOT_FOUND" || error.message.startsWith("ORGANIZATION_NOT_FOUND"))) { res.status(404).json({ error: "ORGANIZATION_NOT_FOUND" }); return; }
  const known = error instanceof Error ? Object.keys(KNOWN_DB_CODES).find((k) => error.message.includes(k)) : undefined;
  if (known) { res.status(KNOWN_DB_CODES[known]).json({ error: known }); return; }
  console.error("Unexpected organization feature failure", error instanceof Error ? { name: error.name } : {});
  res.status(500).json({ error: "INTERNAL_ERROR" });
}

const router = Router();
router.get("/platform/organizations/:organizationId/features", requireAuth, async (req: AuthenticatedRequest, res) => {
  const org = uuid.safeParse(req.params.organizationId);
  if (!org.success) return void res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
  try { res.json(await listOrganizationFeatures(req.auth!.userId, org.data)); } catch (e) { handle(e, res); }
});
router.put("/platform/organizations/:organizationId/features/:featureCode", requireAuth, async (req: AuthenticatedRequest, res) => {
  const org = uuid.safeParse(req.params.organizationId);
  const code = featureCode.safeParse(req.params.featureCode);
  const body = setFeatureSchema.safeParse(req.body);
  if (!org.success || !code.success || !body.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  try { res.json({ feature: await setOrganizationFeature(req.auth!.userId, org.data, code.data, body.data.enabled, body.data.reason) }); } catch (e) { handle(e, res); }
});
const setProductsSchema = z.object({
  care: z.boolean(), network: z.boolean(), reason: z.string().trim().min(10).max(300),
}).strict().refine((v) => v.care || v.network, "ORGANIZATION_PRODUCT_REQUIRED");
router.get("/platform/organizations/:organizationId/products", requireAuth, async (req: AuthenticatedRequest, res) => {
  const org = uuid.safeParse(req.params.organizationId);
  if (!org.success) return void res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
  try { res.json(await listOrganizationProducts(req.auth!.userId, org.data)); } catch (e) { handle(e, res); }
});
router.put("/platform/organizations/:organizationId/products", requireAuth, async (req: AuthenticatedRequest, res) => {
  const org = uuid.safeParse(req.params.organizationId);
  const body = setProductsSchema.safeParse(req.body);
  if (!org.success || !body.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  try { res.json({ products: await setOrganizationProducts(req.auth!.userId, org.data, body.data.care, body.data.network, body.data.reason) }); } catch (e) { handle(e, res); }
});
router.post("/platform/organizations/:organizationId/features/ACTIVITY_PHOTOS/legal-hold-check", requireAuth, async (req: AuthenticatedRequest, res) => {
  const org = uuid.safeParse(req.params.organizationId);
  if (!org.success) return void res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  try { res.json(await checkActivityPhotosLegalHolds(req.auth!.userId, org.data)); } catch (e) { handle(e, res); }
});
const designateSchema = z.object({ membershipId: uuid, reason: z.string().trim().min(3).max(300) });
router.get("/platform/organizations/:organizationId/billing-admins", requireAuth, async (req: AuthenticatedRequest, res) => {
  const org = uuid.safeParse(req.params.organizationId);
  if (!org.success) return void res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
  try { res.json(await listBillingAdmins(req.auth!.userId, org.data)); } catch (e) { handle(e, res); }
});
router.post("/platform/organizations/:organizationId/billing-manager", requireAuth, async (req: AuthenticatedRequest, res) => {
  const org = uuid.safeParse(req.params.organizationId);
  const body = designateSchema.safeParse(req.body);
  if (!org.success || !body.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  try { res.json({ designation: await designateBillingManager(req.auth!.userId, org.data, body.data.membershipId, body.data.reason) }); } catch (e) { handle(e, res); }
});
export default router;
