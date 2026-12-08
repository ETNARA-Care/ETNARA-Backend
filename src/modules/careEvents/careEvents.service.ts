import { sql } from "kysely";
import { eventStaffVisibleSql } from "../../security/roleGuards.js";
import { z } from "zod";
import { withTenantContext } from "../../context/tenantContext.js";
import { InvalidTenantContextError, MembershipNotActiveError } from "../../context/errors.js";
import { lockShiftEvidence } from "../assignments/shiftEvidenceLock.js";

export class WorkerNotLinkedError extends Error {
  constructor() {
    super("USER_HAS_NO_WORKER_PROFILE");
    this.name = "WorkerNotLinkedError";
  }
}
export class ShiftNotFoundError extends Error {
  constructor() {
    super("SHIFT_NOT_FOUND");
    this.name = "ShiftNotFoundError";
  }
}
export class NoActiveVisitError extends Error {
  constructor() {
    super("NO_ACTIVE_VISIT");
    this.name = "NoActiveVisitError";
  }
}
export class RecipientNotInContextError extends Error {
  constructor() {
    super("RECIPIENT_NOT_IN_SHIFT_CONTEXT");
    this.name = "RecipientNotInContextError";
  }
}
/** 182 (hogares con HOGAR_PONCHES): la actividad necesita una sesión de asistencia abierta a esa hora. */
export class AttendanceSessionRequiredError extends Error {
  constructor() {
    super("ATTENDANCE_SESSION_REQUIRED");
    this.name = "AttendanceSessionRequiredError";
  }
}
export class EventTypeNotEnabledError extends Error {
  constructor() {
    super("EVENT_TYPE_NOT_ENABLED");
    this.name = "EventTypeNotEnabledError";
  }
}
export class OccurredAtOutOfRangeError extends Error {
  constructor() {
    super("OCCURRED_AT_OUT_OF_RANGE");
    this.name = "OccurredAtOutOfRangeError";
  }
}
export class ClientEventConflictError extends Error {
  constructor() {
    super("CLIENT_EVENT_ID_CONFLICT");
    this.name = "ClientEventConflictError";
  }
}
export class InvalidFileForPhotoError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "InvalidFileForPhotoError";
  }
}

const uuidSchema = z.string().uuid();
function assertUuid(value: string, label: string): void {
  if (!uuidSchema.safeParse(value).success) {
    throw new InvalidTenantContextError(`${label} must be a valid UUID, received: ${JSON.stringify(value)}`);
  }
}

const mealPayload = z.object({
  mealType: z.enum(["Desayuno", "Almuerzo", "Cena", "Snack"]),
  amountConsumed: z.enum(["Poco", "Mitad", "Casi todo", "Todo"]),
});
const hydrationPayload = z.object({
  amount: z.enum(["Rechazó", "Poco", "Medio vaso", "Vaso completo"]),
});
const toiletingPayload = z.object({
  result: z.enum(["Sin novedad", "Asistencia parcial", "Asistencia total", "Requirió cambio"]),
});
const mobilityPayload = z.object({
  activity: z.enum(["No realizada", "Caminata corta", "Caminata 15 minutos", "Con asistencia", "Silla de ruedas"]),
});
const activityPayload = z.object({
  label: z.string().min(1).max(200),
  durationMinutes: z.number().int().positive().optional(),
});
const moodPayload = z.object({
  mood: z.enum(["Contento", "Tranquilo", "Triste", "Ansioso", "Confundido", "Irritable", "Somnoliento"]),
});

const PAYLOAD_SCHEMAS: Record<string, z.ZodTypeAny> = {
  MEAL: mealPayload,
  HYDRATION: hydrationPayload,
  TOILETING: toiletingPayload,
  MOBILITY: mobilityPayload,
  ACTIVITY: activityPayload,
  MOOD: moodPayload,
};

const MAX_NOTE_LENGTH = 4000;

export const createCareEventSchema = z.object({
  typeCode: z.string().min(1),
  careRecipientId: z.string().uuid(),
  noteText: z.string().trim().max(MAX_NOTE_LENGTH).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  storedFileId: z.string().uuid().optional(),
  // Phase 12.0: device-generated id that makes a retry return the stored row
  // instead of inserting a duplicate, and the real time the care happened.
  clientEventId: z.string().uuid().optional(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
});

/** Tolerated device clock drift ahead of the server when occurredAt is supplied. */
const MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;
export type CreateCareEventInput = z.infer<typeof createCareEventSchema>;

interface CareEventRow {
  id: string;
  organization_id: string;
  shift_id: string;
  care_recipient_id: string;
  organization_worker_membership_id: string;
  care_event_type_id: string;
  occurred_at: string;
  note_text: string | null;
  structured_data: unknown;
  created_at: string;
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

async function assertActiveVisit(trx: unknown, shiftId: string, membershipId: string): Promise<string> {
  const lastCheckIn = await sql<{ occurred_at: string }>`
    SELECT occurred_at FROM verification_events
    WHERE shift_id = ${shiftId} AND organization_worker_membership_id = ${membershipId} AND event_type = 'check_in'
    ORDER BY occurred_at DESC LIMIT 1
  `.execute(trx as never);
  if (!lastCheckIn.rows[0]) throw new NoActiveVisitError();

  const laterCheckOut = await sql<{ id: string }>`
    SELECT id FROM verification_events
    WHERE shift_id = ${shiftId} AND organization_worker_membership_id = ${membershipId} AND event_type = 'check_out'
      AND occurred_at > ${lastCheckIn.rows[0].occurred_at}
    LIMIT 1
  `.execute(trx as never);
  if (laterCheckOut.rows[0]) throw new NoActiveVisitError();
  return lastCheckIn.rows[0].occurred_at;
}

async function findByClientEventId(trx: unknown, organizationId: string, membershipId: string, clientEventId: string) {
  const result = await sql<CareEventRow & { type_code: string }>`
    SELECT ce.id, ce.organization_id, ce.shift_id, ce.care_recipient_id, ce.organization_worker_membership_id,
           ce.care_event_type_id, ce.occurred_at, ce.note_text, ce.structured_data, ce.created_at,
           cet.code AS type_code
    FROM care_events ce
    JOIN care_event_types cet ON cet.id = ce.care_event_type_id
    WHERE ce.organization_id = ${organizationId}
      AND ce.organization_worker_membership_id = ${membershipId}
      AND ce.client_event_id = ${clientEventId}
    LIMIT 1
  `.execute(trx as never);
  return result.rows[0] ?? null;
}

/**
 * A replay must describe the same record: same shift, recipient and type.
 * Reusing an id for something else is a client bug, never silently merged.
 */
function replayOrConflict(
  existing: CareEventRow & { type_code: string },
  shiftId: string,
  input: CreateCareEventInput
): CareEventRow {
  if (existing.shift_id !== shiftId || existing.care_recipient_id !== input.careRecipientId || existing.type_code !== input.typeCode) {
    throw new ClientEventConflictError();
  }
  const { type_code: _typeCode, ...event } = existing;
  return event;
}

const SYNC_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 182: hora de la actividad en un turno con ponches (la del teléfono o la del servidor), nunca en el futuro. */
function resolvePunchModeAt(input: CreateCareEventInput): string {
  if (!input.occurredAt) return new Date().toISOString();
  const occurred = new Date(input.occurredAt).getTime();
  if (Number.isNaN(occurred)) throw new OccurredAtOutOfRangeError();
  if (occurred > Date.now() + MAX_CLOCK_SKEW_MS) throw new OccurredAtOutOfRangeError();
  return new Date(Math.min(occurred, Date.now())).toISOString();
}

function resolveOccurredAt(input: CreateCareEventInput, checkInAt: string): string | null {
  if (!input.occurredAt) return null;
  const occurred = new Date(input.occurredAt).getTime();
  if (Number.isNaN(occurred)) throw new OccurredAtOutOfRangeError();
  if (occurred < new Date(checkInAt).getTime()) throw new OccurredAtOutOfRangeError();
  if (occurred > Date.now() + MAX_CLOCK_SKEW_MS) throw new OccurredAtOutOfRangeError();
  return new Date(occurred).toISOString();
}

async function assertRecipientConsistency(
  trx: unknown,
  organizationId: string,
  shift: { care_recipient_id: string | null; room_id: string | null },
  careRecipientId: string
): Promise<void> {
  if (shift.care_recipient_id) {
    if (shift.care_recipient_id !== careRecipientId) throw new RecipientNotInContextError();
    return;
  }
  if (shift.room_id) {
    const match = await sql<{ id: string }>`
      SELECT id FROM care_recipients
      WHERE id = ${careRecipientId} AND organization_id = ${organizationId} AND room_id = ${shift.room_id}
      LIMIT 1
    `.execute(trx as never);
    if (!match.rows[0]) throw new RecipientNotInContextError();
    return;
  }
  throw new RecipientNotInContextError();
}

async function resolveEnabledEventType(trx: unknown, organizationId: string, typeCode: string) {
  const result = await sql<{ id: string; is_enabled: boolean | null }>`
    SELECT cet.id, ocet.is_enabled
    FROM care_event_types cet
    LEFT JOIN organization_care_event_types ocet
      ON ocet.care_event_type_id = cet.id AND ocet.organization_id = ${organizationId}
    WHERE cet.code = ${typeCode}
    LIMIT 1
  `.execute(trx as never);
  const row = result.rows[0];
  if (!row) throw new EventTypeNotEnabledError();
  if (row.is_enabled !== true) throw new EventTypeNotEnabledError();
  return row.id;
}

export async function createCareEvent(
  userId: string,
  organizationId: string,
  shiftId: string,
  input: CreateCareEventInput
): Promise<{ event: CareEventRow; replayed: boolean }> {
  assertUuid(shiftId, "shiftId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await lockShiftEvidence(trx, organizationId, shiftId);
    const workerId = await resolveWorkerForUser(trx, userId);
    const membership = await resolveMembership(trx, workerId, organizationId);
    if (!membership) throw new ShiftNotFoundError();
    if (membership.status !== "active") throw new MembershipNotActiveError("Membership not active");

    const shiftRow = await sql<{ id: string; care_recipient_id: string | null; room_id: string | null; status: string }>`
      SELECT id, care_recipient_id, room_id, status FROM shifts WHERE id = ${shiftId} AND organization_id = ${organizationId} LIMIT 1
    `.execute(trx);
    const shift = shiftRow.rows[0];
    if (!shift) throw new ShiftNotFoundError();

    // A retry of a record that already reached the server is answered before
    // the active-visit guard, so a lost response never creates a duplicate.
    // After check-out the shift is no longer visible to the worker (076), so
    // the app must deliver pending records before letting the visit end.
    if (input.clientEventId) {
      const existing = await findByClientEventId(trx, organizationId, membership.id, input.clientEventId);
      if (existing) return { event: replayOrConflict(existing, shiftId, input), replayed: true };
    }

    // 176 (hogares F3): en un turno de establecimiento no hay verificación de visita; el evento solo se acepta para un
    // residente asignado AHORA a esta persona en este turno (desde el inicio de esa asignación). Agencias: igual que siempre.
    const residential = (await sql<{ is_residential: boolean; active_from: string | null }>`
      SELECT * FROM app_residential_care_event_window(${shiftId}::uuid, ${input.careRecipientId}::uuid)
    `.execute(trx)).rows[0];
    let occurredAt: string | null;
    // 182: con HOGAR_PONCHES, sin sesión de asistencia no hay actividades nuevas. Una actividad del teléfono registrada
    // durante una sesión válida y enviada después de la salida se acepta (la RLS lo vuelve a comprobar), sin aviso.
    let notifyFamily = true;
    const gate = residential?.is_residential ? (await sql<{ punch_mode: boolean; assigned_at: boolean; session_at: boolean; session_now: boolean; late: boolean }>`
      SELECT punch_mode, assigned_at, session_at, session_now, late
      FROM app_residential_care_event_check(${shiftId}::uuid, ${input.careRecipientId}::uuid, ${resolvePunchModeAt(input)}::timestamptz)
    `.execute(trx)).rows[0] : undefined;
    if (gate?.punch_mode) {
      const at = resolvePunchModeAt(input);
      if (!gate.assigned_at) throw new RecipientNotInContextError();
      if (!gate.session_at) throw new AttendanceSessionRequiredError();
      // Tardía: la sesión de esa hora ya se cerró (también si después volvió a ponchar la entrada).
      const live = !gate.late && gate.session_now && residential?.active_from !== null && residential?.active_from !== undefined;
      if (!live && (!input.clientEventId || new Date(at).getTime() < Date.now() - SYNC_WINDOW_MS)) throw new AttendanceSessionRequiredError();
      occurredAt = input.occurredAt ? at : null;
      notifyFamily = live;
    } else if (residential?.is_residential) {
      if (!residential.active_from) throw new RecipientNotInContextError();
      occurredAt = resolveOccurredAt(input, residential.active_from);
    } else {
      const checkInAt = await assertActiveVisit(trx, shiftId, membership.id);
      occurredAt = resolveOccurredAt(input, checkInAt);
      await assertRecipientConsistency(trx, organizationId, shift, input.careRecipientId);
    }
    const eventTypeId = await resolveEnabledEventType(trx, organizationId, input.typeCode);

    let structuredData: unknown = null;
    const payloadSchema = PAYLOAD_SCHEMAS[input.typeCode];
    if (payloadSchema) {
      const parsed = payloadSchema.safeParse(input.payload ?? {});
      if (!parsed.success) {
        const err = new Error("INVALID_PAYLOAD_FOR_TYPE");
        err.name = "InvalidPayloadError";
        throw err;
      }
      structuredData = parsed.data;
    } else if (input.typeCode === "PHOTO") {
      if (!input.storedFileId) {
        const err = new Error("PHOTO_REQUIRES_STORED_FILE_ID");
        err.name = "InvalidPayloadError";
        throw err;
      }
    }

    const result = await sql<CareEventRow>`
      INSERT INTO care_events (
        organization_id, shift_id, care_recipient_id, organization_worker_membership_id,
        care_event_type_id, note_text, structured_data, client_event_id, occurred_at
      ) VALUES (
        ${organizationId}, ${shiftId}, ${input.careRecipientId}, ${membership.id},
        ${eventTypeId}, ${input.noteText ?? null}, ${structuredData ? JSON.stringify(structuredData) : null},
        ${input.clientEventId ?? null}, COALESCE(${occurredAt}::timestamptz, now())
      )
      ON CONFLICT (organization_id, organization_worker_membership_id, client_event_id)
        WHERE client_event_id IS NOT NULL
        DO NOTHING
      RETURNING id, organization_id, shift_id, care_recipient_id, organization_worker_membership_id,
                care_event_type_id, occurred_at, note_text, structured_data, created_at
    `.execute(trx);
    if (!result.rows[0]) {
      // A concurrent retry stored the same clientEventId between our lookup
      // and this insert. Return that row; notifications were sent once by it.
      const existing = input.clientEventId
        ? await findByClientEventId(trx, organizationId, membership.id, input.clientEventId)
        : null;
      if (!existing) throw new ClientEventConflictError();
      return { event: replayOrConflict(existing, shiftId, input), replayed: true };
    }
    const event = result.rows[0];

    if (input.typeCode === "PHOTO" && input.storedFileId) {
      // Migration 115: app_runtime cannot write care_event_photos. The definer
      // function checks the switch, that this caregiver recorded the activity,
      // that the file is her own activity photo of this agency, and that the
      // resident's photo capture consent is active. It starts as «pending»:
      // nothing reaches the family until the agency approves it.
      try {
        await sql`SELECT app_attach_activity_photo(${event.id}::uuid, ${input.storedFileId}::uuid)`.execute(trx);
      } catch (err) {
        const code = (err as { message?: string })?.message ?? "";
        const known = ["FEATURE_NOT_ENABLED", "PHOTO_FORBIDDEN", "PHOTO_FILE_NOT_FOUND", "PHOTO_CONSENT_REQUIRED", "PHOTO_FILE_ALREADY_LINKED"];
        if (known.includes(code)) throw new InvalidFileForPhotoError(code);
        throw err;
      }
    }

    // Notify every family member currently authorized for this recipient
    // and who opted in (can_receive_notifications) -- so a new care event
    // is discoverable even before the family portal's next timeline poll.
    // RLS (notifications_insert, migration 038) independently re-verifies
    // both this worker and each target family user are authorized for
    // THIS SAME care_recipient_id before allowing any of these inserts.
    // 183: en un hogar, el aviso a la familia lo crea una función que comprueba la asignación (la RLS de
    // family_relationships no la reconoce). Agencias e independientes: la inserción de siempre.
    if (residential?.is_residential) {
      if (notifyFamily) await sql`SELECT public.app_residential_notify_family_care_event(${event.id}::uuid)`.execute(trx);
    } else await sql`
      INSERT INTO notifications (user_id, organization_id, notification_type, related_entity_type, related_entity_id, care_recipient_id, channel, status, sent_at)
      SELECT fr.user_id, ${organizationId}, 'NEW_CARE_EVENT', 'care_event', ${event.id}, ${input.careRecipientId}, 'in_app', 'sent', now()
      FROM family_relationships fr
      WHERE fr.care_recipient_id = ${input.careRecipientId}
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
    `.execute(trx);

    return { event, replayed: false };
  });
}

export async function listShiftCareEvents(userId: string, organizationId: string, shiftId: string) {
  assertUuid(shiftId, "shiftId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const result = await sql<CareEventRow & { type_code: string }>`
      SELECT ce.id, ce.organization_id, ce.shift_id, ce.care_recipient_id, ce.organization_worker_membership_id,
             ce.care_event_type_id, ce.occurred_at, ce.note_text, ce.structured_data, ce.created_at,
             cet.code as type_code
      FROM care_events ce
      JOIN care_event_types cet ON cet.id = ce.care_event_type_id
      WHERE ce.shift_id = ${shiftId} AND ce.organization_id = ${organizationId}
        AND ${eventStaffVisibleSql()}
      ORDER BY ce.occurred_at
    `.execute(trx);
    return result.rows;
  });
}

export async function listRecipientCareEvents(userId: string, organizationId: string, careRecipientId: string) {
  assertUuid(careRecipientId, "careRecipientId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const result = await sql<CareEventRow & { type_code: string }>`
      SELECT ce.id, ce.organization_id, ce.shift_id, ce.care_recipient_id, ce.organization_worker_membership_id,
             ce.care_event_type_id, ce.occurred_at, ce.note_text, ce.structured_data, ce.created_at,
             cet.code as type_code
      FROM care_events ce
      JOIN care_event_types cet ON cet.id = ce.care_event_type_id
      WHERE ce.care_recipient_id = ${careRecipientId} AND ce.organization_id = ${organizationId}
        AND ${eventStaffVisibleSql()}
      ORDER BY ce.occurred_at DESC
    `.execute(trx);
    return result.rows;
  });
}
