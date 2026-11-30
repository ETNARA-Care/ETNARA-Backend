import { sql } from "kysely";
import { recipientStaffSql } from "../../security/roleGuards.js";
import { z } from "zod";
import { withTenantContext } from "../../context/tenantContext.js";
import { InvalidTenantContextError, MembershipNotActiveError } from "../../context/errors.js";

export class WorkerNotLinkedError extends Error {
  constructor() {
    super("USER_HAS_NO_WORKER_PROFILE");
    this.name = "WorkerNotLinkedError";
  }
}
export class RecipientNotFoundError extends Error {
  constructor() {
    super("RECIPIENT_NOT_FOUND");
    this.name = "RecipientNotFoundError";
  }
}
/** 185 (hogares con HOGAR_PONCHES): reportar un incidente exige la sesión de asistencia abierta. */
export class IncidentSessionRequiredError extends Error {
  constructor() {
    super("ATTENDANCE_SESSION_REQUIRED");
    this.name = "IncidentSessionRequiredError";
  }
}

export class IncidentNotFoundError extends Error {
  constructor() {
    super("INCIDENT_NOT_FOUND");
    this.name = "IncidentNotFoundError";
  }
}
export class ObservationNotFoundError extends Error {
  constructor() {
    super("OBSERVATION_NOT_FOUND");
    this.name = "ObservationNotFoundError";
  }
}
export class ObservationAlreadyEscalatedError extends Error {
  constructor() {
    super("OBSERVATION_ALREADY_ESCALATED");
    this.name = "ObservationAlreadyEscalatedError";
  }
}
export class NotOrgManagerError extends Error {
  constructor() {
    super("REQUIRES_ORG_MANAGER");
    this.name = "NotOrgManagerError";
  }
}
export class InvalidStatusTransitionError extends Error {
  constructor() {
    super("INVALID_STATUS_TRANSITION");
    this.name = "InvalidStatusTransitionError";
  }
}
export class InvalidFileForAttachmentError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "InvalidFileForAttachmentError";
  }
}
export class AssigneeNotInOrgError extends Error {
  constructor() {
    super("ASSIGNEE_NOT_IN_ORGANIZATION");
    this.name = "AssigneeNotInOrgError";
  }
}
/**
 * See the identical guard in observations.service.ts for the full
 * rationale: migration 038 grants Family row-level SELECT access to
 * incidents for recipients they're authorized for, so the raw
 * listIncidents/getIncident endpoints -- confirmed via live testing to
 * leak actions_taken/resolution/assigned_to_user_id otherwise -- must
 * reject Family-only callers and point them at listFamilyIncidents.
 */
export class FamilyMustUseFamilyEndpointError extends Error {
  constructor() {
    super("FAMILY_MUST_USE_FAMILY_SAFE_ENDPOINT");
    this.name = "FamilyMustUseFamilyEndpointError";
  }
}

const uuidSchema = z.string().uuid();
function assertUuid(value: string, label: string): void {
  if (!uuidSchema.safeParse(value).success) {
    throw new InvalidTenantContextError(`${label} must be a valid UUID, received: ${JSON.stringify(value)}`);
  }
}

async function assertStaffCaller(trx: unknown): Promise<void> {
  const check = await sql<{ is_staff: boolean }>`
    SELECT (
      app_is_org_manager()
      OR EXISTS (
        SELECT 1 FROM workers w
        JOIN organization_worker_memberships owm ON owm.worker_id = w.id AND owm.status = 'active'
        WHERE w.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
          AND owm.organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
      )
    ) as is_staff
  `.execute(trx as never);
  if (!check.rows[0]?.is_staff) throw new FamilyMustUseFamilyEndpointError();
}

// severity is `text NOT NULL` in the real schema -- deliberately NOT an
// enum (unlike observation_category_enum). No app-level enum is invented
// here either; only a non-empty, length-bounded string is required.
export const createIncidentSchema = z.object({
  careRecipientId: z.string().uuid(),
  severity: z.string().trim().min(1).max(50),
  description: z.string().trim().min(1).max(4000),
  actionsTaken: z.string().trim().max(4000).optional(),
  escalatedFromObservationId: z.string().uuid().optional(),
});
export type CreateIncidentInput = z.infer<typeof createIncidentSchema>;

export const escalateObservationSchema = z.object({
  severity: z.string().trim().min(1).max(50),
  description: z.string().trim().min(1).max(4000),
  actionsTaken: z.string().trim().max(4000).optional(),
});
export type EscalateObservationInput = z.infer<typeof escalateObservationSchema>;

interface IncidentRow {
  id: string;
  organization_id: string;
  care_recipient_id: string;
  organization_worker_membership_id: string;
  escalated_from_observation_id: string | null;
  severity: string;
  description: string;
  actions_taken: string | null;
  assigned_to_user_id: string | null;
  resolution: string | null;
  status: string;
  created_at: string;
  resolved_by_user_id: string | null;
  resolved_at: string | null;
}

async function resolveWorkerForUser(trx: unknown, userId: string): Promise<string> {
  const result = await sql<{ id: string }>`SELECT id FROM workers WHERE user_id = ${userId} LIMIT 1`.execute(
    trx as never
  );
  if (!result.rows[0]) throw new WorkerNotLinkedError();
  return result.rows[0].id;
}

async function resolveMembership(trx: unknown, workerId: string, organizationId: string) {
  const result = await sql<{ id: string; status: string }>`
    SELECT id, status FROM organization_worker_memberships
    WHERE worker_id = ${workerId} AND organization_id = ${organizationId}
    LIMIT 1
  `.execute(trx as never);
  return result.rows[0] ?? null;
}

/**
 * Notifies every org admin/supervisor (always -- incidents are always
 * relevant to Administration) and every family member who is currently
 * authorized for this recipient AND opted in (can_receive_notifications)
 * (incidents are relevant to Family too, per the family-safe incident view
 * added alongside this). RLS (notifications_insert, migration 038)
 * independently re-verifies every target user is authorized for this same
 * care_recipient_id before allowing any of these inserts.
 */
async function notifyIncidentCreated(
  trx: unknown,
  organizationId: string,
  careRecipientId: string,
  incidentId: string
): Promise<void> {
  await sql`
    INSERT INTO notifications (user_id, organization_id, notification_type, related_entity_type, related_entity_id, care_recipient_id, channel, status, sent_at)
    SELECT om.user_id, ${organizationId}, 'NEW_INCIDENT', 'incident', ${incidentId}, ${careRecipientId}, 'in_app', 'sent', now()
    FROM organization_memberships om
    JOIN user_roles ur ON ur.organization_membership_id = om.id
    JOIN roles r ON r.id = ur.role_id AND r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')
    WHERE om.organization_id = ${organizationId} AND om.status = 'active'
  `.execute(trx as never);

  await sql`
    INSERT INTO notifications (user_id, organization_id, notification_type, related_entity_type, related_entity_id, care_recipient_id, channel, status, sent_at)
    SELECT fr.user_id, ${organizationId}, 'NEW_INCIDENT', 'incident', ${incidentId}, ${careRecipientId}, 'in_app', 'sent', now()
    FROM family_relationships fr
    WHERE fr.care_recipient_id = ${careRecipientId}
      AND fr.organization_id = ${organizationId}
      AND fr.status = 'active'
      AND fr.can_receive_notifications = true
      AND EXISTS (
        SELECT 1 FROM user_roles ur
        JOIN organization_memberships om ON ur.organization_membership_id = om.id
        JOIN roles r ON ur.role_id = r.id
        WHERE om.user_id = fr.user_id AND om.organization_id = ${organizationId}
          AND om.status = 'active' AND r.code = 'FAMILY'
      )
  `.execute(trx as never);
}

async function assertOrgManager(trx: unknown): Promise<void> {
  const check = await sql<{ exists: boolean }>`SELECT app_is_org_manager() as exists`.execute(trx as never);
  if (!check.rows[0]?.exists) throw new NotOrgManagerError();
}

export async function createIncident(
  userId: string,
  organizationId: string,
  input: CreateIncidentInput
): Promise<IncidentRow> {
  // Defense in depth: never trust that the route layer's Zod parse was the
  // only thing standing between empty required fields and the database --
  // re-check here too, matching every other check in this function.
  if (!input.severity || input.severity.trim().length === 0) {
    const err = new Error("SEVERITY_REQUIRED");
    err.name = "InvalidPayloadError";
    throw err;
  }
  if (!input.description || input.description.trim().length === 0) {
    const err = new Error("DESCRIPTION_REQUIRED");
    err.name = "InvalidPayloadError";
    throw err;
  }
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const workerId = await resolveWorkerForUser(trx, userId);
    const membership = await resolveMembership(trx, workerId, organizationId);
    if (!membership) throw new RecipientNotFoundError();
    if (membership.status !== "active") throw new MembershipNotActiveError("Membership not active");

    // 185: en un hogar, explicar el rechazo (sin asignación vigente, o con HOGAR_PONCHES sin la sesión abierta). El
    // permiso lo sigue decidiendo la RLS de incidents.
    const residential = (await sql<{ residential: boolean }>`
      SELECT organization_type = 'RESIDENTIAL_CARE_HOME' AS residential FROM organizations WHERE id = ${organizationId}
    `.execute(trx)).rows[0]?.residential === true;
    if (residential) {
      const access = (await sql<{ access: string }>`SELECT public.app_residential_incident_access(${input.careRecipientId}::uuid) AS access`.execute(trx)).rows[0]?.access;
      if (access === "session_required") throw new IncidentSessionRequiredError();
      if (access !== "ok") throw new RecipientNotFoundError();
    }

    const recipientRow = await sql<{ id: string }>`
      SELECT id FROM care_recipients WHERE id = ${input.careRecipientId} AND organization_id = ${organizationId}
        AND ${recipientStaffSql(sql`care_recipients.id`)}
      LIMIT 1
    `.execute(trx);
    // A caregiver reports incidents only for people they are assigned to (RLS WITH CHECK says the same).
    if (!recipientRow.rows[0]) throw new RecipientNotFoundError();

    if (input.escalatedFromObservationId) {
      const obs = await sql<{ id: string; status: string; care_recipient_id: string }>`
        SELECT id, status, care_recipient_id FROM observations
        WHERE id = ${input.escalatedFromObservationId} AND organization_id = ${organizationId}
        LIMIT 1
      `.execute(trx);
      if (!obs.rows[0] || obs.rows[0].care_recipient_id !== input.careRecipientId) throw new ObservationNotFoundError();
      if (obs.rows[0].status === "escalated") throw new ObservationAlreadyEscalatedError();
    }

    const result = await sql<IncidentRow>`
      INSERT INTO incidents (
        organization_id, care_recipient_id, organization_worker_membership_id,
        escalated_from_observation_id, severity, description, actions_taken
      ) VALUES (
        ${organizationId}, ${input.careRecipientId}, ${membership.id},
        ${input.escalatedFromObservationId ?? null}, ${input.severity}, ${input.description}, ${input.actionsTaken ?? null}
      )
      RETURNING id, organization_id, care_recipient_id, organization_worker_membership_id,
                escalated_from_observation_id, severity, description, actions_taken,
                assigned_to_user_id, resolution, status, created_at, resolved_by_user_id, resolved_at
    `.execute(trx);

    if (input.escalatedFromObservationId) {
      await sql`UPDATE observations SET status = 'escalated' WHERE id = ${input.escalatedFromObservationId} AND organization_id = ${organizationId}`.execute(
        trx
      );
    }

    if (residential) {
      // 185: en un hogar, los avisos los crea una función que comprueba la asignación. Un fallo del aviso nunca hace
      // perder el incidente: punto de guardado y se registra el error.
      await sql`SAVEPOINT incident_notify`.execute(trx);
      try {
        await sql`SELECT public.app_residential_notify_incident(${result.rows[0].id}::uuid)`.execute(trx);
        await sql`RELEASE SAVEPOINT incident_notify`.execute(trx);
      } catch (notifyError) {
        await sql`ROLLBACK TO SAVEPOINT incident_notify`.execute(trx);
        console.error(JSON.stringify({ event: "INCIDENT_NOTIFY_FAILED", incidentId: result.rows[0].id, error: (notifyError as Error).message }));
      }
    } else {
      await notifyIncidentCreated(trx, organizationId, input.careRecipientId, result.rows[0].id);
    }

    return result.rows[0];
  });
}

/**
 * A dedicated escalation action. DESIGN NOTE (corrected after real
 * testing): escalation is a supervisory judgment call, not a caregiving
 * act -- the manager reviewing and escalating an observation may have NO
 * worker profile at all (org admins commonly don't). This requires
 * org-manager authority instead of resolving the CALLER's own worker
 * identity. The resulting incident is attributed to the ORIGINAL
 * observation's organization_worker_membership_id (whoever actually
 * observed and documented it) -- preserving accurate provenance rather
 * than crediting the escalating manager as if they had witnessed it.
 */
export async function escalateObservationToIncident(
  userId: string,
  organizationId: string,
  observationId: string,
  input: EscalateObservationInput
): Promise<IncidentRow> {
  assertUuid(observationId, "observationId");
  if (!input.severity || input.severity.trim().length === 0) {
    const err = new Error("SEVERITY_REQUIRED");
    err.name = "InvalidPayloadError";
    throw err;
  }
  if (!input.description || input.description.trim().length === 0) {
    const err = new Error("DESCRIPTION_REQUIRED");
    err.name = "InvalidPayloadError";
    throw err;
  }
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertOrgManager(trx);

    const obs = await sql<{ id: string; status: string; care_recipient_id: string; organization_worker_membership_id: string }>`
      SELECT id, status, care_recipient_id, organization_worker_membership_id FROM observations
      WHERE id = ${observationId} AND organization_id = ${organizationId} LIMIT 1
    `.execute(trx);
    if (!obs.rows[0]) throw new ObservationNotFoundError();
    if (obs.rows[0].status === "escalated") throw new ObservationAlreadyEscalatedError();

    const result = await sql<IncidentRow>`
      INSERT INTO incidents (
        organization_id, care_recipient_id, organization_worker_membership_id,
        escalated_from_observation_id, severity, description, actions_taken
      ) VALUES (
        ${organizationId}, ${obs.rows[0].care_recipient_id}, ${obs.rows[0].organization_worker_membership_id},
        ${observationId}, ${input.severity}, ${input.description}, ${input.actionsTaken ?? null}
      )
      RETURNING id, organization_id, care_recipient_id, organization_worker_membership_id,
                escalated_from_observation_id, severity, description, actions_taken,
                assigned_to_user_id, resolution, status, created_at, resolved_by_user_id, resolved_at
    `.execute(trx);

    await sql`UPDATE observations SET status = 'escalated' WHERE id = ${observationId} AND organization_id = ${organizationId}`.execute(
      trx
    );

    await notifyIncidentCreated(trx, organizationId, obs.rows[0].care_recipient_id, result.rows[0].id);

    return result.rows[0];
  });
}

export interface ListIncidentsFilter {
  careRecipientId?: string;
  status?: string;
}

export async function listIncidents(userId: string, organizationId: string, filter: ListIncidentsFilter = {}) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertStaffCaller(trx);
    const conditions = [sql`organization_id = ${organizationId}`, recipientStaffSql(sql`incidents.care_recipient_id`)];
    if (filter.careRecipientId) conditions.push(sql`care_recipient_id = ${filter.careRecipientId}`);
    if (filter.status) conditions.push(sql`status = ${filter.status}`);
    const result = await sql<IncidentRow>`
      SELECT id, organization_id, care_recipient_id, organization_worker_membership_id,
             escalated_from_observation_id, severity, description, actions_taken,
             assigned_to_user_id, resolution, status, created_at, resolved_by_user_id, resolved_at
      FROM incidents
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY created_at DESC
    `.execute(trx);
    return result.rows;
  });
}

export interface FamilyIncidentItem {
  id: string;
  careRecipientId: string;
  severity: string;
  description: string;
  status: string;
  createdAt: string;
}

/**
 * Family-safe view: severity + description ("what happened") + status +
 * timestamp only. Deliberately never returns actions_taken, resolution, or
 * assigned_to_user_id -- those are internal/administrative fields (who is
 * handling it, internal remediation notes) that don't belong to Family per
 * the approved scope ("no expongas información que no corresponda al rol
 * familiar"). RLS (incidents_family_read, migration 038) grants row-level
 * access; this function additionally narrows the columns returned.
 */
export async function listFamilyIncidents(
  userId: string,
  organizationId: string,
  careRecipientId: string
): Promise<FamilyIncidentItem[]> {
  assertUuid(careRecipientId, "careRecipientId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const relationship = await sql<{ id: string }>`
      SELECT id FROM family_relationships
      WHERE user_id = ${userId} AND organization_id = ${organizationId}
        AND care_recipient_id = ${careRecipientId} AND status = 'active'
        AND EXISTS (
          SELECT 1 FROM user_roles ur
          JOIN organization_memberships om ON om.id = ur.organization_membership_id
          JOIN roles r ON r.id = ur.role_id
          WHERE om.user_id = ${userId} AND om.organization_id = ${organizationId}
            AND om.status = 'active' AND r.code = 'FAMILY'
        )
      LIMIT 1
    `.execute(trx);
    if (!relationship.rows[0]) throw new RecipientNotFoundError();

    const result = await sql<{
      id: string;
      care_recipient_id: string;
      severity: string;
      description: string;
      status: string;
      created_at: string;
    }>`
      SELECT id, care_recipient_id, severity, description, status, created_at
      FROM incidents
      WHERE organization_id = ${organizationId} AND care_recipient_id = ${careRecipientId}
      ORDER BY created_at DESC
    `.execute(trx);
    return result.rows.map((r) => ({
      id: r.id,
      careRecipientId: r.care_recipient_id,
      severity: r.severity,
      description: r.description,
      status: r.status,
      createdAt: r.created_at,
    }));
  });
}

export async function getIncident(userId: string, organizationId: string, incidentId: string) {
  assertUuid(incidentId, "incidentId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertStaffCaller(trx);
    const result = await sql<IncidentRow>`
      SELECT id, organization_id, care_recipient_id, organization_worker_membership_id,
             escalated_from_observation_id, severity, description, actions_taken,
             assigned_to_user_id, resolution, status, created_at, resolved_by_user_id, resolved_at
      FROM incidents WHERE id = ${incidentId} AND organization_id = ${organizationId}
        AND ${recipientStaffSql(sql`incidents.care_recipient_id`)}
      LIMIT 1
    `.execute(trx);
    if (!result.rows[0]) throw new IncidentNotFoundError();
    return result.rows[0];
  });
}

const VALID_TRANSITIONS: Record<string, string[]> = {
  open: ["in_progress", "resolved"],
  in_progress: ["resolved"],
  resolved: [],
};

/**
 * 154: a resolution rule enforced by the database (app_incident_guard). The code is returned
 * to the portal so it can say exactly what is missing; nothing is hidden or closed silently.
 */
export class IncidentRuleError extends Error {
  constructor(public readonly code: string, public readonly status: number) {
    super(code);
    this.name = "IncidentRuleError";
  }
}
const INCIDENT_RULE_STATUS: Record<string, number> = {
  INCIDENT_SERIOUS_CLOSER_REQUIRED: 403,
  INCIDENT_STATUS_FORBIDDEN: 403,
  INCIDENT_SERIOUS_FOLLOW_UP_REQUIRED: 409,
  INCIDENT_RESOLUTION_TOO_SHORT: 400,
  INCIDENT_RESOLVED_IS_FINAL: 409,
  INCIDENT_STATUS_TRANSITION_INVALID: 409,
  INCIDENT_RECORD_IMMUTABLE: 409,
  INCIDENT_RESOLUTION_UNATTRIBUTED: 409,
};
function incidentRuleError(error: unknown): IncidentRuleError | null {
  const code = /INCIDENT_[A-Z_]+/.exec((error as { message?: string })?.message ?? "")?.[0];
  return code && INCIDENT_RULE_STATUS[code] ? new IncidentRuleError(code, INCIDENT_RULE_STATUS[code]) : null;
}

/** What the current manager needs to know before resolving (shown in the portal). */
export interface IncidentResolutionRules {
  serious: boolean;
  canManage: boolean;
  canCloseSerious: boolean;
  hasDocumentedFollowUp: boolean;
  minResolutionLength: number;
  resolvedByEmail: string | null;
}

async function resolutionRules(trx: unknown, incidentId: string, resolvedBy: string | null): Promise<IncidentResolutionRules> {
  const r = (await sql<{ serious: boolean; manage: boolean; close: boolean; follow: boolean; email: string | null }>`
    SELECT app_incident_is_serious(i.severity) AS serious, app_is_org_manager() AS manage,
           app_can_close_serious_incidents() AS close, app_incident_has_documented_follow_up(i.id) AS follow,
           (SELECT u.email FROM users u WHERE u.id = ${resolvedBy}) AS email
    FROM incidents i WHERE i.id = ${incidentId}
  `.execute(trx as never)).rows[0];
  return {
    serious: Boolean(r?.serious), canManage: Boolean(r?.manage), canCloseSerious: Boolean(r?.close),
    hasDocumentedFollowUp: Boolean(r?.follow), minResolutionLength: r?.serious ? 30 : 10,
    resolvedByEmail: r?.email ?? null,
  };
}

/** GET /incidents/:id/resolution-rules — managers only (caregivers never resolve). */
export async function getIncidentResolutionRules(userId: string, organizationId: string, incidentId: string) {
  assertUuid(incidentId, "incidentId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertOrgManager(trx);
    const row = (await sql<{ resolved_by_user_id: string | null }>`
      SELECT resolved_by_user_id FROM incidents WHERE id = ${incidentId} AND organization_id = ${organizationId} LIMIT 1
    `.execute(trx)).rows[0];
    if (!row) throw new IncidentNotFoundError();
    return resolutionRules(trx, incidentId, row.resolved_by_user_id);
  });
}

/**
 * Status transitions (workflow/supervision) require org-manager authority
 * -- the same principle as observations' review action. Incidents are
 * never deleted (schema comment: "part of the permanent historical
 * record"); this only ever moves status forward, never invents a delete
 * or archive path the schema doesn't have.
 *
 * 154: resolving records who and when (resolved_by_user_id / resolved_at), appends the
 * resolution to the follow-up log, and the database writes audit_log. Serious incidents need
 * documented follow-up, a substantive resolution and a closer the agency authorized.
 */
export async function updateIncidentStatus(
  userId: string,
  organizationId: string,
  incidentId: string,
  newStatus: "in_progress" | "resolved",
  resolution?: string
): Promise<IncidentRow> {
  assertUuid(incidentId, "incidentId");
  const text = resolution?.trim();
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertOrgManager(trx);
    const current = await sql<{ status: string }>`
      SELECT status FROM incidents WHERE id = ${incidentId} AND organization_id = ${organizationId} LIMIT 1
    `.execute(trx);
    if (!current.rows[0]) throw new IncidentNotFoundError();
    if (!VALID_TRANSITIONS[current.rows[0].status]?.includes(newStatus)) {
      throw new InvalidStatusTransitionError();
    }
    if (newStatus === "resolved" && !text) {
      throw new InvalidStatusTransitionError();
    }

    const resolving = newStatus === "resolved";
    const result = await sql<IncidentRow>`
      UPDATE incidents
      SET status = ${newStatus},
          resolution = ${resolving ? text! : null},
          resolved_by_user_id = ${resolving ? userId : null},
          resolved_at = ${resolving ? sql`now()` : null}
      WHERE id = ${incidentId} AND organization_id = ${organizationId}
      RETURNING id, organization_id, care_recipient_id, organization_worker_membership_id,
                escalated_from_observation_id, severity, description, actions_taken,
                assigned_to_user_id, resolution, status, created_at, resolved_by_user_id, resolved_at
    `.execute(trx).catch((error: unknown) => {
      throw incidentRuleError(error) ?? error;
    });
    if (resolving) {
      await sql`
        INSERT INTO incident_timeline_entries (organization_id, incident_id, entry_text, created_by_user_id)
        VALUES (${organizationId}, ${incidentId}, ${`Incidente resuelto. ${text}`}, ${userId})
      `.execute(trx);
    }
    return result.rows[0];
  });
}

// --- Who may close serious incidents (154, same pattern as shift_report_reviewers in 126) ---

export class IncidentCloserError extends Error {
  constructor(public readonly code: string, public readonly status: number) {
    super(code);
    this.name = "IncidentCloserError";
  }
}
export const incidentCloserGrantSchema = z.object({ membershipId: z.string().uuid() });

async function assertOrgAdmin(trx: unknown): Promise<void> {
  const r = await sql<{ ok: boolean }>`SELECT app_is_org_admin() AS ok`.execute(trx as never);
  if (!r.rows[0]?.ok) throw new IncidentCloserError("REQUIRES_ORGANIZATION_ADMIN", 403);
}

/** GET /incident-closers: the agency's active supervisors and whether each is authorized (admins only). */
export async function listIncidentClosers(userId: string, organizationId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertOrgAdmin(trx);
    const rows = (await sql<{ membership_id: string; email: string; grant_id: string | null; granted_at: string | null; granted_by_email: string | null }>`
      SELECT om.id AS membership_id, u.email, g.id AS grant_id, g.granted_at, gu.email AS granted_by_email
      FROM organization_memberships om
      JOIN users u ON u.id = om.user_id
      JOIN user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
      JOIN roles r ON r.id = ur.role_id AND r.code = 'SUPERVISOR'
      LEFT JOIN incident_closure_authorizers g ON g.organization_membership_id = om.id AND g.organization_id = om.organization_id AND g.revoked_at IS NULL
      LEFT JOIN users gu ON gu.id = g.granted_by_user_id
      WHERE om.organization_id = ${organizationId} AND om.status = 'active'
      ORDER BY u.email
    `.execute(trx)).rows;
    return {
      supervisors: rows.map((r) => ({
        membershipId: r.membership_id, email: r.email, authorized: Boolean(r.grant_id),
        grantedAt: r.granted_at ? new Date(r.granted_at).toISOString() : null, grantedBy: r.granted_by_email,
      })),
    };
  });
}

/** POST /incident-closers: an admin authorizes one of the agency's supervisors. Idempotent. */
export async function grantIncidentCloser(userId: string, organizationId: string, input: z.infer<typeof incidentCloserGrantSchema>) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertOrgAdmin(trx);
    const supervisor = await sql`
      SELECT 1 FROM organization_memberships om
      JOIN user_roles ur ON ur.organization_membership_id = om.id AND ur.organization_id = om.organization_id
      JOIN roles ro ON ro.id = ur.role_id AND ro.code = 'SUPERVISOR'
      WHERE om.id = ${input.membershipId} AND om.organization_id = ${organizationId} AND om.status = 'active'
    `.execute(trx);
    if (!supervisor.rows[0]) throw new IncidentCloserError("NOT_AN_ACTIVE_SUPERVISOR", 409);
    await sql`
      INSERT INTO incident_closure_authorizers (organization_id, organization_membership_id, granted_by_user_id)
      VALUES (${organizationId}, ${input.membershipId}, ${userId})
      ON CONFLICT (organization_membership_id) WHERE revoked_at IS NULL DO NOTHING
    `.execute(trx);
    return { membershipId: input.membershipId, authorized: true };
  });
}

/** POST /incident-closers/:membershipId/revoke: the grant is kept with who and when it was revoked. */
export async function revokeIncidentCloser(userId: string, organizationId: string, membershipId: string) {
  assertUuid(membershipId, "membershipId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertOrgAdmin(trx);
    await sql`
      UPDATE incident_closure_authorizers SET revoked_at = now(), revoked_by_user_id = ${userId}
      WHERE organization_id = ${organizationId} AND organization_membership_id = ${membershipId} AND revoked_at IS NULL
    `.execute(trx);
    return { membershipId, authorized: false };
  });
}

export async function assignIncident(
  userId: string,
  organizationId: string,
  incidentId: string,
  assignedToUserId: string
): Promise<IncidentRow> {
  assertUuid(incidentId, "incidentId");
  assertUuid(assignedToUserId, "assignedToUserId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertOrgManager(trx);
    const incidentRow = await sql<{ id: string }>`
      SELECT id FROM incidents WHERE id = ${incidentId} AND organization_id = ${organizationId}
        AND ${recipientStaffSql(sql`incidents.care_recipient_id`)}
      LIMIT 1
    `.execute(trx);
    // Managers, or a caregiver currently assigned to the person (same rule as RLS).
    if (!incidentRow.rows[0]) throw new IncidentNotFoundError();

    const assigneeRow = await sql<{ id: string }>`
      SELECT om.id FROM organization_memberships om
      WHERE om.user_id = ${assignedToUserId} AND om.organization_id = ${organizationId} AND om.status = 'active'
      LIMIT 1
    `.execute(trx);
    if (!assigneeRow.rows[0]) throw new AssigneeNotInOrgError();

    const result = await sql<IncidentRow>`
      UPDATE incidents SET assigned_to_user_id = ${assignedToUserId}
      WHERE id = ${incidentId} AND organization_id = ${organizationId}
      RETURNING id, organization_id, care_recipient_id, organization_worker_membership_id,
                escalated_from_observation_id, severity, description, actions_taken,
                assigned_to_user_id, resolution, status, created_at, resolved_by_user_id, resolved_at
    `.execute(trx).catch((error: unknown) => {
      // 154: a resolved incident is final (database guard) -> 409, never a 500.
      throw incidentRuleError(error) ?? error;
    });
    return result.rows[0];
  });
}

export const addTimelineEntrySchema = z.object({
  entryText: z.string().trim().min(1).max(4000),
});
export type AddTimelineEntryInput = z.infer<typeof addTimelineEntrySchema>;

interface TimelineEntryRow {
  id: string;
  organization_id: string;
  incident_id: string;
  entry_text: string;
  created_by_user_id: string | null;
  occurred_at: string;
}

export async function addTimelineEntry(
  userId: string,
  organizationId: string,
  incidentId: string,
  input: AddTimelineEntryInput
): Promise<TimelineEntryRow> {
  assertUuid(incidentId, "incidentId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const incidentRow = await sql<{ id: string }>`
      SELECT id FROM incidents WHERE id = ${incidentId} AND organization_id = ${organizationId}
        AND ${recipientStaffSql(sql`incidents.care_recipient_id`)}
      LIMIT 1
    `.execute(trx);
    // Managers, or a caregiver currently assigned to the person (same rule as RLS).
    if (!incidentRow.rows[0]) throw new IncidentNotFoundError();

    const result = await sql<TimelineEntryRow>`
      INSERT INTO incident_timeline_entries (organization_id, incident_id, entry_text, created_by_user_id)
      VALUES (${organizationId}, ${incidentId}, ${input.entryText}, ${userId})
      RETURNING id, organization_id, incident_id, entry_text, created_by_user_id, occurred_at
    `.execute(trx);
    return result.rows[0];
  });
}

export async function listTimelineEntries(userId: string, organizationId: string, incidentId: string) {
  assertUuid(incidentId, "incidentId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const incidentRow = await sql<{ id: string }>`
      SELECT id FROM incidents WHERE id = ${incidentId} AND organization_id = ${organizationId}
        AND ${recipientStaffSql(sql`incidents.care_recipient_id`)}
      LIMIT 1
    `.execute(trx);
    // Managers, or a caregiver currently assigned to the person (same rule as RLS).
    if (!incidentRow.rows[0]) throw new IncidentNotFoundError();

    const result = await sql<TimelineEntryRow>`
      SELECT id, organization_id, incident_id, entry_text, created_by_user_id, occurred_at
      FROM incident_timeline_entries WHERE incident_id = ${incidentId} AND organization_id = ${organizationId}
      ORDER BY occurred_at
    `.execute(trx);
    return result.rows;
  });
}

export const addAttachmentSchema = z.object({
  storedFileId: z.string().uuid(),
});
export type AddAttachmentInput = z.infer<typeof addAttachmentSchema>;

export async function addIncidentAttachment(
  userId: string,
  organizationId: string,
  incidentId: string,
  input: AddAttachmentInput
) {
  assertUuid(incidentId, "incidentId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const incidentRow = await sql<{ id: string }>`
      SELECT id FROM incidents WHERE id = ${incidentId} AND organization_id = ${organizationId}
        AND ${recipientStaffSql(sql`incidents.care_recipient_id`)}
      LIMIT 1
    `.execute(trx);
    // Managers, or a caregiver currently assigned to the person (same rule as RLS).
    if (!incidentRow.rows[0]) throw new IncidentNotFoundError();

    const fileCheck = await sql<{ id: string; scope_type: string; organization_id: string | null }>`
      SELECT id, scope_type, organization_id FROM stored_files WHERE id = ${input.storedFileId} LIMIT 1
    `.execute(trx);
    const file = fileCheck.rows[0];
    if (!file) throw new InvalidFileForAttachmentError("FILE_NOT_FOUND");
    if (file.scope_type !== "ORGANIZATION_OPERATIONAL") {
      throw new InvalidFileForAttachmentError("FILE_MUST_BE_ORGANIZATION_OPERATIONAL");
    }
    if (file.organization_id !== organizationId) {
      throw new InvalidFileForAttachmentError("FILE_OWNER_MISMATCH");
    }

    const result = await sql<{ id: string; organization_id: string; incident_id: string; file_id: string; created_at: string }>`
      INSERT INTO incident_attachments (organization_id, incident_id, file_id)
      VALUES (${organizationId}, ${incidentId}, ${input.storedFileId})
      RETURNING id, organization_id, incident_id, file_id, created_at
    `.execute(trx);
    return result.rows[0];
  });
}

export async function listIncidentAttachments(userId: string, organizationId: string, incidentId: string) {
  assertUuid(incidentId, "incidentId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const incidentRow = await sql<{ id: string }>`
      SELECT id FROM incidents WHERE id = ${incidentId} AND organization_id = ${organizationId}
        AND ${recipientStaffSql(sql`incidents.care_recipient_id`)}
      LIMIT 1
    `.execute(trx);
    // Managers, or a caregiver currently assigned to the person (same rule as RLS).
    if (!incidentRow.rows[0]) throw new IncidentNotFoundError();

    const result = await sql<{ id: string; organization_id: string; incident_id: string; file_id: string; created_at: string }>`
      SELECT id, organization_id, incident_id, file_id, created_at
      FROM incident_attachments WHERE incident_id = ${incidentId} AND organization_id = ${organizationId}
      ORDER BY created_at
    `.execute(trx);
    return result.rows;
  });
}
