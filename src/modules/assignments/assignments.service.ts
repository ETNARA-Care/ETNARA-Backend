import { sql } from "kysely";
import { canManageShift } from "../../security/roleGuards.js";
import { OrganizationAccessDeniedError } from "../organizationContext/organizationContext.service.js";
import { z } from "zod";
import { withTenantContext } from "../../context/tenantContext.js";
import { InvalidTenantContextError } from "../../context/errors.js";
import { evaluateWorkerEligibilityInTransaction, SELF_DECLARATION_CONFIRMATION_STATUS } from "../eligibility/eligibility.service.js";

type Trx = Parameters<Parameters<typeof withTenantContext>[1]>[0];

export class ShiftNotFoundError extends Error {
  constructor() {
    super("SHIFT_NOT_FOUND");
    this.name = "ShiftNotFoundError";
  }
}
export class MembershipNotInOrgError extends Error {
  constructor() {
    super("MEMBERSHIP_NOT_IN_ORGANIZATION");
    this.name = "MembershipNotInOrgError";
  }
}
export class WorkerNotEligibleError extends Error {
  constructor(status: string) {
    super(`WORKER_NOT_ELIGIBLE_${status.toUpperCase()}`);
    this.name = "WorkerNotEligibleError";
  }
}
/** 161: el independiente tiene requisitos propios faltantes o vencidos; debe confirmar expresamente (auditado). */
export class SelfDeclarationConfirmationRequiredError extends Error {
  constructor(public readonly missing: Array<{ credentialTypeCode: string; reason: string; expiresAt: string | null }>) {
    super("SELF_DECLARATION_CONFIRMATION_REQUIRED");
    this.name = "SelfDeclarationConfirmationRequiredError";
  }
}

/** 161: texto fijo que la persona confirma; se guarda en la auditoría tal cual. */
export const SELF_DECLARATION_NOTICE =
  "ETNARA Care no verifica ni certifica documentos. Esta confirmación no sustituye los requisitos legales que te correspondan.";
export const SELF_DECLARATION_STATEMENT = "Confirmo que cumplo los requisitos de este servicio.";

export class ShiftCancelledError extends Error {
  constructor() {
    super("SHIFT_CANCELLED");
    this.name = "ShiftCancelledError";
  }
}
export class DuplicateAssignmentError extends Error {
  constructor() {
    super("ASSIGNMENT_ALREADY_EXISTS");
    this.name = "DuplicateAssignmentError";
  }
}
export class ScheduleConflictError extends Error {
  constructor() {
    super("SCHEDULE_CONFLICT");
    this.name = "ScheduleConflictError";
  }
}
export class AssignmentNotFoundError extends Error {
  constructor() {
    super("ASSIGNMENT_NOT_FOUND");
    this.name = "AssignmentNotFoundError";
  }
}
/** The caregiver already accepted another shift (any of her agencies) at that time. */
export class MyScheduleConflictError extends Error {
  constructor() {
    super("MY_SCHEDULE_CONFLICT");
    this.name = "MyScheduleConflictError";
  }
}

/**
 * Serialize a caregiver's own acceptances across ALL her agencies until the
 * end of the transaction: the key is the person (workers.id), not the
 * per-agency membership, so two acceptances at different agencies at the same
 * instant cannot both pass app_my_confirmed_commitment_overlaps (112).
 */
async function lockPersonSchedule(trx: Trx, workerId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${"person-schedule:" + workerId}, 0))`.execute(trx);
}

export class AssignmentAlreadyRespondedError extends Error {
  constructor() {
    super("ASSIGNMENT_ALREADY_RESPONDED");
    this.name = "AssignmentAlreadyRespondedError";
  }
}

const uuidSchema = z.string().uuid();
function assertUuid(value: string, label: string): void {
  if (!uuidSchema.safeParse(value).success) {
    throw new InvalidTenantContextError(`${label} must be a valid UUID, received: ${JSON.stringify(value)}`);
  }
}

export const createAssignmentSchema = z.object({
  organizationWorkerMembershipId: z.string().uuid(),
  roleInShift: z.string().optional(),
});
export type CreateAssignmentInput = z.infer<typeof createAssignmentSchema>;

export const respondAssignmentSchema = z.object({
  decision: z.enum(["accepted", "rejected"]),
  reason: z.string().trim().max(500).optional(),
});
export type RespondAssignmentInput = z.infer<typeof respondAssignmentSchema>;

const assignmentResponseStages = new Set([
  "context",
  "load_assignment",
  "load_shift",
  "update_shift",
  "update_assignment",
  "commit",
]);

export function getAssignmentResponseFailureStage(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("etnaraStage" in error)) return null;
  const stage = error.etnaraStage;
  return typeof stage === "string" && assignmentResponseStages.has(stage) ? stage : null;
}

interface AssignmentRow {
  id: string;
  organization_id: string;
  shift_id: string;
  organization_worker_membership_id: string;
  care_recipient_id: string | null;
  role_in_shift: string | null;
  response_status: "pending" | "accepted" | "rejected";
  responded_at: string | null;
  response_reason: string | null;
  created_at: string;
}

async function syncAssignedWorkerConversationAccess(
  userId: string,
  organizationId: string,
  workerUserId: string,
  careRecipientId: string | null,
  roomId: string | null
): Promise<void> {
  await withTenantContext({ userId, organizationId }, async (trx) => {
    // message_threads_read only shows threads the user already participates
    // in, so the accepting worker cannot SELECT the thread it must join. The
    // thread is resolved with app_find_family_thread_id() (SECURITY DEFINER,
    // migration 035), and the INSERT is still checked by
    // message_thread_participants_write: the worker may add only itself, and
    // only for a recipient it is authorized for.
    const recipientIds = careRecipientId
      ? [careRecipientId]
      : roomId
        ? (await sql<{ id: string }>`
            SELECT id FROM care_recipients
            WHERE organization_id = ${organizationId} AND room_id = ${roomId}::uuid
          `.execute(trx)).rows.map((row) => row.id)
        : [];

    for (const recipientId of recipientIds) {
      await sql`
        INSERT INTO message_thread_participants (organization_id, message_thread_id, user_id, can_write)
        SELECT ${organizationId}, thread.id, ${workerUserId}, true
        FROM (SELECT app_find_family_thread_id(${organizationId}, ${recipientId}::uuid) AS id) AS thread
        WHERE thread.id IS NOT NULL
        ON CONFLICT (message_thread_id, user_id) DO NOTHING
      `.execute(trx);
    }
  });
}

async function notifyManagersOfAssignmentResponse(
  userId: string,
  organizationId: string,
  assignment: AssignmentRow,
  decision: RespondAssignmentInput["decision"]
): Promise<void> {
  await withTenantContext({ userId, organizationId }, async (trx) => {
    const notificationType =
      decision === "accepted" ? "SHIFT_ASSIGNMENT_ACCEPTED" : "SHIFT_ASSIGNMENT_REJECTED";
    await sql`SELECT app_notify_assignment_managers(${assignment.id}, ${notificationType})`.execute(trx);
  });
}

export async function createAssignment(
  userId: string,
  organizationId: string,
  shiftId: string,
  input: CreateAssignmentInput
): Promise<AssignmentRow> {
  assertUuid(shiftId, "shiftId");
  const saved = await withTenantContext({ userId, organizationId }, async (trx) => {
    // Agency managers, or the administrator of the establishment of that shift's person.
    if (!(await canManageShift(trx, shiftId))) throw new OrganizationAccessDeniedError();
    return assignWorkerToShiftInTransaction(trx, organizationId, shiftId, input);
  });
  return saved.assignment;
}

/**
 * The assignment rules of Turnos (shift open, worker in the agency, eligible
 * credentials, no duplicate, no overlapping shift), the insert, closing open
 * coverage campaigns and the worker's SHIFT_ASSIGNMENT_PENDING notification,
 * on a transaction the caller already opened with withTenantContext().
 * Used by POST .../shifts/:id/assignments and by SmartMatch "Crear turno",
 * so both paths enforce exactly the same rules.
 */
/**
 * Serialize every schedule decision for one worker membership (Turnos
 * assignment, SmartMatch approval, SmartMatch "Crear turno") until the end of
 * the caller's transaction, so two concurrent decisions cannot both pass the
 * overlap checks. Callers that also lock a SmartMatch opportunity row take that
 * row lock FIRST, then this one (consistent order: no deadlock).
 */
/**
 * 9-dic-2026 · 500 intermitente al asignar (causa raíz). La elegibilidad se evalúa al principio de la transacción; si
 * una revocación de la concesión de la cartera se confirma entre esa evaluación y el registro de la base de la
 * asignación, app_wallet_record_assignment_basis (193) vuelve a comprobar, ve la verificación ya invalidada y lanza
 * WALLET_BASIS_INVALID. La base no queda apoyada en una verificación revocada (correcto), pero la ruta respondía 500.
 * Ahora es el mismo resultado que si la revocación hubiera llegado antes: la persona no es elegible (409), y la
 * transacción se deshace entera (ni asignación ni base).
 */
export function isWalletBasisInvalid(error: unknown): boolean {
  return (error as { message?: string })?.message === "WALLET_BASIS_INVALID";
}

export async function recordWalletBasis(trx: Trx, assignmentId: string, typeIds: string[], verificationIds: string[], onInvalid: () => Error): Promise<void> {
  try {
    await sql`SELECT public.app_wallet_record_assignment_basis(${assignmentId}::uuid, ${typeIds}::uuid[], ${verificationIds}::uuid[])`.execute(trx);
  } catch (error) {
    if (isWalletBasisInvalid(error)) throw onInvalid();
    throw error;
  }
}

export async function lockWorkerSchedule(trx: Trx, organizationWorkerMembershipId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${"worker-schedule:" + organizationWorkerMembershipId}, 0))`.execute(trx);
}

export async function assignWorkerToShiftInTransaction(
  trx: Trx,
  organizationId: string,
  shiftId: string,
  input: CreateAssignmentInput,
  options: { exceptSmartMatchOpportunityId?: string; selfDeclarationConfirmedBy?: string } = {}
) {
  assertUuid(shiftId, "shiftId");
  {
    const shiftRow = await sql<{
      id: string;
      status: string;
      scheduled_start: string;
      scheduled_end: string;
      required_role: string;
      care_recipient_id: string | null;
      room_id: string | null;
    }>`
      SELECT id, status, scheduled_start, scheduled_end, required_role, care_recipient_id, room_id FROM shifts
      WHERE id = ${shiftId} AND organization_id = ${organizationId}
      LIMIT 1
    `.execute(trx);
    const shift = shiftRow.rows[0];
    if (!shift) throw new ShiftNotFoundError();
    if (shift.status === "cancelled") throw new ShiftCancelledError();

    const membershipRow = await sql<{ id: string; status: string; user_id: string | null }>`
      SELECT owm.id, owm.status, w.user_id
      FROM organization_worker_memberships owm
      JOIN workers w ON w.id = owm.worker_id
      WHERE owm.id = ${input.organizationWorkerMembershipId} AND owm.organization_id = ${organizationId}
      LIMIT 1
    `.execute(trx);
    const membership = membershipRow.rows[0];
    if (!membership) throw new MembershipNotInOrgError();
    await lockWorkerSchedule(trx, membership.id);

    const eligibility = await evaluateWorkerEligibilityInTransaction(trx, organizationId, input.organizationWorkerMembershipId);
    // 161: solo un independiente llega a «confirmación requerida». Sin la confirmación expresa de la propia
    // persona no se asigna; con ella se asigna y queda auditado más abajo. Agencias y hogares: igual que siempre.
    const selfDeclarationMissing = eligibility.eligibilityStatus === SELF_DECLARATION_CONFIRMATION_STATUS
      ? eligibility.requirements.filter((r) => r.isMandatory && !r.satisfied).map((r) => ({ credentialTypeCode: r.credentialTypeCode, reason: r.reason, expiresAt: r.expiresAt ?? null }))
      : null;
    if (selfDeclarationMissing && !(options.selfDeclarationConfirmedBy && membership.user_id === options.selfDeclarationConfirmedBy)) {
      throw new SelfDeclarationConfirmationRequiredError(selfDeclarationMissing);
    }
    if (eligibility.eligibilityStatus !== "eligible" && !selfDeclarationMissing) {
      throw new WorkerNotEligibleError(eligibility.eligibilityStatus);
    }

    const existing = await sql<{ id: string }>`
      SELECT id FROM assignments
      WHERE shift_id = ${shiftId} AND organization_worker_membership_id = ${input.organizationWorkerMembershipId}
        AND response_status IN ('pending', 'accepted')
      LIMIT 1
    `.execute(trx);
    if (existing.rows[0]) throw new DuplicateAssignmentError();

    const overlap = await sql<{ id: string }>`
      SELECT a.id FROM assignments a
      JOIN shifts s ON s.id = a.shift_id
      WHERE a.organization_worker_membership_id = ${input.organizationWorkerMembershipId}
        AND a.response_status IN ('pending', 'accepted')
        AND s.status != 'cancelled'
        AND s.scheduled_start < ${shift.scheduled_end}
        AND s.scheduled_end > ${shift.scheduled_start}
      LIMIT 1
    `.execute(trx);
    if (overlap.rows[0]) throw new ScheduleConflictError();

    // An approved SmartMatch opportunity without its shift yet is also a commitment.
    const committed = await sql<{ busy: boolean }>`
      SELECT public.app_smartmatch_worker_has_commitment(
        ${input.organizationWorkerMembershipId}, ${shift.scheduled_start}::timestamptz, ${shift.scheduled_end}::timestamptz,
        ${options.exceptSmartMatchOpportunityId ?? null}::uuid) AS busy
    `.execute(trx);
    if (committed.rows[0]?.busy) throw new ScheduleConflictError();

    const result = await sql<AssignmentRow>`
      INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, role_in_shift)
      VALUES (${organizationId}, ${shiftId}, ${input.organizationWorkerMembershipId}, ${shift.care_recipient_id}, ${input.roleInShift ?? shift.required_role})
      RETURNING id, organization_id, shift_id, organization_worker_membership_id, care_recipient_id, role_in_shift,
                response_status, responded_at, response_reason, created_at
    `.execute(trx);

    // 193 · D1: si algún requisito lo cumplió una verificación documental de la cartera, se guarda como base de
    // ESTA asignación (una revocación posterior no la cancela; las asignaciones nuevas no la usan).
    const walletBasis = eligibility.requirements.filter((r) => r.source === "wallet" && r.reason === "OK_WALLET_VERIFIED"
      && r.walletCredentialTypeId && r.walletVerificationId);
    if (walletBasis.length > 0) {
      await recordWalletBasis(trx, result.rows[0].id, walletBasis.map((r) => r.walletCredentialTypeId!), walletBasis.map((r) => r.walletVerificationId!),
        () => new WorkerNotEligibleError("not_eligible"));
    }

    await sql`UPDATE shifts SET status = 'confirmed', updated_at = now() WHERE id = ${shiftId} AND status = 'unassigned'`.execute(
      trx
    );
    if (selfDeclarationMissing) {
      // 161: la confirmación queda en la asignación (para iniciar la visita) y en la auditoría.
      await sql`UPDATE assignments SET self_declaration_confirmed_at = now() WHERE id = ${result.rows[0].id}`.execute(trx);
      await sql`
        INSERT INTO audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type, entity_id, previous_value, new_value)
        VALUES (${options.selfDeclarationConfirmedBy ?? null}, ${organizationId}, ${organizationId}, 'SELF_DECLARATION_CONFIRMED', 'assignment', ${result.rows[0].id}, NULL,
                ${JSON.stringify({ shiftId, membershipId: input.organizationWorkerMembershipId, missing: selfDeclarationMissing, statement: SELF_DECLARATION_STATEMENT, notice: SELF_DECLARATION_NOTICE })}::jsonb)
      `.execute(trx);
    }

    await sql`
      WITH closed_campaigns AS (
        UPDATE coverage_campaigns
        SET status = 'closed', updated_at = now()
        WHERE organization_id = ${organizationId} AND shift_id = ${shiftId} AND status = 'open'
        RETURNING id
      )
      UPDATE coverage_offers
      SET response_status = 'withdrawn', responded_at = now()
      WHERE coverage_campaign_id IN (SELECT id FROM closed_campaigns)
        AND response_status IN ('pending', 'queued')
    `.execute(trx);

    if (membership.user_id) {
      await sql`
        INSERT INTO notifications (
          user_id, organization_id, notification_type, related_entity_type,
          related_entity_id, care_recipient_id, channel, status, sent_at
        ) VALUES (
          ${membership.user_id}, ${organizationId}, 'SHIFT_ASSIGNMENT_PENDING', 'assignment',
          ${result.rows[0].id}, ${shift.care_recipient_id}, 'in_app', 'sent', now()
        )
      `.execute(trx);
    }

    return {
      assignment: result.rows[0],
      workerUserId: membership.user_id,
      careRecipientId: shift.care_recipient_id,
      roomId: shift.room_id,
    };
  }
}

export async function listAssignments(userId: string, organizationId: string, shiftId: string) {
  assertUuid(shiftId, "shiftId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const result = await sql<AssignmentRow>`
      SELECT id, organization_id, shift_id, organization_worker_membership_id, care_recipient_id, role_in_shift,
             response_status, responded_at, response_reason, created_at
      FROM assignments
      WHERE shift_id = ${shiftId} AND organization_id = ${organizationId}
        AND (app_is_org_manager() OR app_worker_has_shift_assignment(assignments.shift_id)
          OR EXISTS (SELECT 1 FROM shifts s JOIN care_recipients cr ON cr.id = s.care_recipient_id
                     WHERE s.id = assignments.shift_id AND cr.location_id IS NOT NULL
                       AND app_is_establishment_admin(cr.location_id)))
      ORDER BY created_at DESC
    `.execute(trx);
    return result.rows;
  });
}

export async function respondToMyAssignment(
  userId: string,
  organizationId: string,
  shiftId: string,
  input: RespondAssignmentInput
): Promise<AssignmentRow> {
  assertUuid(shiftId, "shiftId");
  let responseStage = "context";
  let saved: { assignment: AssignmentRow; workerUserId: string | null; roomId: string | null };
  try {
    saved = await withTenantContext({ userId, organizationId }, async (trx) => {
    responseStage = "load_assignment";
    const result = await sql<AssignmentRow & { worker_user_id: string | null; room_id: string | null; worker_id: string }>`
      SELECT a.id, a.organization_id, a.shift_id, a.organization_worker_membership_id,
             a.care_recipient_id, a.role_in_shift, a.response_status, a.responded_at,
             a.response_reason, a.created_at, w.user_id AS worker_user_id, s.room_id, w.id AS worker_id
      FROM assignments a
      JOIN organization_worker_memberships owm ON owm.id = a.organization_worker_membership_id
      JOIN workers w ON w.id = owm.worker_id
      JOIN shifts s ON s.id = a.shift_id
      WHERE a.shift_id = ${shiftId}
        AND a.organization_id = ${organizationId}
        AND w.user_id = ${userId}
        AND owm.status = 'active'
      ORDER BY a.created_at DESC
      LIMIT 1
      FOR UPDATE OF a
    `.execute(trx);
    const assignment = result.rows[0];
    if (!assignment) throw new AssignmentNotFoundError();
    if (assignment.response_status !== "pending") throw new AssignmentAlreadyRespondedError();

    responseStage = "load_shift";
    const shift = await sql<{ status: string; scheduled_start: string; scheduled_end: string }>`
      SELECT status, scheduled_start, scheduled_end FROM shifts WHERE id = ${shiftId} AND organization_id = ${organizationId} LIMIT 1
    `.execute(trx);
    if (!shift.rows[0]) throw new ShiftNotFoundError();
    if (shift.rows[0].status === "cancelled") throw new ShiftCancelledError();

    if (input.decision === "accepted") {
      // Layer 1: her own confirmed commitments in every agency she works for.
      // Only she learns the result; no agency sees anything of another.
      responseStage = "check_my_schedule";
      await lockPersonSchedule(trx, assignment.worker_id);
      const overlap = await sql<{ busy: boolean }>`
        SELECT public.app_my_confirmed_commitment_overlaps(
          ${shift.rows[0].scheduled_start}::timestamptz, ${shift.rows[0].scheduled_end}::timestamptz, ${shiftId}::uuid) AS busy
      `.execute(trx);
      if (overlap.rows[0]?.busy) throw new MyScheduleConflictError();
    }

    if (input.decision === "rejected") {
      responseStage = "update_shift";
      await sql`
        UPDATE shifts SET status = 'unassigned', updated_at = now()
        WHERE id = ${shiftId} AND organization_id = ${organizationId} AND status = 'confirmed'
      `.execute(trx);
    }

    responseStage = "update_assignment";
    const updated = await sql<AssignmentRow>`
      UPDATE assignments
      SET response_status = ${input.decision}, responded_at = now(),
          response_reason = ${input.reason?.trim() || null}
      WHERE id = ${assignment.id} AND response_status = 'pending'
      RETURNING id, organization_id, shift_id, organization_worker_membership_id, care_recipient_id,
                role_in_shift, response_status, responded_at, response_reason, created_at
    `.execute(trx);
    if (!updated.rows[0]) throw new AssignmentAlreadyRespondedError();

    responseStage = "commit";
    return { assignment: updated.rows[0], workerUserId: assignment.worker_user_id, roomId: assignment.room_id };
    });
  } catch (error) {
    if (typeof error === "object" && error !== null) {
      Object.defineProperty(error, "etnaraStage", { value: responseStage, enumerable: false });
    }
    throw error;
  }

  // Persist the caregiver's decision independently from downstream alerts.
  // A notification delivery/policy failure must never roll back an already
  // valid acceptance or rejection.
  try {
    await notifyManagersOfAssignmentResponse(userId, organizationId, saved.assignment, input.decision);
  } catch (error) {
    const name = error instanceof Error ? error.name : "UnknownError";
    const databaseCode =
      typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
        ? error.code
        : undefined;
    console.error("Assignment response saved but manager notification failed", {
      name,
      ...(databaseCode ? { databaseCode } : {}),
    });
  }

  if (input.decision === "accepted" && saved.workerUserId) {
    try {
      await syncAssignedWorkerConversationAccess(
        userId,
        organizationId,
        saved.workerUserId,
        saved.assignment.care_recipient_id,
        saved.roomId
      );
    } catch (error) {
      const name = error instanceof Error ? error.name : "UnknownError";
      const databaseCode = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
        ? error.code
        : undefined;
      console.error("Assignment accepted but messaging synchronization failed", {
        name,
        ...(databaseCode ? { databaseCode } : {}),
      });
    }
  }

  return saved.assignment;
}

/** 160 (PR B, Mi práctica): la autoasignación existe solo para un cuidador independiente. */
export class SelfAssignNotAvailableError extends Error {
  constructor() {
    super("SELF_ASSIGN_INDEPENDENT_ONLY");
    this.name = "SelfAssignNotAvailableError";
  }
}

/**
 * 160 (PR B, Mi práctica): el cuidador independiente se asigna y acepta su propio turno en UNA transacción.
 * Reutiliza exactamente las reglas de Turnos (assignWorkerToShiftInTransaction: turno abierto, ficha activa,
 * ELEGIBILIDAD, compromisos) y las de aceptar (su agenda en todas sus organizaciones). No crea una vía nueva
 * alrededor de la elegibilidad: agencias y hogares no pueden usar este endpoint y su flujo no cambia.
 * PR C: aquí se evaluará la confirmación de documentos autodeclarados antes de asignar.
 */
export async function selfAssignMyShift(userId: string, organizationId: string, shiftId: string, input: { confirmSelfDeclaration?: boolean } = {}): Promise<AssignmentRow> {
  assertUuid(shiftId, "shiftId");
  const saved = await withTenantContext({ userId, organizationId }, async (trx) => {
    const independent = await sql<{ independent: boolean }>`SELECT public.app_org_is_independent(${organizationId}::uuid) AS independent`.execute(trx);
    if (independent.rows[0]?.independent !== true) throw new SelfAssignNotAvailableError();
    if (!(await canManageShift(trx, shiftId))) throw new OrganizationAccessDeniedError();
    const own = await sql<{ id: string; worker_id: string }>`
      SELECT owm.id, owm.worker_id FROM organization_worker_memberships owm JOIN workers w ON w.id = owm.worker_id
      WHERE owm.organization_id = ${organizationId} AND w.user_id = ${userId} AND owm.status = 'active' LIMIT 1
    `.execute(trx);
    const membership = own.rows[0];
    if (!membership) throw new MembershipNotInOrgError();

    const { assignment } = await assignWorkerToShiftInTransaction(trx, organizationId, shiftId, { organizationWorkerMembershipId: membership.id },
      input.confirmSelfDeclaration === true ? { selfDeclarationConfirmedBy: userId } : {});

    // Igual que al aceptar: su agenda confirmada en todas sus organizaciones (solo ella conoce el resultado).
    await lockPersonSchedule(trx, membership.worker_id);
    const shift = await sql<{ scheduled_start: string; scheduled_end: string; room_id: string | null }>`
      SELECT scheduled_start, scheduled_end, room_id FROM shifts WHERE id = ${shiftId} AND organization_id = ${organizationId}
    `.execute(trx);
    const overlap = await sql<{ busy: boolean }>`
      SELECT public.app_my_confirmed_commitment_overlaps(
        ${shift.rows[0].scheduled_start}::timestamptz, ${shift.rows[0].scheduled_end}::timestamptz, ${shiftId}::uuid) AS busy
    `.execute(trx);
    if (overlap.rows[0]?.busy) throw new MyScheduleConflictError();

    const accepted = await sql<AssignmentRow>`
      UPDATE assignments SET response_status = 'accepted', responded_at = now()
      WHERE id = ${assignment.id} AND response_status = 'pending'
      RETURNING id, organization_id, shift_id, organization_worker_membership_id, care_recipient_id,
                role_in_shift, response_status, responded_at, response_reason, created_at
    `.execute(trx);
    if (!accepted.rows[0]) throw new AssignmentAlreadyRespondedError();
    await sql`
      INSERT INTO audit_log (actor_user_id, organization_id, target_organization_id, action, entity_type, entity_id, previous_value, new_value)
      VALUES (${userId}, ${organizationId}, ${organizationId}, 'SHIFT_SELF_ASSIGNED', 'assignment', ${accepted.rows[0].id}, NULL,
              ${JSON.stringify({ shiftId, membershipId: membership.id })}::jsonb)
    `.execute(trx);
    return { assignment: accepted.rows[0], roomId: shift.rows[0].room_id };
  });
  try {
    await syncAssignedWorkerConversationAccess(userId, organizationId, userId, saved.assignment.care_recipient_id, saved.roomId);
  } catch (error) {
    console.error("Self-assignment saved but messaging synchronization failed", { name: error instanceof Error ? error.name : "UnknownError" });
  }
  return saved.assignment;
}

/**
 * Removal ("unassign"): the approved schema has NO status column on
 * assignments (no 'cancelled'/'removed' state to set) -- only
 * assignment_history, an append-only log meant for REASSIGNMENT (replacing
 * one membership with another on the same shift via UPDATE).
 *
 * IMPORTANT SCHEMA FINDING (discovered via real execution, not by
 * inspection): assignment_history.assignment_id has a foreign key to
 * assignments(id) with NO ON DELETE CASCADE. This makes it structurally
 * impossible to both (a) write a history row referencing this assignment
 * and (b) delete the assignment row afterward -- PostgreSQL rejects the
 * DELETE outright once any row references it. This means
 * assignment_history cannot accompany a pure removal in this schema; it is
 * only usable for an in-place reassignment (UPDATE, not implemented in
 * this gate per scope). A pure removal is therefore a direct DELETE with
 * no history trail -- an honest limitation of the current schema, not
 * something invented here to work around it.
 */
export async function removeAssignment(
  userId: string,
  organizationId: string,
  shiftId: string,
  assignmentId: string,
  _reason?: string
): Promise<void> {
  assertUuid(shiftId, "shiftId");
  assertUuid(assignmentId, "assignmentId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const existing = await sql<{ id: string }>`
      SELECT id FROM assignments
      WHERE id = ${assignmentId} AND shift_id = ${shiftId} AND organization_id = ${organizationId}
      LIMIT 1
    `.execute(trx);
    if (!existing.rows[0]) throw new AssignmentNotFoundError();

    await sql`DELETE FROM assignments WHERE id = ${assignmentId} AND organization_id = ${organizationId}`.execute(
      trx
    );

    const remaining = await sql<{ count: string }>`
      SELECT count(*) FROM assignments
      WHERE shift_id = ${shiftId} AND response_status IN ('pending', 'accepted')
    `.execute(trx);
    if (Number(remaining.rows[0].count) === 0) {
      await sql`UPDATE shifts SET status = 'unassigned', updated_at = now() WHERE id = ${shiftId} AND status != 'cancelled'`.execute(
        trx
      );
    }
  });
}
