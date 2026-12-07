import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RESTRICTED_NOTICE, walletGrantCreateSchema, walletViewerSchema } from "../src/modules/caregiverWallet/caregiverWallet.validation.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m192 = read("migrations/192_caregiver_wallet_sharing_consent.sql");
const m191 = read("migrations/191_caregiver_credential_wallet.sql");
const rollback = read("ops/192_caregiver_wallet_sharing_consent.rollback.sql");
const routes = read("src/modules/caregiverWallet/walletSharing.routes.ts");
const service = read("src/modules/caregiverWallet/walletSharing.service.ts");
const notifications = read("src/modules/notifications/notifications.service.ts");
const app = read("src/app.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { tables: Record<string, string[]>; functions: string[] };
const fnBody = (name: string) => {
  const start = m192.indexOf(`FUNCTION public.${name}(`);
  return m192.slice(start, m192.indexOf("$$;", m192.indexOf("AS $$", start)));
};

describe("192: el acceso de las organizaciones es nuevo, aparte y no toca lo existente", () => {
  it("solo crea políticas en sus dos tablas nuevas y no redefine ninguna función de migraciones anteriores", () => {
    const policyTables = new Set([...m192.matchAll(/CREATE POLICY \w+ ON (?:public\.)?(\w+)/g)].map((x) => x[1]));
    expect(policyTables).toEqual(new Set(["caregiver_wallet_grants", "caregiver_wallet_org_viewers"]));
    const defined = [...m192.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map((x) => x[1]);
    const earlier = [...m191.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map((x) => x[1]);
    expect(defined.filter((f) => earlier.includes(f))).toEqual([]);
    expect(defined.every((f) => f.startsWith("app_wallet_"))).toBe(true);
    const altered = new Set([...m192.matchAll(/ALTER TABLE (?:public\.)?(\w+)/g)].map((x) => x[1]));
    expect(altered).toEqual(new Set(["caregiver_legal_document_versions", "caregiver_wallet_events", "caregiver_wallet_grants", "caregiver_wallet_org_viewers"]));
    expect(m192).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM) (public\.)?(credentials|documents|document_versions|stored_files|organization_worker_memberships|organization_memberships|assignments|shifts|user_roles)\b/);
  });
  it("las tablas de la cartera no tienen rama de organización: las organizaciones leen solo por funciones", () => {
    const grantsPolicy = m192.match(/CREATE POLICY caregiver_wallet_grants_owner[^;]+;/)![0];
    expect(grantsPolicy).toContain("app_profile_owner_worker_id()");
    expect(grantsPolicy).not.toMatch(/org|superadmin|manager/i);
  });
  it("todo queda apagado y sin aprobación legal (comprobación final que falla cerrada)", () => {
    expect(m192).toMatch(/\('WALLET_SHARING', '2026-12-borrador', true, false/);
    expect(m192).toContain("v.document_kind = 'WALLET_SHARING' AND v.legal_approved");
    expect(m192).toContain("FROM public.platform_feature_switches s WHERE s.enabled");
    expect(m192).toContain("t.code IN ('LEY_300', 'BACKGROUND_CHECK')");
    expect(m192).not.toMatch(/UPDATE public\.platform_feature_switches|UPDATE public\.credential_types/);
  });
});

describe("192: cada condición de acceso la comprueba la base", () => {
  it("ver y descargar exigen interruptor, persona autorizada con rol de gestión, relación laboral activa, concesión activa y tipo habilitado", () => {
    for (const name of ["app_wallet_org_shared_credentials", "app_wallet_org_issue_download"]) {
      const body = fnBody(name);
      expect(body).toContain("app_platform_feature_enabled('CAREGIVER_WALLET')");
      expect(body).toContain("app_wallet_org_actor_role()");
      expect(body).toContain("owm.status = 'active'");
      expect(body).toMatch(/revoked_at IS NULL/);
      expect(body).toContain("wallet_enabled");
      expect(body).toContain("current_setting('app.current_org_id', true)");
    }
    const actor = fnBody("app_wallet_org_actor_role");
    expect(actor).toContain("r.code IN ('ORGANIZATION_ADMIN', 'SUPERVISOR')");
    expect(actor).toContain("caregiver_wallet_org_viewers");
    expect(actor).toContain("u.status = 'active'");
    expect(actor).toContain("app.is_superadmin");
  });
  it("la descarga entrega solo la versión vigente y queda auditada; la revocación en curso se respeta (FOR SHARE)", () => {
    const body = fnBody("app_wallet_org_issue_download");
    expect(body).toContain("ORDER BY x.version DESC LIMIT 1");
    expect(body).toContain("'ORG_DOWNLOADED'");
    expect(body).toContain("FOR SHARE");
    expect(body).toContain("WALLET_GRANT_SCOPE_METADATA");
  });
  it("conceder exige la versión vigente y aprobada del consentimiento y una relación laboral activa", () => {
    const body = fnBody("app_wallet_grant");
    expect(body).toContain("app_caregiver_approved_legal_version('WALLET_SHARING')");
    expect(body).toContain("WALLET_CONSENT_NOT_APPROVED");
    expect(body).toContain("WALLET_CONSENT_VERSION_MISMATCH");
    expect(body).toContain("WALLET_GRANT_ORG_NOT_LINKED");
    expect(body).toContain("app_wallet_guard(true)");
  });
  it("revocar no exige el interruptor y nunca toca membresías ni turnos", () => {
    const internal = fnBody("app_wallet_revoke_grant_internal");
    expect(internal).not.toMatch(/organization_worker_memberships|organization_memberships|assignments|shifts/);
    expect(fnBody("app_wallet_revoke_grant")).toContain("app_wallet_owner_locked()");
    expect(fnBody("app_wallet_owner_locked")).not.toContain("app_platform_feature_enabled");
  });
  it("los avisos nunca llevan el tipo de credencial", () => {
    const notify = fnBody("app_wallet_grant_notify");
    expect(notify).not.toMatch(/credential_types|caregiver_wallet_credentials|t\.code|t\.name/);
    expect(notify).toContain("'caregiver_wallet_grant'");
    for (const t of ["WALLET_GRANT_CREATED", "WALLET_GRANT_REVOKED", "WALLET_VIEWER_GRANTED", "WALLET_VIEWER_REVOKED"]) expect(notifications).toContain(`case "${t}"`);
    expect(notifications).not.toMatch(/WALLET_GRANT_[A-Z]+":\s*\n\s*return `/);
  });
});

describe("192: ajustes de Rafa (6-dic, 22:34)", () => {
  it("organización suspendida o archivada: bloqueo en ver, descargar, conceder y autorizar", () => {
    expect(fnBody("app_wallet_org_operational")).toContain("o.status IN ('active', 'trial') AND o.archived_at IS NULL");
    expect(fnBody("app_wallet_org_actor_role")).toContain("app_wallet_org_operational(om.organization_id)");
    for (const name of ["app_wallet_org_shared_credentials", "app_wallet_org_issue_download", "app_wallet_grant", "app_wallet_set_org_viewer"]) {
      expect(fnBody(name)).toContain("WALLET_ORG_INACTIVE");
    }
  });
  it("terminar la relación laboral revoca (no suspende): una reactivación no devuelve nada", () => {
    expect(m192).toMatch(/AFTER UPDATE OF status OR DELETE ON public\.organization_worker_memberships/);
    expect(fnBody("app_wallet_revoke_grants_on_work_end")).toContain("'WORK_RELATIONSHIP_ENDED'");
    expect(m192).not.toMatch(/AFTER (INSERT|UPDATE)[^;]*organization_worker_memberships[^;]*restore/i);
  });
  it("nombre profesional obligatorio al autorizar, copiado en cada vista y descarga y visible para el cuidador; nunca el correo", () => {
    expect(fnBody("app_wallet_set_org_viewer")).toContain("WALLET_VIEWER_NAME_REQUIRED");
    expect(fnBody("app_wallet_org_issue_download")).toContain("actor_name");
    expect(fnBody("app_wallet_access_log")).toContain("e.actor_name");
    expect(fnBody("app_wallet_access_log")).not.toMatch(/email|actor_user_id/);
    const ok = { membershipId: crypto.randomUUID(), authorized: true, professionalName: "Lcda. María Rivera" };
    expect(walletViewerSchema.safeParse(ok).success).toBe(true);
    expect(walletViewerSchema.safeParse({ ...ok, professionalName: undefined }).success).toBe(false);
    expect(walletViewerSchema.safeParse({ ...ok, professionalName: "maria@ejemplo.com" }).success).toBe(false);
    expect(walletViewerSchema.safeParse({ ...ok, professionalName: "<b>x</b>" }).success).toBe(false);
    expect(walletViewerSchema.safeParse({ membershipId: ok.membershipId, authorized: false }).success).toBe(true);
  });
});

describe("192: rutas y servicio", () => {
  it("rutas registradas; conceder, ver y descargar pasan por el interruptor; consultar y revocar no", () => {
    expect(app).toContain("app.use(walletSharingRoutes)");
    expect(routes).toMatch(/router\.post\("\/me\/wallet\/grants", requireAuth, walletEnabled/);
    expect(routes).toMatch(/shared-credentials", requireAuth, walletEnabled/);
    expect(routes).toMatch(/download-url", requireAuth, walletEnabled/);
    expect(routes).toMatch(/router\.delete\("\/me\/wallet\/grants\/:grantId", requireAuth, route/);
    expect(routes).toMatch(/router\.delete\("\/me\/wallet\/grants", requireAuth, route/);
    expect(routes).toMatch(/router\.get\("\/me\/wallet\/grants", requireAuth, route/);
  });
  it("el servicio no lee las tablas de la cartera con contexto de organización ni devuelve la clave del almacenamiento", () => {
    const tenantBlocks = [...service.matchAll(/withTenantContext\([^]*?\n\}/g)].map((x) => x[0]).join("\n");
    expect(tenantBlocks).not.toMatch(/(FROM|JOIN)\s+caregiver_wallet_/);
    expect(service).toContain('disposition: "attachment"');
    expect(service).not.toMatch(/storageKey|key: row\.storage_key/);
    expect(service).toContain("return { url, expiresInSeconds: WALLET_DOWNLOAD_URL_SECONDS }");
  });
  it("el manifiesto de permisos incluye las funciones nuevas", () => {
    for (const f of ["app_wallet_grant", "app_wallet_revoke_grant", "app_wallet_revoke_organization", "app_wallet_access_log", "app_wallet_my_grants",
      "app_wallet_sharing_organizations", "app_wallet_org_shared_credentials", "app_wallet_org_issue_download", "app_wallet_set_org_viewer", "app_wallet_org_viewers"]) {
      expect(manifest.functions).toContain(f);
    }
  });
  it("validación: dos alcances, versión con formato seguro, cuerpo estricto", () => {
    const ok = { credentialId: crypto.randomUUID(), organizationId: crypto.randomUUID(), scope: "METADATA", consentVersion: "2026-12-borrador" };
    expect(walletGrantCreateSchema.safeParse(ok).success).toBe(true);
    expect(walletGrantCreateSchema.safeParse({ ...ok, scope: "DOCUMENT" }).success).toBe(true);
    expect(walletGrantCreateSchema.safeParse({ ...ok, scope: "ALL" }).success).toBe(false);
    expect(walletGrantCreateSchema.safeParse({ ...ok, consentVersion: "v1; DROP TABLE" }).success).toBe(false);
    expect(walletGrantCreateSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(walletViewerSchema.safeParse({ membershipId: crypto.randomUUID(), authorized: true, professionalName: "Sup. Ficticia" }).success).toBe(true);
    expect(walletViewerSchema.safeParse({ membershipId: "x", authorized: true }).success).toBe(false);
    expect(RESTRICTED_NOTICE).toMatch(/fuente oficial/);
  });
});

describe("192: reversión", () => {
  it("se niega con datos salvo confirmación expresa y restaura las restricciones de la 191", () => {
    expect(rollback).toContain("etnara.rollback_192_confirm");
    expect(rollback).toContain("'BORRAR_CONSENTIMIENTO_192'");
    expect(rollback).toContain("CHECK (document_kind IN ('TERMS', 'PRIVACY', 'MARKETING'))");
    expect(rollback).toContain("'VERSION_PRUNED', 'ALERT_CREATED', 'CLOSURE_REQUESTED', 'CLOSURE_CANCELLED', 'CLOSURE_COMPLETED'));");
    expect(rollback).not.toMatch(/DELETE FROM public\.audit_log/);
    expect(rollback).toContain("DELETE FROM schema_migrations WHERE filename = '192_caregiver_wallet_sharing_consent.sql'");
  });
});
