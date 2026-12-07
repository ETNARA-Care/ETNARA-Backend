import { sql } from "kysely";
import type { z } from "zod";
import { withTenantContext, withUserContext } from "../../context/tenantContext.js";
import { createPrivateDownloadUrl } from "../storage/objectStorage.js";
import { WalletError, iso, isoDay, isWalletEnabled, mapDbError } from "./caregiverWallet.service.js";
import { RESTRICTED_NOTICE, WALLET_DOWNLOAD_URL_SECONDS, type walletGrantCreateSchema, type walletViewerSchema } from "./caregiverWallet.validation.js";

/**
 * 192 · PR 3a: el cuidador comparte credenciales de su cartera con una organización y lo retira cuando quiere.
 *
 * Cuidador: withUserContext (sin organización). Organización: withTenantContext. En ambos casos TODA decisión de
 * acceso la toma la base en funciones SECURITY DEFINER (dueño, interruptor, consentimiento aprobado, relación laboral
 * activa, persona autorizada con rol de gestión, concesión activa, tipo habilitado). Este archivo solo traduce.
 * Nunca devuelve la clave del almacenamiento; la descarga es una URL firmada de 60 s en modo attachment.
 */

async function ownerWorker(trx: Parameters<Parameters<typeof withUserContext>[1]>[0]): Promise<string> {
  const r = await sql<{ worker_id: string | null }>`SELECT public.app_profile_owner_worker_id() AS worker_id`.execute(trx);
  const id = r.rows[0]?.worker_id;
  if (!id) throw new WalletError("WALLET_OWNER_REQUIRED", 403);
  return id;
}

// ------------------------------------------------------------------------------------------- cuidador
export async function getMyGrants(userId: string) {
  const enabled = await isWalletEnabled();
  return withUserContext(userId, async (trx) => {
    await ownerWorker(trx);
    const consent = await sql<{ v: string | null }>`SELECT public.app_caregiver_approved_legal_version('WALLET_SHARING') AS v`.execute(trx);
    const orgs = await sql<{ organization_id: string; organization_name: string }>`
      SELECT organization_id, organization_name FROM public.app_wallet_sharing_organizations()`.execute(trx);
    const grants = await sql<{
      grant_id: string; credential_id: string; type_code: string | null; type_name: string | null; organization_id: string;
      organization_name: string; scope: string; consent_version: string; granted_at: Date; revoked_at: Date | null; revoke_reason: string | null;
    }>`SELECT * FROM public.app_wallet_my_grants(300)`.execute(trx);
    const consentVersion = consent.rows[0]?.v ?? null;
    return {
      sharingAvailable: enabled && consentVersion !== null,
      consentVersion,
      organizations: orgs.rows.map((o) => ({ id: o.organization_id, name: o.organization_name })),
      grants: grants.rows.map((g) => ({
        id: g.grant_id, credentialId: g.credential_id, credentialType: g.type_code ? { code: g.type_code, name: g.type_name } : null,
        organizationId: g.organization_id, organizationName: g.organization_name,
        scope: g.scope, consentVersion: g.consent_version, grantedAt: iso(g.granted_at),
        active: g.revoked_at === null, revokedAt: iso(g.revoked_at), revokeReason: g.revoke_reason,
      })),
    };
  });
}

export async function createGrant(userId: string, input: z.infer<typeof walletGrantCreateSchema>) {
  return withUserContext(userId, async (trx) => {
    try {
      const r = await sql<{ grant_id: string; created: boolean }>`
        SELECT grant_id, created FROM public.app_wallet_grant(${input.credentialId}::uuid, ${input.organizationId}::uuid,
          ${input.scope}, ${input.consentVersion})`.execute(trx);
      return { id: r.rows[0].grant_id, created: r.rows[0].created };
    } catch (error) { mapDbError(error); }
  });
}

export async function revokeGrant(userId: string, grantId: string): Promise<boolean> {
  return withUserContext(userId, async (trx) => {
    try {
      const r = await sql<{ changed: boolean }>`SELECT public.app_wallet_revoke_grant(${grantId}::uuid) AS changed`.execute(trx);
      return r.rows[0]?.changed === true;
    } catch (error) { mapDbError(error); }
  });
}

export async function revokeOrganization(userId: string, organizationId: string): Promise<number> {
  return withUserContext(userId, async (trx) => {
    try {
      const r = await sql<{ n: number }>`SELECT public.app_wallet_revoke_organization(${organizationId}::uuid) AS n`.execute(trx);
      return Number(r.rows[0]?.n ?? 0);
    } catch (error) { mapDbError(error); }
  });
}

export async function getAccessLog(userId: string, limit: number) {
  return withUserContext(userId, async (trx) => {
    await ownerWorker(trx);
    const r = await sql<{
      event: string; created_at: Date; organization_id: string | null; organization_name: string | null; actor_role: string | null;
      actor_name: string | null; credential_id: string | null; scope: string | null; reason: string | null;
    }>`SELECT event, created_at, organization_id, organization_name, actor_role, actor_name, credential_id, scope, reason
         FROM public.app_wallet_access_log(${limit}::int)`.execute(trx);
    return r.rows.map((e) => ({
      action: e.event, at: iso(e.created_at), organizationId: e.organization_id, organizationName: e.organization_name,
      actorRole: e.actor_role, actorName: e.actor_name, credentialId: e.credential_id, scope: e.scope, reason: e.reason,
    }));
  });
}

// ------------------------------------------------------------------------------------------- organización
export async function listSharedCredentials(userId: string, organizationId: string, workerId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{
        grant_id: string; credential_id: string; type_code: string; type_name: string; restricted: boolean; scope: string;
        issuing_entity_name: string | null; issued_at: Date | string | null; expires_at: Date | string | null; status: string;
        granted_at: Date; file_id: string | null; file_version: number | null; content_type: string | null;
        original_filename: string | null; size_bytes: string | null; file_uploaded_at: Date | null;
      }>`SELECT * FROM public.app_wallet_org_shared_credentials(${workerId}::uuid)`.execute(trx);
      return r.rows.map((c) => ({
        grantId: c.grant_id, credentialId: c.credential_id, scope: c.scope, grantedAt: iso(c.granted_at),
        type: { code: c.type_code, name: c.type_name, restricted: c.restricted },
        issuingEntityName: c.issuing_entity_name, issuedAt: isoDay(c.issued_at), expiresAt: isoDay(c.expires_at), status: c.status,
        document: c.scope === "DOCUMENT" && c.file_id
          ? { version: c.file_version, contentType: c.content_type, filename: c.original_filename, sizeBytes: Number(c.size_bytes), uploadedAt: iso(c.file_uploaded_at) }
          : null,
        notice: c.restricted ? RESTRICTED_NOTICE : null,
      }));
    } catch (error) { mapDbError(error); }
  });
}

export async function sharedDownloadUrl(userId: string, organizationId: string, workerId: string, grantId: string) {
  const row = await withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{ storage_key: string; original_filename: string; content_type: string }>`
        SELECT storage_key, original_filename, content_type FROM public.app_wallet_org_issue_download(${workerId}::uuid, ${grantId}::uuid)`.execute(trx);
      return r.rows[0];
    } catch (error) { mapDbError(error); }
  });
  try {
    const url = await createPrivateDownloadUrl(row.storage_key, row.original_filename, row.content_type,
      { expiresInSeconds: WALLET_DOWNLOAD_URL_SECONDS, disposition: "attachment" });
    return { url, expiresInSeconds: WALLET_DOWNLOAD_URL_SECONDS };
  } catch {
    throw new WalletError("STORAGE_UNAVAILABLE", 503);
  }
}

export async function listOrgViewers(userId: string, organizationId: string) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{ membership_id: string; user_id: string; email: string; professional_name: string; role: string | null; granted_at: Date }>`
        SELECT membership_id, user_id, email, professional_name, role, granted_at FROM public.app_wallet_org_viewers()`.execute(trx);
      return r.rows.map((v) => ({ membershipId: v.membership_id, userId: v.user_id, email: v.email, professionalName: v.professional_name,
        role: v.role, grantedAt: iso(v.granted_at) }));
    } catch (error) { mapDbError(error); }
  });
}

export async function setOrgViewer(userId: string, organizationId: string, input: z.infer<typeof walletViewerSchema>) {
  return withTenantContext({ userId, organizationId }, async (trx) => {
    try {
      const r = await sql<{ changed: boolean }>`
        SELECT changed FROM public.app_wallet_set_org_viewer(${input.membershipId}::uuid, ${input.authorized}, ${input.professionalName ?? null})`.execute(trx);
      return { membershipId: input.membershipId, authorized: input.authorized, changed: r.rows[0]?.changed === true };
    } catch (error) { mapDbError(error); }
  });
}
