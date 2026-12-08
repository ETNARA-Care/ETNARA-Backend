import { sql } from "kysely";
import { z } from "zod";
import { isActivePlatformAdmin, withUserContext, withTenantContext } from "../../context/tenantContext.js";
import { MembershipNotActiveError, InvalidTenantContextError } from "../../context/errors.js";

export class InvalidOrganizationIdError extends Error {
  constructor() {
    super("INVALID_ORGANIZATION_ID");
    this.name = "InvalidOrganizationIdError";
  }
}
export class OrganizationAccessDeniedError extends Error {
  constructor() {
    super("ORGANIZATION_ACCESS_DENIED");
    this.name = "OrganizationAccessDeniedError";
  }
}

export interface MeResult {
  user: { id: string; email: string | null; phone: string | null };
  platformAdmin: boolean;
  organizations: Array<{
    id: string;
    name: string;
    type: string;
    membershipStatus: string;
    roles: string[];
    /** Pilot features enabled for this agency (108, 115, 118): "SMARTMATCH", "EN_CAMINO", "ACTIVITY_PHOTOS", "FINANZAS". */
    features: string[];
    /** 197: productos de ETNARA que tiene la organización ("CARE", "NETWORK"); ETNARA Central los controla por separado. */
    products: Array<"CARE" | "NETWORK">;
  }>;
}

/**
 * GET /me's underlying query. Runs entirely inside withUserContext -- NOT
 * withTenantContext, because listing "every org I belong to" is precisely
 * the operation that cannot be scoped to a single organization_id in
 * advance. Relies on the auth-bootstrap self-lookup RLS policies.
 */
export async function getMe(userId: string): Promise<MeResult> {
  const platformAdmin = await isActivePlatformAdmin(userId);
  return withUserContext(userId, async (trx) => {
    const userRows = await sql<{ id: string; email: string | null; phone: string | null }>`
      SELECT id, email, phone FROM users WHERE id = ${userId} LIMIT 1
    `.execute(trx);
    const user = userRows.rows[0];

    const rows = await sql<{
      organization_id: string;
      name: string;
      organization_type: string;
      membership_status: string;
      role_code: string | null;
      features: string[] | null;
      care_enabled: boolean;
      network_enabled: boolean;
    }>`
      SELECT
        o.id AS organization_id,
        o.name,
        o.organization_type,
        om.status AS membership_status,
        r.code AS role_code,
        app_my_org_features(o.id) AS features,
        o.care_enabled,
        o.network_enabled
      FROM organization_memberships om
      JOIN organizations o ON o.id = om.organization_id
      LEFT JOIN user_roles ur ON ur.organization_membership_id = om.id
      LEFT JOIN roles r ON r.id = ur.role_id
      WHERE om.user_id = ${userId} AND om.status = 'active'
        AND o.status IN ('active', 'trial') AND o.archived_at IS NULL
        -- 197: sin Care, la organización solo existe para su administración (Network); personal y familia no la ven.
        AND (o.care_enabled OR r.code = 'ORGANIZATION_ADMIN')
        AND (
          r.code IS NULL
          OR r.code NOT IN ('WORKER', 'FAMILY')
          OR (r.code = 'WORKER' AND app_self_has_active_worker_access(${userId}, om.organization_id))
          OR (r.code = 'FAMILY' AND app_self_has_active_family_access(${userId}, om.organization_id))
        )
      ORDER BY o.name
    `.execute(trx);

    const byOrg = new Map<string, MeResult["organizations"][number]>();
    for (const row of rows.rows) {
      if (!byOrg.has(row.organization_id)) {
        byOrg.set(row.organization_id, {
          id: row.organization_id,
          name: row.name,
          type: row.organization_type,
          membershipStatus: row.membership_status,
          roles: [],
          features: row.features ?? [],
          products: [...(row.care_enabled ? ["CARE" as const] : []), ...(row.network_enabled ? ["NETWORK" as const] : [])],
        });
      }
      if (row.role_code) byOrg.get(row.organization_id)!.roles.push(row.role_code);
    }

    return { user, platformAdmin, organizations: Array.from(byOrg.values()) };
  });
}

export interface MyWorkerProfile {
  workerId: string;
  membershipId: string;
  displayName: string | null;
  internalRole: string;
}

/** Resolves only the authenticated user's active worker identity in one validated tenant. */
export async function getMyWorkerProfile(
  userId: string,
  organizationId: string
): Promise<MyWorkerProfile | null> {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const result = await sql<{
      worker_id: string;
      membership_id: string;
      display_name: string | null;
      internal_role: string;
    }>`
      SELECT w.id AS worker_id, owm.id AS membership_id,
             w.display_name, owm.internal_role
      FROM workers w
      JOIN organization_worker_memberships owm ON owm.worker_id = w.id
      WHERE w.user_id = ${userId}
        AND owm.organization_id = ${organizationId}
        AND owm.status = 'active'
      LIMIT 1
    `.execute(trx);
    const profile = result.rows[0];
    return profile
      ? {
          workerId: profile.worker_id,
          membershipId: profile.membership_id,
          displayName: profile.display_name,
          internalRole: profile.internal_role,
        }
      : null;
  });
}

const uuidSchema = z.string().uuid();

/**
 * Validates that `organizationId` (a CLIENT-REQUESTED selection, never
 * trusted on its own) corresponds to a real, active membership for this
 * user, by delegating to the already-approved withTenantContext() -- which
 * independently re-verifies membership before running anything. This
 * function does not duplicate that check; it reuses it.
 */
export async function validateOrganizationSelection(userId: string, organizationIdRaw: string) {
  const parsedOrgId = uuidSchema.safeParse(organizationIdRaw);
  if (!parsedOrgId.success) {
    // Rejected BEFORE any SQL touches a tenant-owned table.
    throw new InvalidOrganizationIdError();
  }
  const organizationId = parsedOrgId.data;

  try {
    return await withTenantContext({ userId, organizationId, product: "ANY" }, async (trx) => {
      const result = await sql<{ id: string; name: string; organization_type: string; care_enabled: boolean }>`
        SELECT id, name, organization_type, care_enabled FROM organizations WHERE id = ${organizationId} LIMIT 1
      `.execute(trx);
      const row = result.rows[0];
      // 197: igual que /me — sin Care, solo la administración puede elegir la organización (sesiones existentes incluidas).
      if (row && !row.care_enabled) {
        const admin = await sql<{ ok: boolean }>`
          SELECT EXISTS (SELECT 1 FROM organization_memberships om JOIN user_roles ur ON ur.organization_membership_id = om.id
            JOIN roles r ON r.id = ur.role_id
            WHERE om.user_id = ${userId} AND om.organization_id = ${organizationId} AND om.status = 'active' AND r.code = 'ORGANIZATION_ADMIN') AS ok
        `.execute(trx);
        if (!admin.rows[0]?.ok) throw new OrganizationAccessDeniedError();
      }
      return row ? { id: row.id, name: row.name, organization_type: row.organization_type } : row;
    });
  } catch (err) {
    if (err instanceof MembershipNotActiveError) throw new OrganizationAccessDeniedError();
    if (err instanceof InvalidTenantContextError) throw new InvalidOrganizationIdError();
    throw err;
  }
}
