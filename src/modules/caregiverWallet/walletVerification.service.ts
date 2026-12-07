import { sql } from "kysely";
import type { z } from "zod";
import { withTenantContext, withUserContext } from "../../context/tenantContext.js";
import { WALLET_VERIFICATION_NOTICE } from "../eligibility/eligibility.service.js";
import { WalletError, iso, isoDay, mapDbError } from "./caregiverWallet.service.js";
import type { walletAnnulSchema, walletVerifySchema } from "./caregiverWallet.validation.js";

/**
 * 193 · PR 3b: verificación documental por la organización. Toda decisión (interruptores, opción de la organización,
 * persona autorizada, acceso vigente al documento, versión abierta, vigente frente a histórica) la toma la base.
 * Cada respuesta lleva `notice`: no es una acreditación profesional oficial.
 */
export { WALLET_VERIFICATION_NOTICE };

export async function verifySharedCredential(userId: string, organizationId: string, workerId: string, grantId: string,
  input: z.infer<typeof walletVerifySchema>) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{ id: string }>`
        SELECT public.app_wallet_org_verify(${workerId}::uuid, ${grantId}::uuid, ${input.decision},
          ${input.rejectionReason ?? null}, ${input.notes ?? null}) AS id`.execute(trx);
      return { id: r.rows[0].id, kind: "ORGANIZATION_DOCUMENT_REVIEW", decision: input.decision, notice: WALLET_VERIFICATION_NOTICE };
    } catch (error) { mapDbError(error); }
  });
}

export async function annulVerification(userId: string, organizationId: string, verificationId: string, input: z.infer<typeof walletAnnulSchema>) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{ changed: boolean }>`
        SELECT public.app_wallet_org_annul_verification(${verificationId}::uuid, ${input.reason}) AS changed`.execute(trx);
      return { id: verificationId, annulled: true, changed: r.rows[0]?.changed === true };
    } catch (error) { mapDbError(error); }
  });
}

export async function listWorkerVerifications(userId: string, organizationId: string, workerId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{
        verification_id: string; verification_kind: string; grant_id: string; credential_id: string; type_code: string; type_name: string;
        decision: string; rejection_reason: string | null; org_notes: string | null; verified_by_role: string; verified_by_name: string;
        verified_at: Date; snap_expires_at: string | null; snap_file_version: number; state: string; invalidated_at: Date | null;
        invalidation_reason: string | null; blocks_existing: boolean;
      }>`SELECT * FROM public.app_wallet_org_verifications(${workerId}::uuid)`.execute(trx);
      return {
        notice: WALLET_VERIFICATION_NOTICE,
        items: r.rows.map((v) => ({
          id: v.verification_id, kind: v.verification_kind, grantId: v.grant_id, credentialId: v.credential_id,
          type: { code: v.type_code, name: v.type_name }, decision: v.decision, rejectionReason: v.rejection_reason, notes: v.org_notes,
          verifiedBy: { role: v.verified_by_role, name: v.verified_by_name }, verifiedAt: iso(v.verified_at),
          expiresAt: isoDay(v.snap_expires_at), fileVersion: v.snap_file_version, state: v.state,
          invalidatedAt: iso(v.invalidated_at), invalidationReason: v.invalidation_reason, blocksExistingAssignments: v.blocks_existing,
        })),
      };
    } catch (error) { mapDbError(error); }
  });
}

/** 193 (revisión del 7-dic, punto 3): detalle identificable de un aviso a la administración. */
export async function listAffectedAssignments(userId: string, organizationId: string, verificationId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{
        worker_id: string; worker_name: string | null; invalidation_reason: string | null; blocks_existing: boolean;
        assignment_id: string | null; shift_id: string | null; scheduled_start: Date | null; scheduled_end: Date | null; response_status: string | null;
      }>`SELECT * FROM public.app_wallet_org_affected_assignments(${verificationId}::uuid)`.execute(trx);
      const first = r.rows[0];
      return {
        notice: WALLET_VERIFICATION_NOTICE,
        verificationId,
        worker: first ? { id: first.worker_id, name: first.worker_name } : null,
        invalidationReason: first?.invalidation_reason ?? null,
        blocksExistingAssignments: first?.blocks_existing ?? false,
        assignments: r.rows.filter((x) => x.assignment_id && x.shift_id).map((x) => ({
          assignmentId: x.assignment_id, shiftId: x.shift_id, scheduledStart: iso(x.scheduled_start), scheduledEnd: iso(x.scheduled_end),
          responseStatus: x.response_status,
        })),
      };
    } catch (error) { mapDbError(error); }
  });
}

export async function listPendingVerifications(userId: string, organizationId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{ grant_id: string; worker_id: string; credential_id: string; type_code: string; type_name: string; granted_at: Date }>`
        SELECT * FROM public.app_wallet_org_pending_verifications()`.execute(trx);
      return { items: r.rows.map((p) => ({ grantId: p.grant_id, workerId: p.worker_id, credentialId: p.credential_id,
        type: { code: p.type_code, name: p.type_name }, grantedAt: iso(p.granted_at) })) };
    } catch (error) { mapDbError(error); }
  });
}

/** Cuidadora: decisión, fecha, quién (nombre profesional y rol) y motivo; nunca las notas privadas de la organización. */
export async function listMyVerifications(userId: string) {
  return withUserContext(userId, async (trx) => {
    const owner = await sql<{ id: string | null }>`SELECT public.app_profile_owner_worker_id() AS id`.execute(trx);
    if (!owner.rows[0]?.id) throw new WalletError("WALLET_OWNER_REQUIRED", 403);
    const r = await sql<{
      verification_id: string; verification_kind: string; organization_id: string; organization_name: string; credential_id: string;
      type_code: string; type_name: string; decision: string; rejection_reason: string | null; verified_by_role: string;
      verified_by_name: string; verified_at: Date; state: string; invalidation_reason: string | null;
    }>`SELECT * FROM public.app_wallet_my_verifications()`.execute(trx);
    return {
      notice: WALLET_VERIFICATION_NOTICE,
      items: r.rows.map((v) => ({
        id: v.verification_id, kind: v.verification_kind, organization: { id: v.organization_id, name: v.organization_name },
        credentialId: v.credential_id, type: { code: v.type_code, name: v.type_name }, decision: v.decision,
        rejectionReason: v.rejection_reason, verifiedBy: { role: v.verified_by_role, name: v.verified_by_name },
        verifiedAt: iso(v.verified_at), state: v.state, invalidationReason: v.invalidation_reason,
      })),
    };
  });
}
