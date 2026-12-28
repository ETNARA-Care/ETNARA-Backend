import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import { InvalidTenantContextError, ProductNotEnabledError, UnauthorizedPlatformAccessError } from "../../context/errors.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import { respondInternalError } from "../../observability/internalError.js";
import { isTenantAccessDenied, TENANT_ACCESS_DENIED_BODY } from "../../security/tenantAccessDenied.js";
import { BillingObjectIntegrityError, BillingStorageNotConfiguredError, getBillingObjectVerified } from "../billing/billingStorage.js";
import * as svc from "./network.service.js";
import { NetworkError } from "./network.service.js";
import { NETWORK_TICK_MINUTES, networkJobStatus } from "./network.worker.js";

/**
 * 198 · ETNARA Network N1 — rutas.
 *   /me/network/*                         cuidadora (cualquier profesional con perfil, también independientes)
 *   /organizations/:id/network/*          administración de la organización con Network (con o sin Care)
 *   /platform/network/*, /platform/organizations/:id/network-identity   ETNARA Central
 * Los reportes de ofertas sospechosas se llaman «flags» en las rutas: no son exportaciones ni informes (la guarda de
 * exportaciones, verifyExportReportSecurity, sigue intacta y sin excepciones para ellas).
 * Con SHIFT_BOARD apagado las rutas de cuidadora y organización responden 404 NOT_AVAILABLE antes de leer el cuerpo
 * (y la base también se niega). Las de Central funcionan para preparar (identidad, límites) sin encender nada.
 */
const router = Router();
type Handler = (req: AuthenticatedRequest, res: Response) => Promise<void>;
const uuid = z.string().uuid();
const isoDate = z.string().datetime({ offset: true });

const route = (scope: string, handler: Handler) => async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try { await handler(req, res); } catch (err) {
    if (res.headersSent) { if (!res.destroyed) res.destroy(); return; }
    if (err instanceof NetworkError) {
      if (err.code === "NETWORK_NOT_AVAILABLE") return void res.status(404).json({ error: "NOT_AVAILABLE" });
      return void res.status(err.status).json(err.detail ? { error: err.code, category: err.detail, ...(err.word ? { word: err.word } : {}) } : { error: err.code });
    }
    if (err instanceof ProductNotEnabledError) return void res.status(403).json({ error: "PRODUCT_NOT_AVAILABLE" });
    if (isTenantAccessDenied(err)) return void res.status(403).json(TENANT_ACCESS_DENIED_BODY);
    if (err instanceof UnauthorizedPlatformAccessError) return void res.status(403).json({ error: "PLATFORM_ADMIN_REQUIRED" });
    if (err instanceof InvalidTenantContextError) return void res.status(400).json({ error: "INVALID_ID" });
    respondInternalError(res, scope, err, req);
  }
};

const enabled = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (!(await svc.isNetworkEnabled())) { res.setHeader("Cache-Control", "no-store"); return void res.status(404).json({ error: "NOT_AVAILABLE" }); }
    next();
  } catch (err) { respondInternalError(res, "network-switch", err, req); }
};

function ids(req: AuthenticatedRequest, ...names: string[]): string[] | null {
  const out: string[] = [];
  for (const n of names) { const p = uuid.safeParse(req.params[n]); if (!p.success) return null; out.push(p.data); }
  return out;
}
const bad = (res: Response, code = "INVALID_PAYLOAD") => void res.status(400).json({ error: code });

// ------------------------------------------------------------------------------------------------ cuidadora
const listQuery = z.object({
  municipalities: z.string().max(400).optional(), careSetting: z.enum(["DOMICILIO", "HOGAR_ENVEJECIENTES", "CENTRO_DIURNO"]).optional(),
  from: isoDate.optional(), to: isoDate.optional(), compatible: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(), offset: z.coerce.number().int().min(0).max(10000).optional(),
}).strict();

router.get("/me/network/offers", requireAuth, enabled, route("network-offers", async (req, res) => {
  const q = listQuery.safeParse(req.query);
  if (!q.success) return bad(res);
  const municipalities = q.data.municipalities ? q.data.municipalities.split(",").map((m) => m.trim()).filter(Boolean).slice(0, 20) : undefined;
  res.json({ items: await svc.listOffers(req.auth!.userId, { ...q.data, municipalities, compatibleOnly: q.data.compatible === "true" }) });
}));

router.get("/me/network/consent", requireAuth, enabled, route("network-consent", async (req, res) => {
  res.json(await svc.applicationConsent(req.auth!.userId));
}));

router.get("/me/network/offers/:offerId", requireAuth, enabled, route("network-offer", async (req, res) => {
  const p = ids(req, "offerId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ offer: await svc.getOffer(req.auth!.userId, p[0]) });
}));

router.get("/me/network/offers/:offerId/logo", requireAuth, enabled, route("network-offer-logo", async (req, res) => {
  const p = ids(req, "offerId"); if (!p) return bad(res, "INVALID_ID");
  const logo = await svc.offerLogo(req.auth!.userId, p[0]);
  if (!logo) return void res.status(404).json({ error: "LOGO_NOT_FOUND" });
  try {
    const body = await getBillingObjectVerified(logo.object_key, logo.sha256);
    res.setHeader("Content-Type", logo.content_type);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).send(body);
  } catch (e) {
    if (e instanceof BillingStorageNotConfiguredError || e instanceof BillingObjectIntegrityError) return void res.status(404).json({ error: "LOGO_NOT_FOUND" });
    throw e;
  }
}));

// 219: sharePhoto (opcional, por defecto false) comparte la foto de perfil con esta solicitud.
const applySchema = z.object({ credentialIds: z.array(uuid).max(10).optional(), consentVersion: z.string().min(1).max(40).optional(), sharePhoto: z.boolean().optional() }).strict();
router.post("/me/network/offers/:offerId/applications", requireAuth, enabled, route("network-apply", async (req, res) => {
  const p = ids(req, "offerId"); if (!p) return bad(res, "INVALID_ID");
  const b = applySchema.safeParse(req.body ?? {}); if (!b.success) return bad(res);
  res.status(201).json({ id: await svc.apply(req.auth!.userId, p[0], b.data.credentialIds ?? [], b.data.consentVersion ?? null, b.data.sharePhoto === true) });
}));

const reportSchema = z.object({
  reason: z.enum(["PAY_MISLEADING", "FAKE_ORGANIZATION", "ASKS_FOR_MONEY", "PERSONAL_DATA", "INAPPROPRIATE", "OTHER"]),
  note: z.string().trim().min(1).max(300).optional(),
}).strict();
router.post("/me/network/offers/:offerId/flags", requireAuth, enabled, route("network-report", async (req, res) => {
  const p = ids(req, "offerId"); if (!p) return bad(res, "INVALID_ID");
  const b = reportSchema.safeParse(req.body); if (!b.success) return bad(res);
  await svc.report(req.auth!.userId, p[0], b.data.reason, b.data.note ?? null);
  res.status(201).json({ ok: true });
}));

router.get("/me/network/applications", requireAuth, enabled, route("network-my-applications", async (req, res) => {
  res.json({ items: await svc.myApplications(req.auth!.userId) });
}));

router.post("/me/network/applications/:applicationId/withdraw", requireAuth, enabled, route("network-withdraw", async (req, res) => {
  const p = ids(req, "applicationId"); if (!p) return bad(res, "INVALID_ID");
  await svc.withdraw(req.auth!.userId, p[0]);
  res.json({ status: "WITHDRAWN" });
}));

// Revocar consentimientos antes de la contratación: siempre disponible, también con la oferta pausada.
router.post("/me/network/applications/:applicationId/revoke-consent", requireAuth, enabled, route("network-revoke-consent", async (req, res) => {
  const p = ids(req, "applicationId"); if (!p) return bad(res, "INVALID_ID");
  // Dentro de ETNARA, revocar la unión termina la solicitud (WITHDRAWN); en contratación externa deja de compartir el contacto.
  res.json({ status: await svc.revokeConsent(req.auth!.userId, p[0]) });
}));

const respondSchema = z.object({
  accept: z.boolean(), sharePhone: z.boolean().optional(), shareEmail: z.boolean().optional(), joinOrganization: z.boolean().optional(),
}).strict();
router.post("/me/network/applications/:applicationId/respond", requireAuth, enabled, route("network-respond", async (req, res) => {
  const p = ids(req, "applicationId"); if (!p) return bad(res, "INVALID_ID");
  const b = respondSchema.safeParse(req.body); if (!b.success) return bad(res);
  res.json({ status: await svc.respond(req.auth!.userId, p[0], b.data) });
}));

// ------------------------------------------------------------------------------------------------ administración
const ORG = "/organizations/:organizationId/network";
const offerSchema = z.object({
  title: z.string().trim().min(5).max(80), description: z.string().max(1000).nullable().optional(),
  role: z.enum(["Cuidador/a", "Acompañante", "Asistente de cuidado personal", "Cuidado nocturno", "Relevo (respiro familiar)"]),
  careSetting: z.enum(["DOMICILIO", "HOGAR_ENVEJECIENTES", "CENTRO_DIURNO"]), municipality: z.string().min(2).max(40),
  startsAt: isoDate, endsAt: isoDate, payType: z.enum(["HOURLY", "PER_SHIFT"]),
  payAmountCents: z.number().int().min(100).max(10000000), seats: z.number().int().min(1).max(20).optional(),
  requiredCredentialCodes: z.array(z.string().regex(/^[A-Z0-9_]{2,40}$/)).max(10).optional(),
}).strict();

router.get(`${ORG}/identity`, requireAuth, enabled, route("network-org-identity", async (req, res) => {
  const p = ids(req, "organizationId"); if (!p) return bad(res, "INVALID_ID");
  res.json(await svc.orgIdentity(req.auth!.userId, p[0]));
}));
// 215 (N5C): lo que admite el backend para el portal de la organización.
const orgCapabilities = async () => { const on = await svc.n5cApplied(); return { orgPause: on, release: on, decisions: on }; };
router.get(`${ORG}/offers`, requireAuth, enabled, route("network-org-offers", async (req, res) => {
  const p = ids(req, "organizationId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ items: await svc.orgOffers(req.auth!.userId, p[0]), capabilities: await orgCapabilities() });
}));
router.post(`${ORG}/offers`, requireAuth, enabled, route("network-org-offer-create", async (req, res) => {
  const p = ids(req, "organizationId"); if (!p) return bad(res, "INVALID_ID");
  const b = offerSchema.safeParse(req.body); if (!b.success) return bad(res);
  res.status(201).json({ id: await svc.saveOffer(req.auth!.userId, p[0], null, b.data) });
}));
router.get(`${ORG}/offers/:offerId`, requireAuth, enabled, route("network-org-offer", async (req, res) => {
  const p = ids(req, "organizationId", "offerId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ offer: await svc.orgOffer(req.auth!.userId, p[0], p[1]), capabilities: await orgCapabilities() });
}));
router.put(`${ORG}/offers/:offerId`, requireAuth, enabled, route("network-org-offer-update", async (req, res) => {
  const p = ids(req, "organizationId", "offerId"); if (!p) return bad(res, "INVALID_ID");
  const b = offerSchema.safeParse(req.body); if (!b.success) return bad(res);
  res.json({ id: await svc.saveOffer(req.auth!.userId, p[0], p[1], b.data) });
}));
const publishSchema = z.object({ expiresAt: isoDate.optional() }).strict();
router.post(`${ORG}/offers/:offerId/publish`, requireAuth, enabled, route("network-org-offer-publish", async (req, res) => {
  const p = ids(req, "organizationId", "offerId"); if (!p) return bad(res, "INVALID_ID");
  const b = publishSchema.safeParse(req.body ?? {}); if (!b.success) return bad(res);
  res.json({ status: "PUBLISHED", expiresAt: await svc.publishOffer(req.auth!.userId, p[0], p[1], b.data.expiresAt ?? null) });
}));
router.post(`${ORG}/offers/:offerId/resume`, requireAuth, enabled, route("network-org-offer-resume", async (req, res) => {
  const p = ids(req, "organizationId", "offerId"); if (!p) return bad(res, "INVALID_ID");
  const r = await svc.resumeOffer(req.auth!.userId, p[0], p[1]);
  // 215: si entretanto alcanzó el umbral de reportes, queda retenida por reportes (no se publica).
  res.json(r === "PAUSED_REPORTS" ? { status: "PAUSED", pausedReason: "REPORTS" } : { status: "PUBLISHED" });
}));
// 215 (N5C): pausa voluntaria (solo una oferta publicada y sin selecciones vigentes), liberación e historial.
const orgReasonSchema = z.object({ reasonCode: z.string().regex(/^[A-Z_]{3,40}$/), reasonNote: z.string().max(1000).optional() }).strict();
const orgNote = (n: string | undefined) => (n === undefined || n.trim() === "" ? null : n.trim());
// Longitud en caracteres (puntos de código), como char_length en la base y el contador del navegador.
const noteTooLong = (n: string | null) => n !== null && [...n].length > 300;
// Liberar exige además la confirmación explícita en el cuerpo (no solo en la interfaz).
const releaseSchema = orgReasonSchema.extend({ confirm: z.literal(true) }).strict();
router.post(`${ORG}/offers/:offerId/pause`, requireAuth, enabled, route("network-org-offer-pause", async (req, res) => {
  const p = ids(req, "organizationId", "offerId"); if (!p) return bad(res, "INVALID_ID");
  const b = orgReasonSchema.safeParse(req.body); if (!b.success) return bad(res);
  const note = orgNote(b.data.reasonNote); if (noteTooLong(note)) return bad(res, "REASON_REQUIRED");
  res.json({ status: await svc.pauseOffer(req.auth!.userId, p[0], p[1], b.data.reasonCode, note), pausedReason: "ORGANIZATION" });
}));
router.post(`${ORG}/applications/:applicationId/release`, requireAuth, enabled, route("network-org-release", async (req, res) => {
  const p = ids(req, "organizationId", "applicationId"); if (!p) return bad(res, "INVALID_ID");
  const b = releaseSchema.safeParse(req.body); if (!b.success) return bad(res);
  const note = orgNote(b.data.reasonNote); if (noteTooLong(note)) return bad(res, "REASON_REQUIRED");
  res.json({ status: await svc.releaseApplication(req.auth!.userId, p[0], p[1], b.data.reasonCode, note) });
}));
router.get(`${ORG}/offers/:offerId/decisions`, requireAuth, enabled, route("network-org-decisions", async (req, res) => {
  const p = ids(req, "organizationId", "offerId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ items: await svc.orgDecisions(req.auth!.userId, p[0], p[1]) });
}));
router.post(`${ORG}/offers/:offerId/close`, requireAuth, enabled, route("network-org-offer-close", async (req, res) => {
  const p = ids(req, "organizationId", "offerId"); if (!p) return bad(res, "INVALID_ID");
  await svc.closeOffer(req.auth!.userId, p[0], p[1]);
  res.json({ status: "CLOSED" });
}));
router.get(`${ORG}/offers/:offerId/applications`, requireAuth, enabled, route("network-org-applications", async (req, res) => {
  const p = ids(req, "organizationId", "offerId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ items: await svc.orgApplications(req.auth!.userId, p[0], p[1]) });
}));
router.get(`${ORG}/applications/:applicationId/credentials`, requireAuth, enabled, route("network-org-application-credentials", async (req, res) => {
  const p = ids(req, "organizationId", "applicationId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ items: await svc.orgApplicationCredentials(req.auth!.userId, p[0], p[1]) });
}));
const decisionSchema = z.object({ action: z.enum(["SHORTLIST", "SELECT", "REJECT"]) }).strict();
router.post(`${ORG}/applications/:applicationId/decision`, requireAuth, enabled, route("network-org-decision", async (req, res) => {
  const p = ids(req, "organizationId", "applicationId"); if (!p) return bad(res, "INVALID_ID");
  const b = decisionSchema.safeParse(req.body); if (!b.success) return bad(res);
  res.json({ status: await svc.decide(req.auth!.userId, p[0], p[1], b.data.action) });
}));
router.post(`${ORG}/applications/:applicationId/hire`, requireAuth, enabled, route("network-org-hire", async (req, res) => {
  const p = ids(req, "organizationId", "applicationId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ status: "HIRED", hireMode: await svc.confirmHire(req.auth!.userId, p[0], p[1]) });
}));
router.get(`${ORG}/applications/:applicationId/contact`, requireAuth, enabled, route("network-org-contact", async (req, res) => {
  const p = ids(req, "organizationId", "applicationId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ contact: await svc.applicationContact(req.auth!.userId, p[0], p[1]) });
}));

// ------------------------------------------------------------------------------------------------ ETNARA Central
const settingsSchema = z.object({
  maxActiveOffersPerOrg: z.number().int().min(1).max(500), maxActiveApplicationsPerCaregiver: z.number().int().min(1).max(200),
  reportPauseThreshold: z.number().int().min(1).max(20),
}).strict();
// 212 (N5A): capacidades para que cada frontend use solo lo que el backend admite (compatibilidad en ambos sentidos).
const capabilities = () => ({ auditV2: true, offerById: true, reasonRequired: svc.NETWORK_AUDIT_PHASE === 2,
  // 214 (N5B): motivos por categoría, listas paginadas, identidades por vencer y auditoría con «hasta» fijo.
  reasonCodes: svc.NETWORK_N5B, pagedLists: svc.NETWORK_N5B, identityExpiring: svc.NETWORK_N5B, auditAsOf: svc.NETWORK_N5B,
  // 215 (N5C): decisiones de las organizaciones en la auditoría (fuente ORGANIZATION).
  orgDecisions: svc.NETWORK_N5C });
// Categoría de motivo (214) y nota opcional; la base decide qué categorías admite cada decisión y exige nota en OTRO.
const reasonCode = z.string().regex(/^[A-Z_]{3,40}$/);
const reasonNote = z.string().max(1000);
const noteOk = (n: string | undefined) => n === undefined || n.trim().length <= 200;
// Motivo administrativo (10–300). En fase 1 puede faltar en moderación y límites (frontend anterior); en fase 2 no.
const adminReason = z.string().trim().min(10).max(300);
// N5E · indicador interno de la tarea de Network (solo Central con sesión; sin datos personales ni configuración).
router.get("/platform/network/job-status", requireAuth, route("network-central-job-status", async (req, res) => {
  const overdueNotices = await svc.centralOverdueDeferredNotices(req.auth!.userId);
  const s = networkJobStatus();
  const minutesSinceLastTick = s.lastTickAt ? Math.floor((Date.now() - Date.parse(s.lastTickAt)) / 60_000) : null;
  res.setHeader("Cache-Control", "no-store");
  // Margen: los avisos de una ventana (07:00 o 17:00 de Puerto Rico, UTC−4 sin horario de verano) se entregan en la
  // siguiente ejecución; durante los primeros 2 intervalos tras la ventana, tenerlos pendientes no es una alarma.
  const pr = new Date(Date.now() - 4 * 3_600_000);
  const minutesOfDay = pr.getUTCHours() * 60 + pr.getUTCMinutes();
  const inGrace = [7 * 60, 17 * 60].some((w) => minutesOfDay >= w && minutesOfDay < w + 2 * NETWORK_TICK_MINUTES);
  res.json({ ...s, intervalMinutes: NETWORK_TICK_MINUTES, minutesSinceLastTick, overdueNotices,
    healthy: s.networkJob === "on" && s.lastTickOk === true && minutesSinceLastTick !== null && minutesSinceLastTick <= 3 * NETWORK_TICK_MINUTES
      && ((overdueNotices ?? 0) === 0 || inGrace) });
}));
router.get("/platform/network/settings", requireAuth, route("network-central-settings", async (req, res) => {
  res.json({ settings: await svc.centralSettings(req.auth!.userId), capabilities: capabilities() });
}));
const settingsBodySchema = settingsSchema.extend({ reason: z.string().max(1000).optional(), reasonCode: reasonCode.optional(), reasonNote: reasonNote.optional(),
  expectedUpdatedAt: isoDate.optional() }).strict();
router.put("/platform/network/settings", requireAuth, route("network-central-settings-set", async (req, res) => {
  const b = settingsBodySchema.safeParse(req.body); if (!b.success) return bad(res);
  const { reason, reasonCode: code, reasonNote: note, expectedUpdatedAt, ...values } = b.data;
  if (code !== undefined) {
    if (reason !== undefined || !noteOk(note)) return bad(res, "REASON_REQUIRED");
    if (!expectedUpdatedAt) return bad(res, "SETTINGS_VERSION_REQUIRED");
    await svc.setCentralSettingsV3(req.auth!.userId, values, code, note?.trim() || null, expectedUpdatedAt);
    return void res.json({ settings: await svc.centralSettings(req.auth!.userId), capabilities: capabilities() });
  }
  if (reason !== undefined && !reasonOk(reason)) return bad(res, "REASON_REQUIRED");
  if (!reason && svc.NETWORK_AUDIT_PHASE === 2) return bad(res, "REASON_REQUIRED");
  // Fase 2: la versión leída es obligatoria; sin ella ganaría en silencio el último en guardar.
  if (!expectedUpdatedAt && svc.NETWORK_AUDIT_PHASE === 2) return bad(res, "SETTINGS_VERSION_REQUIRED");
  await svc.setCentralSettingsV2(req.auth!.userId, values, reason ?? null, expectedUpdatedAt ?? null);
  res.json({ settings: await svc.centralSettings(req.auth!.userId), capabilities: capabilities() });
}));
const pageCursorSchema = z.object({ ts: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/), id: uuid }).strict();
const pageQuery = { cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).optional() };
const decodeCursor = <T>(raw: string | undefined, schema: z.ZodType<T>): T | null | "bad" => {
  if (!raw) return null;
  let parsed: unknown = null;
  try { parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")); } catch { parsed = null; }
  const c = schema.safeParse(parsed); return c.success ? c.data : "bad";
};
const encodeCursor = (c: unknown) => (c ? Buffer.from(JSON.stringify(c)).toString("base64url") : null);
const centralOffersQuery = z.object({ organizationId: uuid.optional(), status: z.enum(["PUBLISHED", "PAUSED", "FILLED", "CLOSED", "EXPIRED"]).optional(), ...pageQuery }).strict();
router.get("/platform/network/offers", requireAuth, route("network-central-offers", async (req, res) => {
  const q = centralOffersQuery.safeParse(req.query); if (!q.success) return bad(res);
  // A6 (214): con limit o cursor, página con cursor; sin ellos, la lista de siempre (200 como máximo) para el frontend anterior.
  if (q.data.limit !== undefined || q.data.cursor !== undefined) {
    const c = decodeCursor(q.data.cursor, pageCursorSchema); if (c === "bad") return bad(res);
    const r = await svc.centralOffersPage(req.auth!.userId, q.data.organizationId ?? null, q.data.status ?? null, c, q.data.limit ?? 50);
    return void res.json({ items: r.items, nextCursor: encodeCursor(r.next) });
  }
  res.json({ items: await svc.centralOffersV2(req.auth!.userId, q.data.organizationId ?? null, q.data.status ?? null) });
}));
// A5 (214): identidades por vencer en los próximos `days` días (0–90; 30 por defecto) y vencidas hace ≤ 30 días.
const expiringQuery = z.object({ days: z.coerce.number().int().min(0).max(90).optional() }).strict();
router.get("/platform/network/identity-expiring", requireAuth, route("network-central-identity-expiring", async (req, res) => {
  const q = expiringQuery.safeParse(req.query); if (!q.success) return bad(res);
  res.json({ items: await svc.centralIdentityExpiring(req.auth!.userId, q.data.days ?? 30) });
}));
// A10: una oferta por id, aunque no esté entre las 200 más recientes.
router.get("/platform/network/offers/:offerId", requireAuth, route("network-central-offer", async (req, res) => {
  const p = ids(req, "offerId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ offer: await svc.centralOffer(req.auth!.userId, p[0]) });
}));
// Motivo ausente, vacío o fuera de 10–300 → REASON_REQUIRED (mismo código en todas las decisiones de Central).
const reasonOk = (r: unknown) => typeof r === "string" && adminReason.safeParse(r).success;
const offerActionSchema = z.object({ action: z.enum(["PAUSE", "RESUME", "CLOSE"]), reason: z.string().max(1000).optional(),
  reasonCode: reasonCode.optional(), reasonNote: reasonNote.optional() }).strict();
router.post("/platform/network/offers/:offerId/action", requireAuth, route("network-central-offer-action", async (req, res) => {
  const p = ids(req, "offerId"); if (!p) return bad(res, "INVALID_ID");
  const b = offerActionSchema.safeParse(req.body); if (!b.success) return bad(res);
  if (b.data.reasonCode !== undefined) {
    if (b.data.reason !== undefined || !noteOk(b.data.reasonNote)) return bad(res, "REASON_REQUIRED");
    const st = await svc.centralOfferActionV3(req.auth!.userId, p[0], b.data.action, b.data.reasonCode, b.data.reasonNote?.trim() || null);
    return void res.json({ ok: true, status: st });
  }
  if (!reasonOk(b.data.reason)) return bad(res, "REASON_REQUIRED");
  // 212: el motivo ya no solo se valida: queda en la auditoría con el resultado que decidió el servidor.
  const status = await svc.centralOfferActionV2(req.auth!.userId, p[0], b.data.action, b.data.reason!);
  res.json({ ok: true, status });
}));
const reportsQuery = z.object({ status: z.enum(["PENDING", "UPHELD", "DISMISSED"]).optional(), offerId: uuid.optional(), organizationId: uuid.optional(),
  ...pageQuery }).strict();
router.get("/platform/network/flags", requireAuth, route("network-central-reports", async (req, res) => {
  const q = reportsQuery.safeParse(req.query); if (!q.success) return bad(res);
  if (q.data.limit !== undefined || q.data.cursor !== undefined || q.data.organizationId !== undefined) {
    const c = decodeCursor(q.data.cursor, pageCursorSchema); if (c === "bad") return bad(res);
    const r = await svc.centralReportsPage(req.auth!.userId, q.data.status ?? null, q.data.offerId ?? null, q.data.organizationId ?? null, c, q.data.limit ?? 50);
    return void res.json({ items: r.items, nextCursor: encodeCursor(r.next) });
  }
  res.json({ items: await svc.centralReportsV2(req.auth!.userId, q.data.status ?? null, q.data.offerId ?? null) });
}));
const reviewSchema = z.object({ decision: z.enum(["UPHELD", "DISMISSED"]), reason: z.string().max(1000).optional(),
  reasonCode: reasonCode.optional(), reasonNote: reasonNote.optional() }).strict();
router.post("/platform/network/flags/:reportId/review", requireAuth, route("network-central-review", async (req, res) => {
  const p = ids(req, "reportId"); if (!p) return bad(res, "INVALID_ID");
  const b = reviewSchema.safeParse(req.body); if (!b.success) return bad(res);
  if (b.data.reasonCode !== undefined) {
    if (b.data.reason !== undefined || !noteOk(b.data.reasonNote)) return bad(res, "REASON_REQUIRED");
    const st = await svc.centralReviewReportV3(req.auth!.userId, p[0], b.data.decision, b.data.reasonCode, b.data.reasonNote?.trim() || null);
    return void res.json({ ok: true, offerStatus: st });
  }
  if (b.data.reason !== undefined && !reasonOk(b.data.reason)) return bad(res, "REASON_REQUIRED");
  if (!b.data.reason && svc.NETWORK_AUDIT_PHASE === 2) return bad(res, "REASON_REQUIRED");
  const status = await svc.centralReviewReportV2(req.auth!.userId, p[0], b.data.decision, b.data.reason ?? null);
  res.json({ ok: true, offerStatus: status });
}));
// A3: auditoría unificada con cursor opaco (instante con microsegundos, fuente y clave).
const auditQuery = z.object({
  organizationId: uuid.optional(), offerId: uuid.optional(), sources: z.string().regex(/^(DECISION|EVENT|IDENTITY|PRODUCT|ORGANIZATION)(,(DECISION|EVENT|IDENTITY|PRODUCT|ORGANIZATION)){0,4}$/).optional(),
  from: isoDate.optional(), to: isoDate.optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();
const usTs = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
// 214: el cursor lleva también asOf (el «hasta» fijado por la primera página). Uno de N5A (sin asOf) se rechaza: la
// interfaz vuelve a la primera página.
const cursorSchema = z.object({ ts: usTs, src: z.number().int().min(1).max(5), key: z.string().regex(/^[0-9A-Za-z:-]{1,40}$/), asOf: usTs }).strict();
router.get("/platform/network/audit", requireAuth, route("network-central-audit", async (req, res) => {
  const q = auditQuery.safeParse(req.query); if (!q.success) return bad(res);
  let cursor: svc.AuditCursorV2 | null = null;
  if (q.data.cursor) {
    let parsed: unknown = null;
    try { parsed = JSON.parse(Buffer.from(q.data.cursor, "base64url").toString("utf8")); } catch { parsed = null; }
    const c = cursorSchema.safeParse(parsed); if (!c.success) return bad(res);
    // 214: asOf solo de los últimos 30 minutos (un asOf antiguo o inventado permitiría deducir horas ocultas).
    const age = Date.now() - Date.parse(c.data.asOf);
    if (!(age >= -5_000 && age <= 30 * 60_000)) return void res.status(409).json({ error: "NETWORK_AUDIT_CURSOR_EXPIRED" });
    cursor = c.data;
  }
  const limit = q.data.limit ?? 50;
  const r = await svc.centralAuditV2(req.auth!.userId, { organizationId: q.data.organizationId ?? null, offerId: q.data.offerId ?? null,
    sources: q.data.sources ? q.data.sources.split(",") : null, from: q.data.from ?? null, to: q.data.to ?? null, cursor, limit });
  res.json({ items: r.items, nextCursor: encodeCursor(r.next), asOf: r.asOf, countThroughLast: r.countThroughLast });
}));
const evidenceSchema = z.object({
  evidence: z.array(z.object({
    type: z.enum(["MERCHANT_REGISTRY", "LEGAL_ENTITY_REGISTRY", "LICENSE", "REPRESENTATIVE_ID"]), issuer: z.string().trim().min(2).max(120),
    refLast4: z.string().regex(/^[A-Za-z0-9]{0,4}$/).nullable().optional(), expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  }).strict()).min(1).max(6),
  expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
}).strict();
router.get("/platform/organizations/:organizationId/network-identity", requireAuth, route("network-central-identity", async (req, res) => {
  const p = ids(req, "organizationId"); if (!p) return bad(res, "INVALID_ID");
  res.json({ items: await svc.centralIdentity(req.auth!.userId, p[0]) });
}));
router.post("/platform/organizations/:organizationId/network-identity", requireAuth, route("network-central-identity-verify", async (req, res) => {
  const p = ids(req, "organizationId"); if (!p) return bad(res, "INVALID_ID");
  const b = evidenceSchema.safeParse(req.body); if (!b.success) return bad(res);
  res.status(201).json({ id: await svc.centralVerifyIdentity(req.auth!.userId, p[0], b.data.evidence, b.data.expiresOn ?? null) });
}));
const revokeSchema = z.object({ reason: z.string().trim().min(10).max(300) }).strict();
router.post("/platform/organizations/:organizationId/network-identity/revoke", requireAuth, route("network-central-identity-revoke", async (req, res) => {
  const p = ids(req, "organizationId"); if (!p) return bad(res, "INVALID_ID");
  const b = revokeSchema.safeParse(req.body); if (!b.success) return bad(res);
  res.json({ offersPaused: await svc.centralRevokeIdentity(req.auth!.userId, p[0], b.data.reason) });
}));

export default router;
