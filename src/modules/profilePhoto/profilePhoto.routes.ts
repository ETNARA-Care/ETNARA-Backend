import express, { Router, type Response } from "express";
import { z } from "zod";
import { InvalidTenantContextError, ProductNotEnabledError } from "../../context/errors.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import { respondInternalError } from "../../observability/internalError.js";
import { isTenantAccessDenied, TENANT_ACCESS_DENIED_BODY } from "../../security/tenantAccessDenied.js";
import { PROFILE_PHOTO_MAX_UPLOAD_BYTES } from "./profilePhotoImage.js";
import * as svc from "./profilePhoto.service.js";
import { ProfilePhotoError, type PhotoRef } from "./profilePhoto.service.js";

/**
 * 219 · Foto de perfil profesional — rutas.
 *   /me/profile-photo                                         la propia persona (ver; POST sube o cambia; DELETE elimina)
 *   /me/network/photo-shares, /me/network/applications/:id/photo   compartir por solicitud o revocar
 *   /organizations/:id/network/applications/:id/photo         organización de Network con la solicitud activa y autorizada
 *   /me/care/photo-grants (GET lista, POST {organizationId, grant})   autorizar o revocar por agencia de Care (FOTO-219-A)
 *   /organizations/:id/workers/:membershipId/profile-photo    administración o supervisión de una agencia AUTORIZADA
 * Las imágenes se transmiten desde el backend (sin URL del almacenamiento) y nunca se guardan en caché. Una foto que no
 * existe y una que no se puede ver responden igual (404) para no revelar nada. Con el interruptor apagado: 404.
 */
const router = Router();
const uuid = z.string().uuid();
type Handler = (req: AuthenticatedRequest, res: Response) => Promise<void>;

const route = (scope: string, handler: Handler) => async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try { await handler(req, res); } catch (err) {
    if (res.headersSent) { if (!res.destroyed) res.destroy(); return; }
    if (err instanceof ProfilePhotoError) {
      if (err.code === "PROFILE_PHOTO_NOT_AVAILABLE" || err.code === "NETWORK_NOT_AVAILABLE") return void res.status(404).json({ error: "NOT_AVAILABLE" });
      if (err.code === "PROFILE_PHOTO_INTEGRITY") return void res.status(404).json({ error: "PROFILE_PHOTO_NOT_FOUND" });
      return void res.status(err.status).json({ error: err.code });
    }
    if (err instanceof ProductNotEnabledError) return void res.status(403).json({ error: "PRODUCT_NOT_AVAILABLE" });
    if (isTenantAccessDenied(err)) return void res.status(403).json(TENANT_ACCESS_DENIED_BODY);
    if (err instanceof InvalidTenantContextError) return void res.status(400).json({ error: "INVALID_ID" });
    respondInternalError(res, scope, err, req);
  }
};

const ids = (req: AuthenticatedRequest, ...names: string[]): string[] | null => {
  const out: string[] = [];
  for (const n of names) { const p = uuid.safeParse(req.params[n]); if (!p.success) return null; out.push(p.data); }
  return out;
};

async function sendPhoto(res: Response, ref: PhotoRef | null) {
  if (!ref) return void res.status(404).json({ error: "PROFILE_PHOTO_NOT_FOUND" });
  const body = await svc.readVerified(ref);
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.status(200).send(body);
}

// La persona sube el archivo tal cual (cuerpo binario); el tipo real se comprueba por su contenido, no por esta cabecera.
const imageBody = express.raw({ type: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/avif", "application/octet-stream"],
  limit: PROFILE_PHOTO_MAX_UPLOAD_BYTES });

router.get("/me/profile-photo/status", requireAuth, route("profile-photo-status", async (req, res) => {
  res.json(await svc.myStatus(req.auth!.userId));
}));

router.get("/me/profile-photo", requireAuth, route("profile-photo-me", async (req, res) => {
  await sendPhoto(res, await svc.myPhotoRef(req.auth!.userId));
}));

router.post("/me/profile-photo", requireAuth, (req, res, next) => imageBody(req, res, (err?: unknown) => {
  if (err) {
    const e = err as { type?: string; status?: number };
    res.setHeader("Cache-Control", "no-store");
    if (e.type === "entity.too.large") return void res.status(413).json({ error: "PROFILE_PHOTO_TOO_LARGE" });
    return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  }
  next();
}), route("profile-photo-upload", async (req, res) => {
  if (!Buffer.isBuffer(req.body) || req.body.byteLength === 0) return void res.status(415).json({ error: "PROFILE_PHOTO_UNSUPPORTED_TYPE" });
  res.status(200).json(await svc.upload(req.auth!.userId, req.body));
}));

router.delete("/me/profile-photo", requireAuth, route("profile-photo-delete", async (req, res) => {
  await svc.remove(req.auth!.userId);
  res.status(204).end();
}));

router.get("/me/network/photo-shares", requireAuth, route("profile-photo-shares", async (req, res) => {
  res.json({ applicationIds: await svc.mySharedApplications(req.auth!.userId) });
}));

const shareSchema = z.object({ share: z.boolean() }).strict();
router.post("/me/network/applications/:applicationId/photo", requireAuth, route("profile-photo-share", async (req, res) => {
  const p = ids(req, "applicationId"); if (!p) return void res.status(400).json({ error: "INVALID_ID" });
  const b = shareSchema.safeParse(req.body); if (!b.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.json({ status: await svc.setApplicationPhotoShare(req.auth!.userId, p[0], b.data.share) });
}));

// FOTO-219-A · Care: la cuidadora autoriza o revoca la foto en cada agencia (independiente de Network; nada por defecto).
router.get("/me/care/photo-grants", requireAuth, route("profile-photo-care-grants", async (req, res) => {
  res.json({ agencies: await svc.myCareGrants(req.auth!.userId) });
}));

// La agencia va en el cuerpo: las rutas de /me no llevan organización en la ruta (inventario de la 197).
const grantSchema = z.object({ organizationId: uuid, grant: z.boolean() }).strict();
router.post("/me/care/photo-grants", requireAuth, route("profile-photo-care-grant", async (req, res) => {
  const b = grantSchema.safeParse(req.body); if (!b.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.json({ status: await svc.setCareGrant(req.auth!.userId, b.data.organizationId, b.data.grant) });
}));

router.get("/organizations/:organizationId/network/applications/:applicationId/photo", requireAuth, route("profile-photo-network-org", async (req, res) => {
  const p = ids(req, "organizationId", "applicationId"); if (!p) return void res.status(400).json({ error: "INVALID_ID" });
  await sendPhoto(res, await svc.networkApplicationPhotoRef(req.auth!.userId, p[0], p[1]));
}));

router.get("/organizations/:organizationId/workers/:membershipId/profile-photo", requireAuth, route("profile-photo-care-org", async (req, res) => {
  const p = ids(req, "organizationId", "membershipId"); if (!p) return void res.status(400).json({ error: "INVALID_ID" });
  await sendPhoto(res, await svc.careWorkerPhotoRef(req.auth!.userId, p[0], p[1]));
}));

export default router;
