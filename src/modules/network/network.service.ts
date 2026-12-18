import { sql } from "kysely";
import { db } from "../../config/db.js";
import { withPlatformContext, withTenantContext, withUserContext } from "../../context/tenantContext.js";
import { photoFeatureEnabledInTrx, sharePhotoInTrx } from "../profilePhoto/profilePhoto.service.js";

/**
 * 198 · ETNARA Network N1: ofertas de trabajo. Toda regla vive en la base (funciones SECURITY DEFINER de la 198):
 * quién llama, organización, producto Network, interruptor SHIFT_BOARD, plazas, plazos, límites y consentimiento.
 * Aquí solo se elige el contexto correcto y se traducen los nombres de columna.
 *   - cuidadora: withUserContext (sin organización)
 *   - administración: withTenantContext con product NETWORK (una organización sin Network no entra)
 *   - ETNARA Central: withPlatformContext
 */
export class NetworkError extends Error {
  constructor(public readonly code: string, public readonly status: number, public readonly detail?: string, public readonly word?: string) { super(code); }
}

const STATUS: Record<string, number> = {
  NETWORK_NOT_AVAILABLE: 404, NETWORK_FORBIDDEN: 403, PRODUCT_NOT_AVAILABLE: 403, NETWORK_ADMIN_REQUIRED: 403,
  NETWORK_PROFILE_REQUIRED: 403, PLATFORM_ADMIN_REQUIRED: 403,
  NETWORK_OFFER_NOT_FOUND: 404, NETWORK_APPLICATION_NOT_FOUND: 404, NETWORK_REPORT_NOT_FOUND: 404, NETWORK_IDENTITY_NOT_FOUND: 404,
  ORGANIZATION_NOT_FOUND: 404,
  NETWORK_TEXT_NOT_ALLOWED: 422, NETWORK_OFFER_SCHEDULE_INVALID: 400, NETWORK_OFFER_PAY_REQUIRED: 400,
  NETWORK_OFFER_CREDENTIAL_INVALID: 400, NETWORK_IDENTITY_EVIDENCE_INVALID: 400, REASON_REQUIRED: 400, NETWORK_ACTION_INVALID: 400,
  NETWORK_OFFER_NOT_EDITABLE: 409, NETWORK_OFFER_LIMIT: 409, NETWORK_IDENTITY_REQUIRED: 409, NETWORK_OFFER_NOT_RESUMABLE: 409,
  NETWORK_OFFER_NOT_CLOSABLE: 409, NETWORK_APPLICATION_STATE: 409, NETWORK_OFFER_NOT_OPEN: 409, NETWORK_OFFER_FULL: 409,
  NETWORK_JOIN_CONSENT_REQUIRED: 409, NETWORK_ALREADY_APPLIED: 409, NETWORK_APPLICATION_LIMIT: 409, NETWORK_CREDENTIALS_NOT_ALLOWED: 409,
  NETWORK_CONSENT_REQUIRED: 409, NETWORK_ACCEPTANCE_EXPIRED: 409, NETWORK_JOIN_REQUIRED: 409, NETWORK_CONTACT_NOT_APPLICABLE: 409,
  NETWORK_JOIN_NOT_APPLICABLE: 409, NETWORK_ALREADY_REPORTED: 409, NETWORK_REPORT_ALREADY_REVIEWED: 409, NETWORK_IDENTITY_EXPIRED: 409,
  PRODUCT_NOT_AVAILABLE_FOR_MODALITY: 409, NETWORK_OFFER_PAUSED: 409, NETWORK_ORGANIZATION_UNAVAILABLE: 409,
  NETWORK_CREDENTIALS_UNAVAILABLE: 409, NETWORK_HIRE_MODE_CHANGED: 409, NETWORK_CONTACT_PHONE_MISSING: 409, NETWORK_REPORT_LIMIT: 429,
  NETWORK_DRAFT_LIMIT: 409, NETWORK_IDENTITY_EXPIRY_REQUIRED: 400, NETWORK_EMAIL_NOT_VERIFIED: 403,
  // 212 (N5A): motivo administrativo con datos de contacto, límites cambiados por otra persona, evidencia inalterable.
  NETWORK_REASON_NOT_ALLOWED: 422, NETWORK_SETTINGS_CHANGED: 409, NETWORK_AUDIT_APPEND_ONLY: 409, NETWORK_AUDIT_REQUIRED: 409,
  // 214 (N5B): categoría de motivo no admitida para esa decisión.
  NETWORK_REASON_CODE_INVALID: 400,
  // 214: el «hasta» de la auditoría solo vale 30 minutos (se vuelve a la primera página).
  NETWORK_AUDIT_CURSOR_EXPIRED: 409,
  // 215 (N5C): pausa voluntaria y liberación.
  NETWORK_OFFER_NOT_PAUSABLE: 409, NETWORK_OFFER_HAS_SELECTIONS: 409, NETWORK_RATE_LIMITED: 429,
  // 219: compartir la foto al solicitar (sin foto, o con la función apagada, la solicitud no se envía).
  PROFILE_PHOTO_NOT_FOUND: 409, PROFILE_PHOTO_NOT_AVAILABLE: 409,
};

/** Error de la base → NetworkError con código fijo (nunca el texto de PostgreSQL). */
export function toNetworkError(error: unknown): NetworkError | null {
  const e = error as { message?: unknown; code?: unknown; detail?: unknown; hint?: unknown } | null;
  if (!e || typeof e.message !== "string") return null;
  if (STATUS[e.message] !== undefined) {
    const detail = (e.message === "NETWORK_TEXT_NOT_ALLOWED" || e.message === "NETWORK_REASON_NOT_ALLOWED") && typeof e.detail === "string" && /^[A-Z]{3,12}$/.test(e.detail) ? e.detail : undefined;
    // 214: la palabra del motivo que parece un nombre propio, tal como la escribió Central (regla fija: no depende del registro).
    const word = e.message === "NETWORK_REASON_NOT_ALLOWED" && (detail === "NAME" || detail === "PERSON") && typeof e.hint === "string" && /^[\p{L}]+( [\p{L}]+)?$/u.test(e.hint) && e.hint.length <= 60 ? e.hint : undefined;
    return new NetworkError(e.message, STATUS[e.message], detail, word);
  }
  if (e.code === "23514" || e.code === "22P02" || e.code === "22007" || e.code === "22008" || e.code === "22003") return new NetworkError("INVALID_PAYLOAD", 400);
  return null;
}

async function run<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (err) {
    const mapped = toNetworkError(err);
    if (mapped) throw mapped;
    throw err;
  }
}

const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
function rows<T = Record<string, unknown>>(r: { rows: unknown[] }): T[] {
  return (r.rows as Record<string, unknown>[]).map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [camel(k), v]))) as T[];
}

export async function isNetworkEnabled(): Promise<boolean> {
  const r = await sql<{ enabled: boolean }>`SELECT public.app_platform_feature_enabled('SHIFT_BOARD') AS enabled`.execute(db);
  return r.rows[0]?.enabled === true;
}

// ----------------------------------------------------------------------------------------------- cuidadora
export interface OfferFilters { municipalities?: string[]; careSetting?: string; from?: string; to?: string; compatibleOnly?: boolean; limit?: number; offset?: number }

export function listOffers(userId: string, f: OfferFilters, offerId: string | null = null) {
  return run(() => withUserContext(userId, async (trx) => rows(await sql`
    SELECT * FROM public.app_network_cg_offers(${offerId}::uuid, ${f.municipalities ?? null}::text[], ${f.careSetting ?? null},
      ${f.from ?? null}::timestamptz, ${f.to ?? null}::timestamptz, ${f.compatibleOnly ?? false}, ${f.limit ?? 50}, ${f.offset ?? 0})`.execute(trx))));
}

export async function getOffer(userId: string, offerId: string) {
  const [offer] = await listOffers(userId, {}, offerId);
  if (!offer) throw new NetworkError("NETWORK_OFFER_NOT_FOUND", 404);
  return offer;
}

export function applicationConsent(userId: string) {
  return run(() => withUserContext(userId, async (trx) => {
    const r = await sql<{ version: string | null; url: string | null }>`
      SELECT public.app_caregiver_approved_legal_version('NETWORK_APPLICATIONS') AS version,
             public.app_caregiver_approved_legal_url('NETWORK_APPLICATIONS') AS url`.execute(trx);
    const { version, url } = r.rows[0] ?? { version: null, url: null };
    return { version: url ? version : null, url, available: !!(version && url) };
  }));
}

/**
 * 219: con sharePhoto la foto de perfil se comparte con esta solicitud en la MISMA transacción (si no se puede, no se
 * envía la solicitud). Sin sharePhoto (lo normal: la casilla viene desmarcada) no se comparte nada.
 */
export function apply(userId: string, offerId: string, credentialIds: string[], consentVersion: string | null, sharePhoto = false) {
  return run(() => withUserContext(userId, async (trx) => {
    const id = (await sql<{ id: string }>`
      SELECT public.app_network_cg_apply(${offerId}::uuid, ${credentialIds}::uuid[], ${consentVersion}) AS id`.execute(trx)).rows[0].id;
    if (sharePhoto) await sharePhotoInTrx(trx, id, true);
    return id;
  }));
}

export function withdraw(userId: string, applicationId: string) {
  return run(() => withUserContext(userId, async (trx) => { await sql`SELECT public.app_network_cg_withdraw(${applicationId}::uuid)`.execute(trx); }));
}

export function revokeConsent(userId: string, applicationId: string) {
  return run(() => withUserContext(userId, async (trx) => {
    const status = (await sql<{ status: string }>`
      SELECT public.app_network_cg_revoke_consent(${applicationId}::uuid) AS status`.execute(trx)).rows[0].status;
    // 219: revocar el consentimiento también retira la foto de esa solicitud (si la función está encendida).
    if (await photoFeatureEnabledInTrx(trx)) await sharePhotoInTrx(trx, applicationId, false);
    return status;
  }));
}

export function respond(userId: string, applicationId: string, input: { accept: boolean; sharePhone?: boolean; shareEmail?: boolean; joinOrganization?: boolean }) {
  return run(() => withUserContext(userId, async (trx) => (await sql<{ status: string }>`
    SELECT public.app_network_cg_respond(${applicationId}::uuid, ${input.accept}, ${input.sharePhone ?? false}, ${input.shareEmail ?? false},
      ${input.joinOrganization ?? false}) AS status`.execute(trx)).rows[0].status));
}

export function myApplications(userId: string) {
  return run(() => withUserContext(userId, async (trx) => {
    const items = rows(await sql`SELECT * FROM public.app_network_cg_applications()`.execute(trx));
    // Sin la 215 (código desplegado antes que la migración, o 215 revertida) la lista sigue funcionando, sin `release`.
    if (!NETWORK_N5C || !(await has215(trx, "public.app_network_cg_releases()"))) return items;
    // 215 (D2): de una solicitud liberada por la organización, la cuidadora ve SOLO la categoría y la fecha.
    const rel = rows<{ applicationId: string; releasedAt: string; reasonCode: string; reasonLabel: string }>(
      await sql`SELECT * FROM public.app_network_cg_releases()`.execute(trx));
    const by = new Map(rel.map((r) => [r.applicationId, r]));
    return items.map((a) => { const r = by.get(String(a.id)); return r ? { ...a, release: { reasonCode: r.reasonCode, reasonLabel: r.reasonLabel, releasedAt: r.releasedAt } } : a; });
  }));
}

export function report(userId: string, offerId: string, reason: string, note: string | null) {
  return run(() => withUserContext(userId, async (trx) => { await sql`SELECT public.app_network_cg_report(${offerId}::uuid, ${reason}, ${note})`.execute(trx); }));
}

export function offerLogo(userId: string, offerId: string) {
  return run(() => withUserContext(userId, async (trx) => (await sql<{ object_key: string; sha256: string; content_type: string }>`
    SELECT * FROM public.app_network_offer_logo(${offerId}::uuid)`.execute(trx)).rows[0] ?? null));
}

// ----------------------------------------------------------------------------------------------- administración
const inOrg = <T>(userId: string, organizationId: string, work: Parameters<typeof withTenantContext<T>>[1]) =>
  run(() => withTenantContext({ userId, organizationId, product: "NETWORK" }, work));

export interface OfferInput {
  title: string; description?: string | null; role: string; careSetting: string; municipality: string; startsAt: string; endsAt: string;
  payType: string; payAmountCents: number; seats?: number; requiredCredentialCodes?: string[];
}

export function saveOffer(userId: string, organizationId: string, offerId: string | null, o: OfferInput) {
  return inOrg(userId, organizationId, async (trx) => (await sql<{ id: string }>`
    SELECT public.app_network_org_save_offer(${offerId}::uuid, ${o.title}, ${o.description ?? null}, ${o.role}, ${o.careSetting},
      ${o.municipality}, ${o.startsAt}::timestamptz, ${o.endsAt}::timestamptz, ${o.payType}, ${o.payAmountCents}, ${o.seats ?? 1},
      ${o.requiredCredentialCodes ?? []}::text[]) AS id`.execute(trx)).rows[0].id);
}

export function publishOffer(userId: string, organizationId: string, offerId: string, expiresAt: string | null) {
  return inOrg(userId, organizationId, async (trx) => (await sql<{ expires_at: string }>`
    SELECT public.app_network_org_publish(${offerId}::uuid, ${expiresAt}::timestamptz) AS expires_at`.execute(trx)).rows[0].expires_at);
}

export function resumeOffer(userId: string, organizationId: string, offerId: string): Promise<string> {
  // 215: la reanudación de una pausa voluntaria comprueba elegibilidad y límite, y la de 198 queda registrada igual.
  return inOrg(userId, organizationId, async (trx) => {
    if (NETWORK_N5C && await has215(trx, "public.app_network_org_resume_v2(uuid)"))
      return (await sql<{ r: string }>`SELECT public.app_network_org_resume_v2(${offerId}::uuid) AS r`.execute(trx)).rows[0].r;
    // Sin la 215: la reanudación de 198 de siempre (una pausa voluntaria no puede existir sin la 215).
    await sql`SELECT public.app_network_org_resume(${offerId}::uuid)`.execute(trx); return "PUBLISHED";
  });
}
/** ¿Está la función de la 215? (se comprueba sin abortar la transacción). */
async function has215(trx: Parameters<Parameters<typeof withUserContext>[1]>[0], signature: string): Promise<boolean> {
  return (await sql<{ ok: boolean }>`SELECT to_regprocedure(${signature}) IS NOT NULL AS ok`.execute(trx)).rows[0].ok;
}
// ----------------------------------------------------------------------------------------------- 215 · N5C
/** 215 aplicada con este código: pausa voluntaria, liberación individual e historial de decisiones de la organización. */
export const NETWORK_N5C = true;
/** ¿Está aplicada la 215? Las capacidades de la organización lo consultan para no ofrecer acciones sin su función
 *  (código desplegado antes que la migración, o 215 revertida sin volver el código). Consulta barata, sin caché. */
export async function n5cApplied(): Promise<boolean> {
  if (!NETWORK_N5C) return false;
  return (await sql<{ ok: boolean }>`SELECT to_regprocedure('public.app_network_org_pause(uuid,text,text)') IS NOT NULL AS ok`.execute(db)).rows[0].ok;
}
export function pauseOffer(userId: string, organizationId: string, offerId: string, code: string, note: string | null) {
  return inOrg(userId, organizationId, async (trx) => (await sql<{ r: string }>`
    SELECT public.app_network_org_pause(${offerId}::uuid, ${code}, ${note}) AS r`.execute(trx)).rows[0].r);
}
export function releaseApplication(userId: string, organizationId: string, applicationId: string, code: string, note: string | null) {
  return inOrg(userId, organizationId, async (trx) => (await sql<{ r: string }>`
    SELECT public.app_network_org_release(${applicationId}::uuid, ${code}, ${note}) AS r`.execute(trx)).rows[0].r);
}
export function orgDecisions(userId: string, organizationId: string, offerId: string) {
  return inOrg(userId, organizationId, async (trx) => rows(await sql`SELECT * FROM public.app_network_org_decisions(${offerId}::uuid)`.execute(trx)));
}

export function closeOffer(userId: string, organizationId: string, offerId: string) {
  return inOrg(userId, organizationId, async (trx) => { await sql`SELECT public.app_network_org_close(${offerId}::uuid)`.execute(trx); });
}

export function orgOffers(userId: string, organizationId: string, offerId: string | null = null) {
  return inOrg(userId, organizationId, async (trx) => rows(await sql`SELECT * FROM public.app_network_org_offers(${offerId}::uuid)`.execute(trx)));
}

export async function orgOffer(userId: string, organizationId: string, offerId: string) {
  const [offer] = await orgOffers(userId, organizationId, offerId);
  if (!offer) throw new NetworkError("NETWORK_OFFER_NOT_FOUND", 404);
  return offer;
}

export function orgApplications(userId: string, organizationId: string, offerId: string) {
  return inOrg(userId, organizationId, async (trx) => rows(await sql`SELECT * FROM public.app_network_org_applications(${offerId}::uuid)`.execute(trx)));
}

export function orgApplicationCredentials(userId: string, organizationId: string, applicationId: string) {
  return inOrg(userId, organizationId, async (trx) => rows(await sql`
    SELECT * FROM public.app_network_org_application_credentials(${applicationId}::uuid)`.execute(trx)));
}

export function decide(userId: string, organizationId: string, applicationId: string, action: string) {
  return inOrg(userId, organizationId, async (trx) => (await sql<{ status: string }>`
    SELECT public.app_network_org_decide(${applicationId}::uuid, ${action}) AS status`.execute(trx)).rows[0].status);
}

export function confirmHire(userId: string, organizationId: string, applicationId: string) {
  return inOrg(userId, organizationId, async (trx) => (await sql<{ mode: string }>`
    SELECT public.app_network_org_confirm_hire(${applicationId}::uuid) AS mode`.execute(trx)).rows[0].mode);
}

export async function applicationContact(userId: string, organizationId: string, applicationId: string) {
  const r = await inOrg(userId, organizationId, async (trx) => rows<{ phone: string | null; email: string | null }>(await sql`
    SELECT * FROM public.app_network_org_contact(${applicationId}::uuid)`.execute(trx)));
  if (!r[0]) throw new NetworkError("NETWORK_CONTACT_NOT_SHARED", 404);
  return r[0];
}

export function orgIdentity(userId: string, organizationId: string) {
  return inOrg(userId, organizationId, async (trx) => {
    const r = await sql<{ verified: boolean }>`SELECT public.app_org_identity_verified(${organizationId}::uuid) AS verified`.execute(trx);
    return { identityVerified: r.rows[0]?.verified === true };
  });
}

// ----------------------------------------------------------------------------------------------- ETNARA Central
const central = <T>(userId: string, work: Parameters<typeof withPlatformContext<T>>[1]) => run(() => withPlatformContext(userId, work));

// 212 (N5A): las rutas ya no usan las funciones de decisión ni las listas de 198; solo las versiones auditadas (_v2).
/** N5E: solo Central (withPlatformContext) puede leer el número de avisos diferidos cuya ventana ya pasó sin entregarse. */
export function centralOverdueDeferredNotices(userId: string) {
  return central(userId, async (trx) => {
    try { return Number((await sql<{ n: number }>`SELECT public.app_network_deferred_notices_overdue() AS n`.execute(trx)).rows[0]?.n ?? 0); }
    catch (err) { if ((err as { code?: string })?.code === "42883") return null; throw err; }
  });
}
export function centralSettings(userId: string) {
  return central(userId, async (trx) => rows(await sql`SELECT * FROM public.app_platform_network_settings()`.execute(trx))[0]);
}
export function centralIdentity(userId: string, organizationId: string) {
  return central(userId, async (trx) => rows(await sql`SELECT * FROM public.app_platform_network_identity(${organizationId}::uuid)`.execute(trx)));
}
export interface IdentityEvidence { type: string; issuer: string; refLast4?: string | null; expiresOn?: string | null }
export function centralVerifyIdentity(userId: string, organizationId: string, evidence: IdentityEvidence[], expiresOn: string | null) {
  return central(userId, async (trx) => (await sql<{ id: string }>`
    SELECT public.app_platform_network_verify_identity(${organizationId}::uuid, ${JSON.stringify(evidence)}::jsonb, ${expiresOn}::date) AS id`.execute(trx)).rows[0].id);
}
export function centralRevokeIdentity(userId: string, organizationId: string, reason: string) {
  return central(userId, async (trx) => (await sql<{ n: number }>`
    SELECT public.app_platform_network_revoke_identity(${organizationId}::uuid, ${reason}) AS n`.execute(trx)).rows[0].n);
}

// ----------------------------------------------------------------------------------------------- 212 · N5A auditoría
/**
 * Fase de la auditoría administrativa (N5A). 1: el motivo de la moderación y de los límites es opcional para el frontend
 * anterior (la decisión queda registrada igual, marcada «sin motivo»). 2: obligatorio, y la migración 213 retira el permiso
 * de las funciones sin motivo. Es una constante del código (no un interruptor): pasar a 2 es un cambio revisado.
 * Fase 2 (con la migración 213): toda decisión exige motivo; sin él, 400 REASON_REQUIRED antes de llegar a la base.
 */
export const NETWORK_AUDIT_PHASE: 1 | 2 = 2;

export function centralOfferActionV2(userId: string, offerId: string, action: string, reason: string) {
  return central(userId, async (trx) => (await sql<{ r: string }>`
    SELECT public.app_platform_network_offer_action_v2(${offerId}::uuid, ${action}, ${reason}) AS r`.execute(trx)).rows[0].r);
}
export function centralReviewReportV2(userId: string, reportId: string, decision: string, reason: string | null) {
  // Fase 2: no hay camino sin motivo (las funciones «_legacy» de la 212 no se usan y la 213 les retira el permiso).
  if (reason === null) return Promise.reject(new NetworkError("REASON_REQUIRED", 400));
  return central(userId, async (trx) => (await sql<{ r: string }>`
    SELECT public.app_platform_network_review_report_v2(${reportId}::uuid, ${decision}, ${reason}) AS r`.execute(trx)).rows[0].r);
}
export function setCentralSettingsV2(userId: string, s: { maxActiveOffersPerOrg: number; maxActiveApplicationsPerCaregiver: number; reportPauseThreshold: number },
                                     reason: string | null, expectedUpdatedAt: string | null) {
  if (reason === null) return Promise.reject(new NetworkError("REASON_REQUIRED", 400));
  return central(userId, async (trx) => { await sql`SELECT public.app_platform_network_set_settings_v2(${s.maxActiveOffersPerOrg}, ${s.maxActiveApplicationsPerCaregiver}, ${s.reportPauseThreshold},
                                                            ${reason}, ${expectedUpdatedAt}::timestamptz)`.execute(trx); });
}
export function centralOffersV2(userId: string, organizationId: string | null, status: string | null) {
  return central(userId, async (trx) => rows(await sql`SELECT * FROM public.app_platform_network_offers_v2(${organizationId}::uuid, ${status})`.execute(trx)));
}
export function centralOffer(userId: string, offerId: string) {
  return central(userId, async (trx) => rows(await sql`SELECT * FROM public.app_platform_network_offer(${offerId}::uuid)`.execute(trx))[0]);
}
export function centralReportsV2(userId: string, status: string | null, offerId: string | null) {
  return central(userId, async (trx) => rows(await sql`SELECT * FROM public.app_platform_network_reports_v2(${status}, ${offerId}::uuid)`.execute(trx)));
}
export interface AuditCursor { ts: string; src: number; key: string }
export interface AuditQuery { organizationId: string | null; offerId: string | null; sources: string[] | null; from: string | null; to: string | null; cursor: AuditCursor | null; limit: number }
/**
 * A3: el instante de orden va como texto con microsegundos (UTC) para que el cursor sea exacto: un Date de JavaScript
 * perdería los microsegundos y podría repetir u omitir filas entre páginas.
 */
export function centralAudit(userId: string, q: AuditQuery) {
  return central(userId, async (trx) => {
    const r = await sql<Record<string, unknown>>`
      SELECT to_char(a.sort_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_ts_text, a.*
        FROM public.app_platform_network_audit(${q.organizationId}::uuid, ${q.offerId}::uuid, ${q.sources}::text[], ${q.from}::timestamptz, ${q.to}::timestamptz,
                                               ${q.cursor?.ts ?? null}::timestamptz, ${q.cursor?.src ?? null}::integer, ${q.cursor?.key ?? null}, ${q.limit + 1}) a`.execute(trx);
    const all = rows(r);
    const page = all.slice(0, q.limit);
    const last = page[page.length - 1] as Record<string, unknown> | undefined;
    const next = all.length > q.limit && last ? { ts: String(last.sortTsText), src: Number(last.src), key: String(last.key) } : null;
    return { items: page.map(({ sortTsText, sortTs: _ignored, ...rest }) => ({ occurredAt: sortTsText, ...rest })), next };
  });
}

// ----------------------------------------------------------------------------------------------- 214 · N5B
/** 214 aplicada con este código: categorías de motivo, listas paginadas, avisos de identidad y auditoría con asOf. */
export const NETWORK_N5B = true;

export function centralOfferActionV3(userId: string, offerId: string, action: string, code: string, note: string | null) {
  return central(userId, async (trx) => (await sql<{ r: string }>`
    SELECT public.app_platform_network_offer_action_v3(${offerId}::uuid, ${action}, ${code}, ${note}) AS r`.execute(trx)).rows[0].r);
}
export function centralReviewReportV3(userId: string, reportId: string, decision: string, code: string, note: string | null) {
  return central(userId, async (trx) => (await sql<{ r: string }>`
    SELECT public.app_platform_network_review_report_v3(${reportId}::uuid, ${decision}, ${code}, ${note}) AS r`.execute(trx)).rows[0].r);
}
export function setCentralSettingsV3(userId: string, s: { maxActiveOffersPerOrg: number; maxActiveApplicationsPerCaregiver: number; reportPauseThreshold: number },
                                     code: string, note: string | null, expectedUpdatedAt: string) {
  return central(userId, async (trx) => { await sql`SELECT public.app_platform_network_set_settings_v3(${s.maxActiveOffersPerOrg}, ${s.maxActiveApplicationsPerCaregiver},
                                                            ${s.reportPauseThreshold}, ${code}, ${note}, ${expectedUpdatedAt}::timestamptz)`.execute(trx); });
}
export interface PageCursor { ts: string; id: string }
const US = (col: string) => sql.raw(`to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
/** A6: página de ofertas (más recientes primero). El cursor lleva la fecha con microsegundos para no repetir ni saltar filas. */
export function centralOffersPage(userId: string, organizationId: string | null, status: string | null, cursor: PageCursor | null, limit: number) {
  return central(userId, async (trx) => {
    const all = rows(await sql`SELECT ${US("p.published_at")} AS page_ts, p.* FROM public.app_platform_network_offers_page(${organizationId}::uuid, ${status},
                                 ${cursor?.ts ?? null}::timestamptz, ${cursor?.id ?? null}::uuid, ${limit + 1}) p`.execute(trx));
    const page = all.slice(0, limit);
    const last = page[page.length - 1] as Record<string, unknown> | undefined;
    return { items: page.map(({ pageTs: _t, ...rest }) => rest), next: all.length > limit && last ? { ts: String(last.pageTs), id: String(last.id) } : null };
  });
}
export function centralReportsPage(userId: string, status: string | null, offerId: string | null, organizationId: string | null, cursor: PageCursor | null, limit: number) {
  return central(userId, async (trx) => {
    const all = rows(await sql`SELECT ${US("p.created_at")} AS page_ts, p.* FROM public.app_platform_network_reports_page(${status}, ${offerId}::uuid, ${organizationId}::uuid,
                                 ${cursor?.ts ?? null}::timestamptz, ${cursor?.id ?? null}::uuid, ${limit + 1}) p`.execute(trx));
    const page = all.slice(0, limit);
    const last = page[page.length - 1] as Record<string, unknown> | undefined;
    return { items: page.map(({ pageTs: _t, ...rest }) => rest), next: all.length > limit && last ? { ts: String(last.pageTs), id: String(last.id) } : null };
  });
}
/** A5: identidades vigentes que vencen en `days` días (y vencidas hace ≤ 30), con los avisos ya enviados. */
export function centralIdentityExpiring(userId: string, days: number) {
  return central(userId, async (trx) => rows(await sql`
    SELECT organization_id, organization_name, verification_id, to_char(expires_on, 'YYYY-MM-DD') AS expires_on, days_left, alerts, org_alerts, offers_paused_identity
      FROM public.app_platform_network_identity_expiring(${days})`.execute(trx)));
}
export interface AuditCursorV2 extends AuditCursor { asOf: string }
/**
 * Auditoría con «hasta» fijo: la primera página fija asOf (instante del servidor) y todas las siguientes lo reutilizan;
 * `countThroughLast` dice cuántas filas hay hasta la última devuelta, para detectar las que llegan tarde.
 */
export function centralAuditV2(userId: string, q: Omit<AuditQuery, "cursor"> & { cursor: AuditCursorV2 | null }) {
  return central(userId, async (trx) => {
    const asOf = q.cursor?.asOf ?? (await sql<{ t: string }>`SELECT ${US("now()")} AS t`.execute(trx)).rows[0].t;
    const r = await sql<Record<string, unknown>>`
      SELECT ${US("a.sort_ts")} AS sort_ts_text, a.*
        FROM public.app_platform_network_audit_v2(${q.organizationId}::uuid, ${q.offerId}::uuid, ${q.sources}::text[], ${q.from}::timestamptz, ${q.to}::timestamptz,
                                                  ${asOf}::timestamptz, ${q.cursor?.ts ?? null}::timestamptz, ${q.cursor?.src ?? null}::integer, ${q.cursor?.key ?? null},
                                                  ${q.limit + 1}) a`.execute(trx);
    const all = rows(r);
    const page = all.slice(0, q.limit);
    const last = page[page.length - 1] as Record<string, unknown> | undefined;
    let countThroughLast: number | null = null;
    if (last) {
      countThroughLast = (await sql<{ n: number }>`
        SELECT public.app_platform_network_audit_count(${q.organizationId}::uuid, ${q.offerId}::uuid, ${q.sources}::text[], ${q.from}::timestamptz, ${q.to}::timestamptz,
                                                       ${asOf}::timestamptz, ${String(last.sortTsText)}::timestamptz, ${Number(last.src)}::integer, ${String(last.key)}) AS n`.execute(trx)).rows[0].n;
    }
    const next = all.length > q.limit && last ? { ts: String(last.sortTsText), src: Number(last.src), key: String(last.key), asOf } : null;
    return { items: page.map(({ sortTsText, sortTs: _ignored, ...rest }) => ({ occurredAt: sortTsText, ...rest })), next, asOf, countThroughLast };
  });
}

// ----------------------------------------------------------------------------------------------- tarea periódica
export async function runNetworkTick(): Promise<Record<string, number>> {
  const r = await sql<{ out: Record<string, number> }>`SELECT public.app_network_tick() AS out`.execute(db);
  const out = r.rows[0]?.out ?? {};
  if (!NETWORK_N5B) return out;
  // 214 (A5): avisos de identidad por vencer, idempotentes. Si 198 se saltó (sin SHIFT_BOARD), este también.
  // Sin la 214 (código desplegado antes que la migración, o 214 revertida) se omite sin fallar.
  try {
    const a = await sql<{ out: Record<string, number> }>`SELECT public.app_network_identity_expiry_tick() AS out`.execute(db);
    return { ...out, ...(a.rows[0]?.out ?? {}) };
  } catch (err) {
    if ((err as { code?: string })?.code === "42883") return out;
    throw err;
  }
}
/**
 * 216 (N5P): entrega los avisos de retención por reportes diferidos a las ventanas de 07:00 y 17:00. Independiente del resto
 * de la tarea (un fallo de 198 o 214 no la bloquea) y aunque Network esté apagado. Sin la 216 devuelve null sin fallar.
 */
export async function deliverDeferredNotices(): Promise<number | null> {
  try {
    return Number((await sql<{ n: number }>`SELECT public.app_network_deferred_notices_tick() AS n`.execute(db)).rows[0]?.n ?? 0);
  } catch (err) {
    if ((err as { code?: string })?.code === "42883") return null;
    throw err;
  }
}
/** 216: cuántos avisos diferidos ya vencieron sin entregarse (null sin la 216). Solo un número. */
export async function overdueDeferredNotices(): Promise<number | null> {
  try {
    return Number((await sql<{ n: number }>`SELECT public.app_network_deferred_notices_overdue() AS n`.execute(db)).rows[0]?.n ?? 0);
  } catch (err) {
    if ((err as { code?: string })?.code === "42883") return null;
    throw err;
  }
}
