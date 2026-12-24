import { sql } from "kysely";
import { encodeShiftCursor, SHIFT_PAGE_MAX, type ShiftPageQuery } from "./shiftPagination.js";
import { canManageScheduleFor, isOrgManager } from "../../security/roleGuards.js";
import { journeyStates, toJourney, type JourneyState } from "../verification/verification.journey.js";
import { z } from "zod";
import { resolveShiftLocationInTransaction } from "../careRecipients/serviceLocations.service.js";
import { withTenantContext } from "../../context/tenantContext.js";
import { InvalidTenantContextError } from "../../context/errors.js";
import { WorkerNotLinkedError } from "../verification/verification.service.js";
export { WorkerNotLinkedError };

export class ShiftNotFoundError extends Error {
  constructor() {
    super("SHIFT_NOT_FOUND");
    this.name = "ShiftNotFoundError";
  }
}
export class InvalidShiftTimesError extends Error {
  constructor() {
    super("INVALID_SHIFT_TIMES");
    this.name = "InvalidShiftTimesError";
  }
}
export class ShiftCannotBeCancelledError extends Error {
  constructor() {
    super("SHIFT_CANNOT_BE_CANCELLED");
    this.name = "ShiftCannotBeCancelledError";
  }
}
/** Security audit: only agency managers change a shift's times or status by hand. */
export class ShiftUpdateForbiddenError extends Error {
  constructor() { super("SHIFT_UPDATE_FORBIDDEN"); this.name = "ShiftUpdateForbiddenError"; }
}
export class ShiftStateLockedError extends Error {
  constructor(public readonly reason: string) { super(reason); this.name = "ShiftStateLockedError"; }
}

export class ShiftCancellationForbiddenError extends Error {
  constructor() {
    super("SHIFT_CANCELLATION_FORBIDDEN");
    this.name = "ShiftCancellationForbiddenError";
  }
}
export class RecipientNotInOrgError extends Error {
  constructor() {
    super("RECIPIENT_NOT_IN_ORGANIZATION");
    this.name = "RecipientNotInOrgError";
  }
}
/** 171: el destino del turno es un establecimiento de hogar cerrado o una habitación archivada (409). */
/** 27-nov: establishmentId solo en hogares y de un establecimiento activo de la organización (400). */
export class EstablishmentNotInOrgError extends Error {
  constructor() {
    super("Establishment does not belong to this residential organization");
    this.name = "EstablishmentNotInOrgError";
  }
}

/**
 * 27-nov (decisión B de Rafa): el turno de «Todo el establecimiento» solo existe con HOGAR_CALENDARIO encendido en el
 * hogar. Apagado, la API responde como el resto de rutas del calendario (404 FEATURE_NOT_ENABLED) y no crea nada; el
 * turno para una persona residente no cambia.
 */
/** 181 (hogares): con HOGAR_PONCHES encendido, todo turno es del establecimiento, que es el que admite ponches. */
export class ResidentialUseEstablishmentShiftError extends Error {
  constructor() {
    super("RESIDENTIAL_USE_ESTABLISHMENT_SHIFT");
    this.name = "ResidentialUseEstablishmentShiftError";
  }
}

export class EstablishmentShiftsNotEnabledError extends Error {
  constructor() {
    super("Establishment shifts require HOGAR_CALENDARIO");
    this.name = "EstablishmentShiftsNotEnabledError";
  }
}

export class ResidentialShiftTargetError extends Error {
  constructor(public readonly code: "RESIDENTIAL_ESTABLISHMENT_CLOSED" | "RESIDENTIAL_ROOM_ARCHIVED") {
    super(code);
    this.name = "ResidentialShiftTargetError";
  }
}

export class RoomNotInOrgError extends Error {
  constructor() {
    super("ROOM_NOT_IN_ORGANIZATION");
    this.name = "RoomNotInOrgError";
  }
}
/**
 * See the identical guard in observations.service.ts/incidents.service.ts
 * for the full rationale: migration 038 grants Family row-level SELECT
 * access to shifts for recipients they're authorized for, so the raw
 * listShifts/getShift endpoints must reject Family-only callers and point
 * them at listFamilyShifts (which additionally omits internal detail like
 * assignment_count/room_id).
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

// Whitelist -- organization_id is NEVER read from the body, for create or
// update, matching the same pattern used for care_recipients. A shift must
// target a recipient (home care) or a room (residential) -- schema's own
// CHECK constraint requires at least one; we validate the same rule here
// before touching SQL, for a clean 400 instead of a raw constraint error.
export const createShiftSchema = z
  .object({
    careRecipientId: z.string().uuid().optional(),
    roomId: z.string().uuid().optional(),
    /** 27-nov (hogares): turno del establecimiento sin residente concreto. El servidor lo lleva a su habitación técnica. */
    establishmentId: z.string().uuid().optional(),
    scheduledStart: z.string().datetime(),
    scheduledEnd: z.string().datetime(),
    requiredRole: z.string().trim().min(1).max(80).optional(),
    /** Gate 6: confirmed service address (one of the person's addresses). Defaults to the primary one. */
    serviceLocationId: z.string().uuid().optional(),
  })
  .refine((d) => d.careRecipientId || d.roomId || d.establishmentId, {
    message: "Either careRecipientId (home care), roomId or establishmentId (residential) is required",
  })
  .refine((d) => !d.establishmentId || (!d.careRecipientId && !d.roomId), {
    message: "establishmentId is a shift for the whole establishment: no careRecipientId or roomId",
  })
  .refine((d) => new Date(d.scheduledStart).getTime() < new Date(d.scheduledEnd).getTime(), {
    message: "scheduledStart must be strictly before scheduledEnd",
  });
export type CreateShiftInput = z.infer<typeof createShiftSchema>;

const updateShiftSchema = z
  .object({
    scheduledStart: z.string().datetime(),
    scheduledEnd: z.string().datetime(),
    status: z.enum(["unassigned", "confirmed", "in_progress", "completed"]), // 'cancelled' only via the dedicated cancel action
    requiredRole: z.string().trim().min(1).max(80),
  })
  .partial()
  .refine((d) => Object.keys(d).length > 0, { message: "At least one field required" });
export type UpdateShiftInput = z.infer<typeof updateShiftSchema>;
export { updateShiftSchema };

export interface ShiftRow {
  id: string;
  organization_id: string;
  care_recipient_id: string | null;
  room_id: string | null;
  scheduled_start: string;
  scheduled_end: string;
  required_role: string;
  service_location_id?: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  assignment_id?: string;
  assignment_response_status?: "pending" | "accepted";
  care_recipient_display_name?: string | null;
  /** 154: an active closure without service exists (managers only). */
  closed_without_service?: boolean;
  /** Municipality of the service (never the address); own shifts only (134). */
  service_municipality?: string | null;
  /** 181: own shifts only — attendance is recorded with punches (home with HOGAR_PONCHES), not «Comenzar / Finalizar». */
  punch_mode?: boolean;
}

export async function createShift(
  userId: string,
  organizationId: string,
  input: CreateShiftInput
): Promise<ShiftRow> {
  // Defense in depth: never trust that the route layer's Zod refine was
  // the only thing standing between an invalid time range and the
  // database -- re-check here too, exactly like every other check in this
  // function, so calling this service directly (bypassing the route) can
  // never create start >= end.
  if (new Date(input.scheduledStart).getTime() >= new Date(input.scheduledEnd).getTime()) {
    throw new InvalidShiftTimesError();
  }
  return withTenantContext({ userId, organizationId }, async (trx) => {
    // Agency managers, or the administrator of the person's establishment.
    if (!(await canManageScheduleFor(trx, input.careRecipientId))) throw new ShiftUpdateForbiddenError();
    return insertShiftInTransaction(trx, organizationId, input);
  });
}

/**
 * Shift creation rules of Turnos (recipient/room must belong to the agency)
 * and the insert, on a transaction the caller already opened with
 * withTenantContext(). Used by POST .../shifts and by SmartMatch "Crear turno".
 */
export async function insertShiftInTransaction(
  trx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  organizationId: string,
  input: CreateShiftInput
): Promise<ShiftRow> {
  if (new Date(input.scheduledStart).getTime() >= new Date(input.scheduledEnd).getTime()) {
    throw new InvalidShiftTimesError();
  }
  {
    // 27-nov (hogares): turno del establecimiento sin residente. Solo hogares; se resuelve a su habitación técnica, que
    // nunca sale en ninguna respuesta (las filas devuelven room_id NULL y el nombre del establecimiento).
    let technicalRoomId: string | null = null;
    if (input.establishmentId) {
      const t = await sql<{ room_id: string }>`
        SELECT t.room_id FROM establishment_technical_rooms t JOIN locations l ON l.id = t.location_id
        WHERE t.location_id = ${input.establishmentId} AND l.organization_id = ${organizationId}
          AND l.archived_at IS NULL AND app_org_is_residential(${organizationId}::uuid) LIMIT 1
      `.execute(trx);
      if (!t.rows[0]) throw new EstablishmentNotInOrgError();
      const enabled = await sql<{ on: boolean }>`SELECT app_org_feature_enabled(${organizationId}::uuid, 'HOGAR_CALENDARIO') AS on`.execute(trx);
      if (enabled.rows[0]?.on !== true) throw new EstablishmentShiftsNotEnabledError();
      technicalRoomId = t.rows[0].room_id;
    }
    if (!technicalRoomId) {
      const punchMode = await sql<{ on: boolean }>`
        SELECT app_org_is_residential(${organizationId}::uuid) AND app_org_feature_enabled(${organizationId}::uuid, 'HOGAR_PONCHES') AS on`.execute(trx);
      if (punchMode.rows[0]?.on === true) throw new ResidentialUseEstablishmentShiftError();
    }
    if (input.careRecipientId) {
      const check = await sql<{ id: string }>`
        SELECT id FROM care_recipients WHERE id = ${input.careRecipientId} AND organization_id = ${organizationId} LIMIT 1
      `.execute(trx);
      if (!check.rows[0]) throw new RecipientNotInOrgError();
    }
    if (input.roomId) {
      // 171: la habitación técnica de un hogar no se usa desde la ruta genérica (solo el calendario de hogares, F2).
      const check = await sql<{ id: string }>`
        SELECT id FROM rooms WHERE id = ${input.roomId} AND organization_id = ${organizationId} AND NOT app_is_technical_room(id) LIMIT 1
      `.execute(trx);
      if (!check.rows[0]) throw new RoomNotInOrgError();
    }
    // 171: en hogares, bloquea el establecimiento (frente a un cierre simultáneo) y exige que siga abierto y que la
    // habitación esté activa. Fuera de hogares no hace nada.
    if (input.roomId || input.careRecipientId || technicalRoomId) {
      const target = await sql<{ state: string }>`
        SELECT app_residential_shift_target_state(${technicalRoomId ?? input.roomId ?? null}::uuid, ${input.careRecipientId ?? null}::uuid) AS state
      `.execute(trx);
      const state = target.rows[0]?.state;
      if (state === "establishment_closed") throw new ResidentialShiftTargetError("RESIDENTIAL_ESTABLISHMENT_CLOSED");
      if (state === "room_archived") throw new ResidentialShiftTargetError("RESIDENTIAL_ROOM_ARCHIVED");
    }

    const serviceLocationId = input.careRecipientId
      ? await resolveShiftLocationInTransaction(trx, organizationId, input.careRecipientId, input.serviceLocationId)
      : null;
    const result = await sql<ShiftRow>`
      INSERT INTO shifts (organization_id, care_recipient_id, room_id, scheduled_start, scheduled_end, required_role, service_location_id)
      VALUES (${organizationId}, ${input.careRecipientId ?? null}, ${technicalRoomId ?? input.roomId ?? null}, ${input.scheduledStart}, ${input.scheduledEnd}, ${input.requiredRole ?? "Cuidador/a"}, ${serviceLocationId})
      RETURNING id, organization_id, care_recipient_id, CASE WHEN app_is_technical_room(room_id) THEN NULL ELSE room_id END AS room_id, scheduled_start, scheduled_end, required_role, service_location_id, status, created_at, updated_at
    `.execute(trx);
    return result.rows[0];
  }
}

export interface ListShiftsFilter {
  dateFrom?: string;
  dateTo?: string;
  status?: string;
  careRecipientId?: string;
  coverage?: "covered" | "uncovered";
}

export async function listShifts(userId: string, organizationId: string, filter: ListShiftsFilter = {}) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertStaffCaller(trx);
    // Managers see the whole schedule; caregivers only shifts they are assigned to (same rule as RLS).
    const conditions = [sql`s.organization_id = ${organizationId}`, sql`(app_is_org_manager() OR app_worker_has_shift_assignment(s.id))`];
    if (filter.dateFrom) conditions.push(sql`s.scheduled_start >= ${filter.dateFrom}`);
    if (filter.dateTo) conditions.push(sql`s.scheduled_start <= ${filter.dateTo}`);
    if (filter.status) conditions.push(sql`s.status = ${filter.status}`);
    if (filter.careRecipientId) conditions.push(sql`s.care_recipient_id = ${filter.careRecipientId}`);

    const whereClause = sql.join(conditions, sql` AND `);

    // Coverage is derived, never a client-supplied boolean: a shift is
    // "covered" if it has at least one row in assignments, "uncovered" if
    // it has none. Cancelled shifts are excluded from the uncovered set --
    // there's nothing left to cover.
    let havingClause = sql``;
    if (filter.coverage === "uncovered") {
      havingClause = sql`HAVING count(a.id) = 0 AND s.status != 'cancelled'`;
    } else if (filter.coverage === "covered") {
      havingClause = sql`HAVING count(a.id) > 0`;
    }

    const result = await sql<ShiftRow & { assignment_count: number }>`
      SELECT s.id, s.organization_id, s.care_recipient_id, CASE WHEN app_is_technical_room(s.room_id) THEN NULL ELSE s.room_id END AS room_id, s.scheduled_start, s.scheduled_end, s.required_role,
             s.service_location_id, s.status, s.created_at, s.updated_at, count(a.id)::int as assignment_count,
             -- 154: visual «Cerrado sin servicio» (managers only: RLS hides closures from caregivers).
             EXISTS (SELECT 1 FROM shift_attention_closures c WHERE c.shift_id = s.id AND c.rectified_at IS NULL) AS closed_without_service,
             -- 172 (hogares F2): un turno del calendario se presenta como del establecimiento (nunca la habitación técnica).
             (SELECT l.name FROM establishment_technical_rooms t JOIN locations l ON l.id = t.location_id WHERE t.room_id = s.room_id) AS establishment_name
      FROM shifts s
      LEFT JOIN assignments a ON a.shift_id = s.id AND a.response_status IN ('pending', 'accepted')
        -- 210 (DUET-A-006): a future shift is not covered by a caregiver whose membership is no longer active
        -- (past shifts keep counting as they were, so history does not change).
        AND (s.scheduled_start <= now() OR EXISTS (
          SELECT 1 FROM organization_worker_memberships owm
          WHERE owm.id = a.organization_worker_membership_id AND owm.organization_id = a.organization_id AND owm.status = 'active'))
      WHERE ${whereClause}
      GROUP BY s.id
      ${havingClause}
      ORDER BY s.scheduled_start
    `.execute(trx);
    return result.rows;
  });
}

/**
 * PR B (paginación, 18-dic-2026): la misma lista que listShifts, por páginas. Mismas condiciones de autorización
 * (assertStaffCaller; gestor o turno asignado), mismo contexto RLS, mismas columnas y filtros; solo añade:
 *   - orden estable (scheduled_start, id) y cursor estrictamente posterior → sin duplicados ni omisiones;
 *   - LIMIT (máximo SHIFT_PAGE_MAX) con una fila de más para saber si hay otra página;
 *   - open: la regla de «turno operativo» de la lista de la agencia (ni completado ni cancelado; en curso o sin terminar).
 * listShifts (sin paginar) no cambia.
 */
export async function listShiftsPage(userId: string, organizationId: string, filter: ListShiftsFilter, page: ShiftPageQuery) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertStaffCaller(trx);
    const conditions = [sql`s.organization_id = ${organizationId}`, sql`(app_is_org_manager() OR app_worker_has_shift_assignment(s.id))`];
    if (page.dateFrom) conditions.push(sql`s.scheduled_start >= ${page.dateFrom}`);
    if (page.dateTo) conditions.push(sql`s.scheduled_start <= ${page.dateTo}`);
    if (filter.status) conditions.push(sql`s.status = ${filter.status}`);
    if (filter.careRecipientId) conditions.push(sql`s.care_recipient_id = ${filter.careRecipientId}`);
    if (page.open) conditions.push(sql`s.status NOT IN ('completed', 'cancelled') AND (s.status = 'in_progress' OR s.scheduled_end > now())`);
    if (page.cursor) conditions.push(sql`(s.scheduled_start, s.id) > (${page.cursor.start}::timestamptz, ${page.cursor.id}::uuid)`);
    const whereClause = sql.join(conditions, sql` AND `);
    let havingClause = sql``;
    if (filter.coverage === "uncovered") havingClause = sql`HAVING count(a.id) = 0 AND s.status != 'cancelled'`;
    else if (filter.coverage === "covered") havingClause = sql`HAVING count(a.id) > 0`;
    const limit = Math.min(Math.max(1, page.limit), SHIFT_PAGE_MAX);

    // Sin filtro de cobertura: primero la página de turnos (ORDER BY … LIMIT, que puede parar pronto), luego los
    // datos de cada turno; assignment_count se cuenta por turno (el mismo valor que el LEFT JOIN … count(a.id)).
    // Con filtro de cobertura (depende de las asignaciones) se usa la forma agrupada, para no cambiar el resultado.
    const result = filter.coverage
      ? await sql<ShiftRow & { assignment_count: number; cursor_start: string }>`
      SELECT s.id, s.organization_id, s.care_recipient_id, CASE WHEN app_is_technical_room(s.room_id) THEN NULL ELSE s.room_id END AS room_id, s.scheduled_start, s.scheduled_end, s.required_role,
             s.service_location_id, s.status, s.created_at, s.updated_at, count(a.id)::int as assignment_count,
             EXISTS (SELECT 1 FROM shift_attention_closures c WHERE c.shift_id = s.id AND c.rectified_at IS NULL) AS closed_without_service,
             (SELECT l.name FROM establishment_technical_rooms t JOIN locations l ON l.id = t.location_id WHERE t.room_id = s.room_id) AS establishment_name,
             s.scheduled_start::text AS cursor_start
      FROM shifts s
      LEFT JOIN assignments a ON a.shift_id = s.id AND a.response_status IN ('pending', 'accepted')
        -- 210 (DUET-A-006), igual que listShifts: un turno futuro no queda cubierto por una cuidadora cuya membresía
        -- ya no está activa (los turnos pasados cuentan como antes, así que el historial no cambia).
        AND (s.scheduled_start <= now() OR EXISTS (
          SELECT 1 FROM organization_worker_memberships owm
          WHERE owm.id = a.organization_worker_membership_id AND owm.organization_id = a.organization_id AND owm.status = 'active'))
      WHERE ${whereClause}
      GROUP BY s.id
      ${havingClause}
      ORDER BY s.scheduled_start, s.id
      LIMIT ${limit + 1}
    `.execute(trx)
      : await sql<ShiftRow & { assignment_count: number; cursor_start: string }>`
      SELECT s.id, s.organization_id, s.care_recipient_id, CASE WHEN app_is_technical_room(s.room_id) THEN NULL ELSE s.room_id END AS room_id, s.scheduled_start, s.scheduled_end, s.required_role,
             s.service_location_id, s.status, s.created_at, s.updated_at,
             (SELECT count(a.id)::int FROM assignments a WHERE a.shift_id = s.id AND a.response_status IN ('pending', 'accepted')
               -- 210 (DUET-A-006): misma regla de cobertura que listShifts.
               AND (s.scheduled_start <= now() OR EXISTS (
                 SELECT 1 FROM organization_worker_memberships owm
                 WHERE owm.id = a.organization_worker_membership_id AND owm.organization_id = a.organization_id AND owm.status = 'active'))) AS assignment_count,
             EXISTS (SELECT 1 FROM shift_attention_closures c WHERE c.shift_id = s.id AND c.rectified_at IS NULL) AS closed_without_service,
             (SELECT l.name FROM establishment_technical_rooms t JOIN locations l ON l.id = t.location_id WHERE t.room_id = s.room_id) AS establishment_name,
             s.scheduled_start::text AS cursor_start
      FROM (
        SELECT s.* FROM shifts s
        WHERE ${whereClause}
        ORDER BY s.scheduled_start, s.id
        LIMIT ${limit + 1}
      ) s
      ORDER BY s.scheduled_start, s.id
    `.execute(trx);
    const rows = result.rows.slice(0, limit);
    const last = rows[rows.length - 1];
    const nextCursor = result.rows.length > limit && last ? encodeShiftCursor({ start: last.cursor_start, id: last.id }) : null;
    return { shifts: rows.map(({ cursor_start: _c, ...shift }) => shift), nextCursor };
  });
}

/**
 * "Mis turnos" para el worker autenticado -- resuelve el worker desde el
 * userId del token (NUNCA aceptado del cliente), igual que ya hace
 * verification.service.ts para check-in/check-out. Un solo JOIN, sin
 * N+1: solo devuelve shifts que tienen una assignment activa para ESE
 * worker en ESA organización. No modifica ni depende de ningún cambio a
 * la RLS de `shifts` -- es una consulta más restrictiva por encima de
 * ella, tal como ya hacía listShifts con sus propios filtros.
 */
export async function listMyShifts(userId: string, organizationId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const workerRow = await sql<{ id: string }>`
      SELECT id FROM workers WHERE user_id = ${userId} LIMIT 1
    `.execute(trx);
    const workerId = workerRow.rows[0]?.id;
    if (!workerId) throw new WorkerNotLinkedError();

    const result = await sql<ShiftRow>`
      SELECT s.id, s.organization_id, s.care_recipient_id, CASE WHEN app_is_technical_room(s.room_id) THEN NULL ELSE s.room_id END AS room_id, s.scheduled_start, s.scheduled_end, s.required_role,
             s.status, s.created_at, s.updated_at, a.id AS assignment_id,
             a.response_status AS assignment_response_status,
             -- Only a name and the municipality (migration 134): the full name once she
             -- accepted, a short one (preferred name, or first name + initial) while the
             -- assignment is pending. Never the rest of the person's profile or the address.
             prev.display_name AS care_recipient_display_name,
             prev.municipality AS service_municipality,
             -- 172 (hogares F2): turno del establecimiento (nunca la habitación técnica).
             (SELECT l.name FROM establishment_technical_rooms t JOIN locations l ON l.id = t.location_id WHERE t.room_id = s.room_id) AS establishment_name,
             -- 181: el turno se registra con ponches (hogar con HOGAR_PONCHES); el portal ofrece «Ponchar» en lugar de «Comenzar».
             app_residential_shift_punch_mode(s.id) AS punch_mode
      FROM shifts s
      JOIN assignments a
        ON a.shift_id = s.id
      JOIN organization_worker_memberships owm
        ON owm.id = a.organization_worker_membership_id
       AND owm.status = 'active'
      LEFT JOIN LATERAL app_my_shift_preview(s.id) prev ON true
      WHERE s.organization_id = ${organizationId}
        AND owm.worker_id = ${workerId}
        AND a.response_status IN ('pending', 'accepted')
      ORDER BY s.scheduled_start
    `.execute(trx);
    return result.rows;
  });
}

export interface FamilyShiftSummary {
  id: string;
  careRecipientId: string;
  scheduledStart: string;
  scheduledEnd: string;
  status: string;
  checkedInAt: string | null;
  checkedOutAt: string | null;
  /** Gate 7: «En camino» state (null for visits far from today). */
  journey: JourneyState | null;
  caregiver: {
    displayName: string;
    credentials: Array<{
      typeCode: string;
      typeName: string;
      expiresAt: string | null;
    }>;
  } | null;
}

/**
 * Family-safe view: schedule window + shift status + a derived
 * checked-in/checked-out summary (timestamps only, taken from
 * verification_events). Deliberately never returns GPS coordinates or the
 * verification method code -- those are internal operational detail, not
 * something Family needs ("Family debe poder ver estado/resumen
 * permitido, no necesariamente toda la información operativa interna").
 * Handles both direct home-care linkage (shifts.care_recipient_id) and
 * residential room-based linkage (shifts.room_id resolved via
 * app_recipient_room_id), matching the same dual-linkage pattern already
 * used by worker assignment checks (030) and the family timeline (033).
 */
export async function listFamilyShifts(
  userId: string,
  organizationId: string,
  careRecipientId: string
): Promise<FamilyShiftSummary[]> {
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
    if (!relationship.rows[0]) throw new RecipientNotInOrgError();
    // 177 (hogares F5, D5): en un hogar la familia no ve turnos, horarios, asistencia ni credenciales del personal.
    const residential = await sql<{ r: boolean }>`SELECT app_org_is_residential(${organizationId}::uuid) AS r`.execute(trx);
    if (residential.rows[0]?.r) return [];

    const result = await sql<{
      id: string;
      scheduled_start: string;
      scheduled_end: string;
      status: string;
      checked_in_at: string | null;
      checked_out_at: string | null;
      caregiver_display_name: string | null;
      caregiver_credentials: Array<{
        typeCode: string;
        typeName: string;
        expiresAt: string | null;
      }>;
    }>`
      SELECT s.id, s.scheduled_start, s.scheduled_end, s.status,
             (SELECT min(ve.occurred_at) FROM verification_events ve WHERE ve.shift_id = s.id AND ve.event_type = 'check_in') as checked_in_at,
             (SELECT max(ve.occurred_at) FROM verification_events ve WHERE ve.shift_id = s.id AND ve.event_type = 'check_out') as checked_out_at,
             assigned_worker.display_name AS caregiver_display_name,
             COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                 'typeCode', ct.code,
                 'typeName', ct.name,
                 'expiresAt', c.expires_at
               ) ORDER BY ct.name)
               FROM credentials c
               JOIN credential_types ct ON ct.id = c.credential_type_id
               WHERE c.worker_id = assigned_worker.worker_id
                 AND c.status = 'active'
                 AND (c.expires_at IS NULL OR c.expires_at >= current_date)
                 AND EXISTS (
                   SELECT 1 FROM organization_credential_reviews ocr
                   WHERE ocr.credential_id = c.id
                     AND ocr.organization_id = ${organizationId}
                     AND ocr.review_status = 'approved'
                 )
             ), '[]'::jsonb) AS caregiver_credentials
      FROM shifts s
      LEFT JOIN LATERAL (
        SELECT w.id AS worker_id, COALESCE(w.display_name, 'Cuidador asignado') AS display_name
        FROM assignments a
        JOIN organization_worker_memberships owm
          ON owm.id = a.organization_worker_membership_id
         AND owm.organization_id = a.organization_id
         AND owm.status = 'active'
        JOIN workers w ON w.id = owm.worker_id
        WHERE a.shift_id = s.id
          AND a.organization_id = ${organizationId}
          AND a.response_status = 'accepted'
          AND (a.care_recipient_id IS NULL OR a.care_recipient_id = ${careRecipientId})
        ORDER BY a.created_at DESC
        LIMIT 1
      ) assigned_worker ON true
      WHERE s.organization_id = ${organizationId}
        AND (s.care_recipient_id = ${careRecipientId} OR s.room_id = app_recipient_room_id(${careRecipientId}))
      ORDER BY s.scheduled_start DESC
    `.execute(trx);
    // Gate 7: journey state for the visits around today (derived in the database;
    // families never get the review flag, a location or an estimated time).
    const nearby = result.rows.filter((r) => {
      const t = new Date(r.scheduled_start).getTime();
      return t > Date.now() - 36 * 3600_000 && t < Date.now() + 48 * 3600_000;
    });
    const journeys = new Map<string, JourneyState>();
    const enCamino = await sql<{ on: boolean }>`SELECT app_org_feature_enabled(${organizationId}::uuid, 'EN_CAMINO') AS on`.execute(trx);
    if (enCamino.rows[0]?.on) {
      for (const [id, st] of await journeyStates(trx, nearby.map((r) => r.id))) journeys.set(id, toJourney(st, false));
    }
    return result.rows.map((r) => ({
      id: r.id,
      careRecipientId,
      scheduledStart: r.scheduled_start,
      scheduledEnd: r.scheduled_end,
      status: r.status,
      checkedInAt: r.checked_in_at,
      checkedOutAt: r.checked_out_at,
      journey: journeys.get(r.id) ?? null,
      caregiver: r.caregiver_display_name
        ? { displayName: r.caregiver_display_name, credentials: r.caregiver_credentials ?? [] }
        : null,
    }));
  });
}

export async function getShift(userId: string, organizationId: string, shiftId: string) {
  assertUuid(shiftId, "shiftId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertStaffCaller(trx);
    const result = await sql<ShiftRow>`
      SELECT id, organization_id, care_recipient_id, CASE WHEN app_is_technical_room(room_id) THEN NULL ELSE room_id END AS room_id, scheduled_start, scheduled_end, required_role, service_location_id, status, created_at, updated_at,
             -- 172: turno del calendario de un hogar → del establecimiento.
             (SELECT l.name FROM establishment_technical_rooms t JOIN locations l ON l.id = t.location_id WHERE t.room_id = shifts.room_id) AS establishment_name,
             EXISTS (SELECT 1 FROM shift_attention_closures c WHERE c.shift_id = shifts.id AND c.rectified_at IS NULL) AS closed_without_service
      FROM shifts
      WHERE id = ${shiftId} AND organization_id = ${organizationId}
        AND (app_is_org_manager() OR app_worker_has_shift_assignment(shifts.id))
      LIMIT 1
    `.execute(trx);
    if (!result.rows[0]) throw new ShiftNotFoundError();
    return result.rows[0];
  });
}

export async function updateShift(
  userId: string,
  organizationId: string,
  shiftId: string,
  input: UpdateShiftInput
): Promise<ShiftRow> {
  assertUuid(shiftId, "shiftId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const managerCheck = await sql<{ is_manager: boolean }>`SELECT app_is_org_manager() AS is_manager`.execute(trx);
    if (!managerCheck.rows[0]?.is_manager) throw new ShiftUpdateForbiddenError();
    if (input.scheduledStart !== undefined && input.scheduledEnd !== undefined) {
      if (new Date(input.scheduledStart).getTime() >= new Date(input.scheduledEnd).getTime()) {
        throw new InvalidShiftTimesError();
      }
    } else if (input.scheduledStart !== undefined || input.scheduledEnd !== undefined) {
      // Need the other bound from DB to validate consistently.
      const current = await sql<{ scheduled_start: string; scheduled_end: string }>`
        SELECT scheduled_start, scheduled_end FROM shifts WHERE id = ${shiftId} AND organization_id = ${organizationId} LIMIT 1
      `.execute(trx);
      if (!current.rows[0]) throw new ShiftNotFoundError();
      const newStart = input.scheduledStart ? new Date(input.scheduledStart) : new Date(current.rows[0].scheduled_start);
      const newEnd = input.scheduledEnd ? new Date(input.scheduledEnd) : new Date(current.rows[0].scheduled_end);
      if (newStart.getTime() >= newEnd.getTime()) throw new InvalidShiftTimesError();
    }

    const fragments = [];
    if (input.scheduledStart !== undefined) fragments.push(sql`scheduled_start = ${input.scheduledStart}`);
    if (input.scheduledEnd !== undefined) fragments.push(sql`scheduled_end = ${input.scheduledEnd}`);
    if (input.status !== undefined) fragments.push(sql`status = ${input.status}`);
    if (input.requiredRole !== undefined) fragments.push(sql`required_role = ${input.requiredRole}`);
    fragments.push(sql`updated_at = now()`);

    await sql`SAVEPOINT shift_update`.execute(trx);
    const result = await sql<ShiftRow>`
      UPDATE shifts
      SET ${sql.join(fragments, sql`, `)}
      WHERE id = ${shiftId} AND organization_id = ${organizationId}
      RETURNING id, organization_id, care_recipient_id, CASE WHEN app_is_technical_room(room_id) THEN NULL ELSE room_id END AS room_id, scheduled_start, scheduled_end, required_role, status, created_at, updated_at
    `.execute(trx).catch(async (error: { message?: string }) => {
      // Guards in migration 107: a cancelled shift never comes back; a visit whose
      // journey/arrival started cannot be moved (cancel and create a new one instead).
      const m = /SHIFT_[A-Z_]+_LOCKED|SHIFT_STATUS_[A-Z_]+/.exec(error?.message ?? "");
      if (m) { await sql`ROLLBACK TO SAVEPOINT shift_update`.execute(trx); throw new ShiftStateLockedError(m[0]); }
      throw error;
    });
    if (!result.rows[0]) throw new ShiftNotFoundError();
    return result.rows[0];
  });
}

/**
 * Cancellation: sets status='cancelled'. Never deletes the row, never
 * deletes its assignments or assignment_history -- those remain exactly as
 * they were, preserving history. New assignments against a cancelled shift
 * are rejected at the assignment layer (see assignments.service.ts).
 */
export async function cancelShift(userId: string, organizationId: string, shiftId: string): Promise<ShiftRow> {
  assertUuid(shiftId, "shiftId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const managerCheck = await sql<{ is_manager: boolean }>`
      SELECT app_is_org_manager() AS is_manager
    `.execute(trx);
    if (!managerCheck.rows[0]?.is_manager) throw new ShiftCancellationForbiddenError();

    const result = await sql<ShiftRow>`
      UPDATE shifts
      SET status = 'cancelled', updated_at = now()
      WHERE id = ${shiftId}
        AND organization_id = ${organizationId}
        AND status IN ('unassigned', 'confirmed')
        AND scheduled_start > now()
      RETURNING id, organization_id, care_recipient_id, CASE WHEN app_is_technical_room(room_id) THEN NULL ELSE room_id END AS room_id, scheduled_start,
                scheduled_end, required_role, status, created_at, updated_at
    `.execute(trx);
    if (result.rows[0]) {
      await sql`
        WITH cancelled_campaigns AS (
          UPDATE coverage_campaigns
          SET status = 'cancelled', next_wave_at = NULL, updated_at = now()
          WHERE organization_id = ${organizationId}
            AND shift_id = ${shiftId}
            AND status = 'open'
          RETURNING id
        )
        UPDATE coverage_offers
        SET response_status = 'withdrawn', responded_at = now()
        WHERE coverage_campaign_id IN (SELECT id FROM cancelled_campaigns)
          AND response_status IN ('pending', 'queued')
      `.execute(trx);
      return result.rows[0];
    }

    const existing = await sql<{ id: string }>`
      SELECT id FROM shifts
      WHERE id = ${shiftId} AND organization_id = ${organizationId}
      LIMIT 1
    `.execute(trx);
    if (!existing.rows[0]) throw new ShiftNotFoundError();
    throw new ShiftCannotBeCancelledError();
  });
}

export interface CoverageSummary {
  total: number;
  covered: number;
  uncovered: number;
  cancelled: number;
}

export async function getCoverageSummary(userId: string, organizationId: string): Promise<CoverageSummary> {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertStaffCaller(trx);
    // Agency-wide counts: managers only.
    if (!(await isOrgManager(trx))) throw new ShiftUpdateForbiddenError();
    const result = await sql<{ total: number; covered: number; uncovered: number; cancelled: number }>`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE assignment_count > 0)::int AS covered,
        count(*) FILTER (WHERE assignment_count = 0 AND status != 'cancelled')::int AS uncovered,
        count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
      FROM (
        SELECT s.id, s.status, count(a.id) as assignment_count
        FROM shifts s
        LEFT JOIN assignments a ON a.shift_id = s.id
          -- 210 (DUET-A-006): a future shift is not covered by a caregiver whose membership is no longer active
          -- (past shifts keep counting as they were, so history does not change).
          AND (s.scheduled_start <= now() OR EXISTS (
            SELECT 1 FROM organization_worker_memberships owm
            WHERE owm.id = a.organization_worker_membership_id AND owm.organization_id = a.organization_id AND owm.status = 'active'))
        WHERE s.organization_id = ${organizationId}
        GROUP BY s.id
      ) sub
    `.execute(trx);
    return result.rows[0];
  });
}

// ------------------------------------------------------------------ 135: exceptional correction

export const scheduleCorrectionSchema = z.object({
  scheduledStart: z.string().datetime(),
  scheduledEnd: z.string().datetime(),
  reason: z.string().trim().min(10).max(500),
}).strict();
export type ScheduleCorrectionInput = z.infer<typeof scheduleCorrectionSchema>;

export class ShiftCorrectionError extends Error {
  constructor(public readonly code: string, public readonly status: number) { super(code); this.name = "ShiftCorrectionError"; }
}

/**
 * Exceptional schedule correction once the shift has started (migration 135):
 * administrators only, with a reason. The database function records the
 * correction (append-only), the audit row and the notice, and never touches
 * check-in / check-out / arrival records.
 */
export async function correctShiftSchedule(userId: string, organizationId: string, shiftId: string, input: ScheduleCorrectionInput) {
  assertUuid(shiftId, "shiftId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{ id: string }>`
        SELECT app_correct_shift_schedule(${shiftId}::uuid, ${input.scheduledStart}::timestamptz, ${input.scheduledEnd}::timestamptz, ${input.reason}) AS id
      `.execute(trx);
      const shift = await sql<ShiftRow>`
        SELECT id, organization_id, care_recipient_id, room_id, scheduled_start, scheduled_end, required_role, status, created_at, updated_at
        FROM shifts WHERE id = ${shiftId} AND organization_id = ${organizationId}`.execute(trx);
      return { correctionId: r.rows[0]!.id, shift: shift.rows[0]! };
    } catch (error) {
      const m = /SHIFT_CORRECTION_[A-Z_]+|SHIFT_NOT_FOUND|SHIFT_STATUS_CANCELLED_IS_FINAL/.exec((error as { message?: string })?.message ?? "");
      if (!m) throw error;
      const status = m[0] === "SHIFT_CORRECTION_FORBIDDEN" ? 403 : m[0] === "SHIFT_NOT_FOUND" ? 404 : m[0] === "SHIFT_STATUS_CANCELLED_IS_FINAL" ? 409 : 400;
      throw new ShiftCorrectionError(m[0], status);
    }
  });
}

/** Correction history of one shift: agency managers only (RLS + explicit check). */
export async function listShiftScheduleCorrections(userId: string, organizationId: string, shiftId: string) {
  assertUuid(shiftId, "shiftId");
  return withTenantContext({ userId, organizationId }, async (trx) => {
    const manager = (await sql<{ ok: boolean }>`SELECT app_is_org_manager() AS ok`.execute(trx)).rows[0]?.ok;
    if (!manager) throw new ShiftUpdateForbiddenError();
    const r = await sql<{ id: string; previous_start: string; previous_end: string; new_start: string; new_end: string; reason: string; corrected_by_user_id: string | null; corrected_at: string }>`
      SELECT id, previous_start, previous_end, new_start, new_end, reason, corrected_by_user_id, corrected_at
      FROM shift_schedule_corrections WHERE shift_id = ${shiftId} AND organization_id = ${organizationId}
      ORDER BY corrected_at DESC`.execute(trx);
    return r.rows;
  });
}
