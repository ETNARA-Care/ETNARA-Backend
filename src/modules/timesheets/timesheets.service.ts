import { sql } from "kysely";
import { z } from "zod";
import { withTenantContext } from "../../context/tenantContext.js";
import { AGENCY_TIME_ZONE, recordFinanceEvent, recordFinancialAudit } from "../finance/financeEvents.js";

export class TimesheetForbiddenError extends Error {
  constructor() {
    super("TIMESHEET_FORBIDDEN");
    this.name = "TimesheetForbiddenError";
  }
}

/**
 * DUET-A-010 (separación de funciones): nobody sets their own pay rate or reviews their own timesheet,
 * whatever their role. Another manager of the agency has to do it. Migration 225 enforces the same rule
 * in the database. Answered as 403.
 */
export class SelfFinanceActionForbiddenError extends Error {
  constructor(code: "FINANCIAL_RATE_SELF_FORBIDDEN" | "TIMESHEET_SELF_REVIEW_FORBIDDEN") {
    super(code);
    this.name = "SelfFinanceActionForbiddenError";
  }
}

export class FinancialRateMembershipNotFoundError extends Error {
  constructor() {
    super("FINANCIAL_RATE_MEMBERSHIP_NOT_FOUND");
    this.name = "FinancialRateMembershipNotFoundError";
  }
}

export class TimesheetNotFoundError extends Error {
  constructor() {
    super("TIMESHEET_NOT_FOUND");
    this.name = "TimesheetNotFoundError";
  }
}

export class TimesheetAlreadyApprovedError extends Error {
  constructor() {
    super("TIMESHEET_ALREADY_APPROVED");
    this.name = "TimesheetAlreadyApprovedError";
  }
}

export class FinancialRateRequiredError extends Error {
  constructor() {
    super("FINANCIAL_RATE_REQUIRED");
    this.name = "FinancialRateRequiredError";
  }
}

/**
 * F0.1 (hogares, 25-nov-2026): «Horas del personal». En un RESIDENTIAL_CARE_HOME no existe la facturación: la tarifa
 * de facturación no se acepta (409 RESIDENTIAL_BILLING_NOT_AVAILABLE), se guarda en 0 (la base exige un valor) y las
 * respuestas la devuelven como null; el pago es solo una estimación (sin nómina, deducciones ni contribuciones).
 * Agencias: sin cambios (la tarifa de facturación sigue siendo obligatoria).
 */
export class ResidentialBillingNotAvailableError extends Error {
  constructor() { super("RESIDENTIAL_BILLING_NOT_AVAILABLE"); this.name = "ResidentialBillingNotAvailableError"; }
}
export class FinancialRateInvalidError extends Error {
  constructor() { super("INVALID_FINANCIAL_RATE_REQUEST"); this.name = "FinancialRateInvalidError"; }
}

/** ¿Es un hogar? Se consulta dentro del contexto de la organización (pertenencia ya verificada). */
export async function isResidentialOrganization(trx: unknown): Promise<boolean> {
  const r = await sql<{ residential: boolean }>`
    SELECT public.app_org_is_residential(NULLIF(current_setting('app.current_org_id', true), '')::uuid) AS residential
  `.execute(trx as never);
  return r.rows[0]?.residential === true;
}

export const financialRateSchema = z.object({
  payRateCents: z.number().int().min(0).max(100000),
  // Obligatoria para agencias (se comprueba en el servicio); en hogares no se acepta.
  billRateCents: z.number().int().min(0).max(100000).nullable().optional(),
  currency: z.literal("USD").default("USD"),
});

export const timesheetFiltersSchema = z.object({
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["pending", "approved", "disputed"]).optional(),
}).refine((value) => value.dateFrom <= value.dateTo, { message: "INVALID_DATE_RANGE" });

export const timesheetReviewSchema = z.object({
  decision: z.enum(["approved", "disputed"]),
  approvedMinutes: z.number().int().min(1).max(2880).optional(),
  note: z.string().trim().max(1000).optional(),
}).superRefine((value, context) => {
  if (value.decision === "disputed" && !value.note) {
    context.addIssue({ code: "custom", message: "DISPUTE_NOTE_REQUIRED", path: ["note"] });
  }
});

interface FinancialRateRow {
  membership_id: string;
  display_name: string | null;
  internal_role: string;
  membership_status: string;
  pay_rate_cents: number | null;
  bill_rate_cents: number | null;
  currency: string | null;
  updated_at: string | null;
}

interface TimesheetRow {
  id: string;
  organization_id: string;
  shift_id: string;
  assignment_id: string;
  organization_worker_membership_id: string;
  care_recipient_id: string | null;
  worker_name: string | null;
  worker_role: string;
  recipient_name: string | null;
  scheduled_start: string;
  scheduled_end: string;
  check_in_at: string;
  check_out_at: string;
  recorded_minutes: number;
  approved_minutes: number | null;
  pay_rate_cents_snapshot: number | null;
  bill_rate_cents_snapshot: number | null;
  currency: string;
  pay_amount_cents: number | null;
  bill_amount_cents: number | null;
  status: "pending" | "approved" | "disputed";
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  recorded_offline?: boolean;
  /** 200: real visit times; check_in_at/check_out_at are the part inside the shift. */
  actual_check_in_at?: string | null;
  actual_check_out_at?: string | null;
}

/** Hours, rates and pay periods are for organization administrators only (085). */
async function assertManager(trx: unknown): Promise<void> {
  const result = await sql<{ is_manager: boolean }>`SELECT app_is_org_admin() AS is_manager`.execute(trx as never);
  if (!result.rows[0]?.is_manager) throw new TimesheetForbiddenError();
}

export async function recordTimesheetFromCheckout(
  trx: unknown,
  input: {
    actorUserId: string;
    organizationId: string;
    shiftId: string;
    membershipId: string;
    checkInAt: string;
    checkOutAt: string;
  }
): Promise<void> {
  await sql`
    SELECT app_record_timesheet_from_checkout(
      ${input.actorUserId},
      ${input.organizationId},
      ${input.shiftId},
      ${input.membershipId},
      ${input.checkInAt}::timestamptz,
      ${input.checkOutAt}::timestamptz
    )
  `.execute(trx as never);
}

export async function listFinancialRates(userId: string, organizationId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertManager(trx);
    const residential = await isResidentialOrganization(trx);
    const result = await sql<FinancialRateRow>`
      SELECT
        membership.id AS membership_id,
        worker.display_name,
        membership.internal_role,
        membership.status AS membership_status,
        rate.pay_rate_cents,
        rate.bill_rate_cents,
        rate.currency,
        rate.updated_at
      FROM organization_worker_memberships membership
      JOIN workers worker ON worker.id = membership.worker_id
      LEFT JOIN worker_financial_rates rate
        ON rate.organization_worker_membership_id = membership.id
      WHERE membership.organization_id = ${organizationId}
      ORDER BY (membership.status = 'active') DESC, worker.display_name NULLS LAST, membership.internal_role
    `.execute(trx);
    return residential ? result.rows.map((row) => ({ ...row, bill_rate_cents: null })) : result.rows;
  });
}

export async function upsertFinancialRate(
  userId: string,
  organizationId: string,
  membershipId: string,
  input: z.infer<typeof financialRateSchema>
) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertManager(trx);
    const residential = await isResidentialOrganization(trx);
    const billRateCents = input.billRateCents ?? null;
    if (residential && billRateCents !== null && billRateCents !== 0) throw new ResidentialBillingNotAvailableError();
    if (!residential && billRateCents === null) throw new FinancialRateInvalidError();
    const storedBillRate = residential ? 0 : billRateCents;
    const membership = await sql<{ id: string; worker_user_id: string | null }>`
      SELECT owm.id, w.user_id AS worker_user_id
      FROM organization_worker_memberships owm JOIN workers w ON w.id = owm.worker_id
      WHERE owm.id = ${membershipId} AND owm.organization_id = ${organizationId}
      LIMIT 1
    `.execute(trx);
    if (!membership.rows[0]) throw new FinancialRateMembershipNotFoundError();
    if (membership.rows[0].worker_user_id === userId) throw new SelfFinanceActionForbiddenError("FINANCIAL_RATE_SELF_FORBIDDEN");

    const previous = await sql`
      SELECT pay_rate_cents, bill_rate_cents, currency
      FROM worker_financial_rates
      WHERE organization_worker_membership_id = ${membershipId}
    `.execute(trx);

    const saved = await sql<{
      organization_worker_membership_id: string;
      pay_rate_cents: number;
      bill_rate_cents: number;
      currency: string;
      updated_at: string;
    }>`
      INSERT INTO worker_financial_rates (
        organization_worker_membership_id, organization_id,
        pay_rate_cents, bill_rate_cents, currency,
        created_by_user_id, updated_by_user_id
      ) VALUES (
        ${membershipId}, ${organizationId},
        ${input.payRateCents}, ${storedBillRate}, ${input.currency},
        ${userId}, ${userId}
      )
      ON CONFLICT (organization_worker_membership_id) DO UPDATE SET
        pay_rate_cents = EXCLUDED.pay_rate_cents,
        bill_rate_cents = EXCLUDED.bill_rate_cents,
        currency = EXCLUDED.currency,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_at = now()
      RETURNING organization_worker_membership_id, pay_rate_cents, bill_rate_cents, currency, updated_at
    `.execute(trx);

    // 118: values go to finance_events (admin only); audit_log gets no amounts.
    await recordFinanceEvent(trx, {
      organizationId, actorUserId: userId, action: "WORKER_FINANCIAL_RATE_CHANGED",
      entityType: "organization_worker_membership", entityId: membershipId,
      previousValue: previous.rows[0] ?? null, newValue: saved.rows[0],
    });
    await recordFinancialAudit(trx, {
      organizationId, actorUserId: userId, action: "WORKER_FINANCIAL_RATE_CHANGED",
      entityType: "organization_worker_membership", entityId: membershipId,
    });

    return residential ? { ...saved.rows[0], bill_rate_cents: null } : saved.rows[0];
  });
}

// C9.05 / DUET-B-007: what is billed to the client never exceeds the recorded minutes (the part of
// the visit inside the shift), the same ceiling the invoice applies; minutes paid above it are the
// agency's cost. Sheets approved before migration 200 may hold a larger bill_amount_cents, so every
// place that shows or sums it (timesheet list and its total, payroll preview and close) reads it
// through this expression and they all show the amount that is actually billed.
export const billCapped = (t: string) =>
  sql.raw(
    `(CASE WHEN ${t}.bill_amount_cents IS NOT NULL AND ${t}.approved_minutes > ${t}.recorded_minutes AND ${t}.bill_rate_cents_snapshot IS NOT NULL THEN round(${t}.recorded_minutes * ${t}.bill_rate_cents_snapshot / 60.0)::int ELSE ${t}.bill_amount_cents END)`,
  );

export async function listTimesheets(
  userId: string,
  organizationId: string,
  filters: z.infer<typeof timesheetFiltersSchema>
) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertManager(trx);
    const residential = await isResidentialOrganization(trx);
    const result = await sql<TimesheetRow>`
      SELECT
        timesheet.id,
        timesheet.organization_id,
        timesheet.shift_id,
        timesheet.assignment_id,
        timesheet.organization_worker_membership_id,
        timesheet.care_recipient_id,
        worker.display_name AS worker_name,
        membership.internal_role AS worker_role,
        CASE WHEN recipient.id IS NULL THEN NULL
             ELSE trim(concat_ws(' ', recipient.first_name, recipient.last_name)) END AS recipient_name,
        shift.scheduled_start,
        shift.scheduled_end,
        timesheet.check_in_at,
        timesheet.check_out_at,
        timesheet.recorded_minutes,
        timesheet.approved_minutes,
        timesheet.pay_rate_cents_snapshot,
        timesheet.bill_rate_cents_snapshot,
        timesheet.currency,
        timesheet.pay_amount_cents,
        ${billCapped("timesheet")} AS bill_amount_cents,
        timesheet.status,
        timesheet.review_note,
        timesheet.reviewed_at,
        timesheet.created_at,
        timesheet.updated_at,
        -- Phase 12.4: the check-in or check-out of this visit was sent
        -- later because the caregiver had no signal.
        EXISTS (
          SELECT 1 FROM verification_events ve
          WHERE ve.shift_id = timesheet.shift_id
            AND ve.organization_worker_membership_id = timesheet.organization_worker_membership_id
            AND ve.recorded_offline
            -- 200: check_in_at/check_out_at may be the shift's limits; the real times are kept apart.
            AND ve.occurred_at IN (timesheet.check_in_at, timesheet.check_out_at,
                                   timesheet.actual_check_in_at, timesheet.actual_check_out_at)
        ) AS recorded_offline,
        -- DUET-B-007 (200): real times of the visit when they differ from the payable ones.
        timesheet.actual_check_in_at,
        timesheet.actual_check_out_at
      FROM timesheets timesheet
      JOIN organization_worker_memberships membership
        ON membership.id = timesheet.organization_worker_membership_id
      JOIN workers worker ON worker.id = membership.worker_id
      JOIN shifts shift ON shift.id = timesheet.shift_id
      LEFT JOIN care_recipients recipient ON recipient.id = timesheet.care_recipient_id
      WHERE timesheet.organization_id = ${organizationId}
        -- 118: Puerto Rico days, not the database session's (UTC) days.
        AND timesheet.check_in_at >= (${filters.dateFrom}::date)::timestamp AT TIME ZONE ${AGENCY_TIME_ZONE}
        AND timesheet.check_in_at < ((${filters.dateTo}::date + 1)::timestamp AT TIME ZONE ${AGENCY_TIME_ZONE})
        AND (${filters.status ?? null}::text IS NULL OR timesheet.status = ${filters.status ?? null}::text)
      ORDER BY timesheet.check_in_at DESC
    `.execute(trx);

    const rows = residential
      ? result.rows.map((row) => ({ ...row, bill_rate_cents_snapshot: null, bill_amount_cents: null }))
      : result.rows;
    return {
      timesheets: rows,
      summary: {
        recordedMinutes: rows.reduce((total, row) => total + Number(row.recorded_minutes), 0),
        approvedMinutes: rows.reduce((total, row) => total + Number(row.approved_minutes ?? 0), 0),
        pendingCount: rows.filter((row) => row.status === "pending").length,
        disputedCount: rows.filter((row) => row.status === "disputed").length,
        approvedPayCents: rows.reduce((total, row) => total + Number(row.pay_amount_cents ?? 0), 0),
        approvedBillCents: residential ? null : rows.reduce((total, row) => total + Number(row.bill_amount_cents ?? 0), 0),
      },
    };
  });
}

export async function reviewTimesheet(
  userId: string,
  organizationId: string,
  timesheetId: string,
  input: z.infer<typeof timesheetReviewSchema>
) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    await assertManager(trx);
    const residential = await isResidentialOrganization(trx);
    const existing = await sql<{
      id: string;
      status: string;
      organization_worker_membership_id: string;
      recorded_minutes: number;
      pay_rate_cents_snapshot: number | null;
      bill_rate_cents_snapshot: number | null;
      currency: string;
      review_note: string | null;
      approved_minutes: number | null;
      pay_amount_cents: number | null;
      bill_amount_cents: number | null;
      actual_minutes: number | null;
      worker_user_id: string | null;
    }>`
      SELECT id, status, organization_worker_membership_id, recorded_minutes,
             pay_rate_cents_snapshot, bill_rate_cents_snapshot, currency,
             review_note, approved_minutes, pay_amount_cents, bill_amount_cents,
             CASE WHEN actual_check_in_at IS NOT NULL AND actual_check_out_at IS NOT NULL
                  THEN ceil(extract(epoch FROM (actual_check_out_at - actual_check_in_at)) / 60)::int END AS actual_minutes,
             (SELECT w.user_id FROM organization_worker_memberships owm JOIN workers w ON w.id = owm.worker_id
               WHERE owm.id = timesheets.organization_worker_membership_id) AS worker_user_id
      FROM timesheets
      WHERE id = ${timesheetId} AND organization_id = ${organizationId}
      FOR UPDATE
    `.execute(trx);
    const current = existing.rows[0];
    if (!current) throw new TimesheetNotFoundError();
    if (current.status === "approved") throw new TimesheetAlreadyApprovedError();
    // DUET-A-010: approving or disputing one's own hours is never allowed.
    if (current.worker_user_id === userId) throw new SelfFinanceActionForbiddenError("TIMESHEET_SELF_REVIEW_FORBIDDEN");

    let saved;
    if (input.decision === "disputed") {
      saved = await sql`
        UPDATE timesheets SET
          status = 'disputed',
          approved_minutes = NULL,
          pay_amount_cents = NULL,
          bill_amount_cents = NULL,
          review_note = ${input.note},
          reviewed_by_user_id = ${userId},
          reviewed_at = now(),
          updated_at = now()
        WHERE id = ${timesheetId} AND organization_id = ${organizationId}
        RETURNING *
      `.execute(trx);
    } else {
      const rate = await sql<{ pay_rate_cents: number | null; bill_rate_cents: number | null; currency: string | null }>`
        SELECT pay_rate_cents, bill_rate_cents, currency
        FROM worker_financial_rates
        WHERE organization_worker_membership_id = ${current.organization_worker_membership_id}
      `.execute(trx);
      const payRate = current.pay_rate_cents_snapshot ?? rate.rows[0]?.pay_rate_cents ?? null;
      // Hogares: sin facturación; la base exige un valor en una hoja aprobada, así que se guarda 0.
      const billRate = residential ? 0 : current.bill_rate_cents_snapshot ?? rate.rows[0]?.bill_rate_cents ?? null;
      if (payRate === null || billRate === null) throw new FinancialRateRequiredError();
      const minutes = input.approvedMinutes ?? Number(current.recorded_minutes);
      if (minutes !== Number(current.recorded_minutes) && !input.note) {
        throw new RangeError("ADJUSTMENT_NOTE_REQUIRED");
      }
      // C9.05 / DUET-B-007: the recorded minutes are the part of the visit inside the shift
      // (migration 200). Paying more is an exception: never beyond the real visit, and never
      // decided by the caregiver whose hours they are (the note above is also required).
      if (minutes > Number(current.recorded_minutes)) {
        // Without the real visit (sheets created before 200 or by a correction) there is
        // nothing to justify more than the recorded minutes (VERIF-A O-1).
        if (current.actual_minutes === null || minutes > Number(current.actual_minutes)) {
          throw new RangeError("APPROVED_EXCEEDS_RECORDED");
        }
      }
      const payAmount = Math.round((minutes * Number(payRate)) / 60);
      // The client is billed at most the recorded minutes (C9.05, VERIF-A O-2): extra minutes
      // approved up to the real visit are paid to the caregiver, not billed.
      const billAmount = Math.round((Math.min(minutes, Number(current.recorded_minutes)) * Number(billRate)) / 60);
      saved = await sql`
        UPDATE timesheets SET
          status = 'approved',
          approved_minutes = ${minutes},
          pay_rate_cents_snapshot = ${payRate},
          bill_rate_cents_snapshot = ${billRate},
          currency = ${current.currency ?? rate.rows[0]?.currency ?? "USD"},
          pay_amount_cents = ${payAmount},
          bill_amount_cents = ${billAmount},
          review_note = ${input.note ?? null},
          reviewed_by_user_id = ${userId},
          reviewed_at = now(),
          updated_at = now()
        WHERE id = ${timesheetId} AND organization_id = ${organizationId}
        RETURNING *
      `.execute(trx);
    }

    const action = input.decision === "approved" ? "TIMESHEET_APPROVED" : "TIMESHEET_DISPUTED";
    await recordFinanceEvent(trx, {
      organizationId, actorUserId: userId, action, entityType: "timesheet", entityId: timesheetId,
      previousValue: current, newValue: saved.rows[0],
    });
    await recordFinancialAudit(trx, {
      organizationId, actorUserId: userId, action, entityType: "timesheet", entityId: timesheetId,
    });

    const row = saved.rows[0] as Record<string, unknown>;
    return residential ? { ...row, bill_rate_cents_snapshot: null, bill_amount_cents: null } : row;
  });
}
