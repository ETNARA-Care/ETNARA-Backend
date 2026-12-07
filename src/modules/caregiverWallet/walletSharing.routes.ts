import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import { InvalidTenantContextError, MembershipNotActiveError } from "../../context/errors.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import { respondInternalError } from "../../observability/internalError.js";
import { WalletError, isWalletEnabled } from "./caregiverWallet.service.js";
import { streamSharedDocument } from "./walletSharedStream.js";
import { accessLogLimit, uuidParam, walletGrantCreateSchema, walletViewerSchema } from "./caregiverWallet.validation.js";
import {
  createGrant, getAccessLog, getMyGrants, listOrgViewers, listSharedCredentials, revokeGrant, revokeOrganization, setOrgViewer,
} from "./walletSharing.service.js";

/**
 * 192 · PR 3a: compartir la cartera con una organización.
 *
 * Con CAREGIVER_WALLET apagado: conceder, ver y descargar responden 404 NOT_AVAILABLE (y la base también se niega).
 * Consultar lo compartido, el registro de accesos y REVOCAR funcionan siempre: retirar un permiso nunca depende del
 * interruptor. El interruptor no es la barrera de seguridad: la base exige consentimiento aprobado, relación laboral
 * activa, persona autorizada con rol de gestión y concesión activa en cada llamada.
 */
const router = Router();
type Handler = (req: AuthenticatedRequest, res: Response) => Promise<void>;

const route = (scope: string, handler: Handler) => async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try { await handler(req, res); } catch (err) {
    if (res.headersSent) { if (!res.destroyed) res.destroy(); return; }
    if (err instanceof WalletError) return void res.status(err.status).json({ error: err.code === "WALLET_NOT_AVAILABLE" ? "NOT_AVAILABLE" : err.code });
    if (err instanceof MembershipNotActiveError) return void res.status(403).json({ error: "FORBIDDEN" });
    if (err instanceof InvalidTenantContextError) return void res.status(400).json({ error: "INVALID_ID" });
    respondInternalError(res, scope, err, req);
  }
};

const walletEnabled = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (!(await isWalletEnabled())) { res.setHeader("Cache-Control", "no-store"); return void res.status(404).json({ error: "NOT_AVAILABLE" }); }
    next();
  } catch (err) { respondInternalError(res, "caregiver-wallet-sharing-switch", err, req); }
};

// ------------------------------------------------------------------------------------------- cuidador
router.get("/me/wallet/grants", requireAuth, route("caregiver-wallet-grants-list", async (req, res) => {
  res.status(200).json(await getMyGrants(req.auth!.userId));
}));

router.post("/me/wallet/grants", requireAuth, walletEnabled, route("caregiver-wallet-grant-create", async (req, res) => {
  const parsed = walletGrantCreateSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  const r = await createGrant(req.auth!.userId, parsed.data);
  res.status(r.created ? 201 : 200).json(r);
}));

router.delete("/me/wallet/grants/:grantId", requireAuth, route("caregiver-wallet-grant-revoke", async (req, res) => {
  const id = uuidParam.safeParse(req.params.grantId);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  await revokeGrant(req.auth!.userId, id.data);
  res.status(204).end();
}));

router.delete("/me/wallet/grants", requireAuth, route("caregiver-wallet-grant-revoke-org", async (req, res) => {
  const org = uuidParam.safeParse(req.query.organizationId);
  if (!org.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(200).json({ revoked: await revokeOrganization(req.auth!.userId, org.data) });
}));

router.get("/me/wallet/access-log", requireAuth, route("caregiver-wallet-access-log", async (req, res) => {
  const limit = accessLogLimit.safeParse(req.query.limit ?? undefined);
  if (!limit.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(200).json({ items: await getAccessLog(req.auth!.userId, limit.data) });
}));

// ------------------------------------------------------------------------------------------- organización
const orgWorker = z.object({ orgId: z.string().uuid(), workerId: z.string().uuid() });

router.get("/organizations/:orgId/workers/:workerId/shared-credentials", requireAuth, walletEnabled,
  route("org-wallet-shared-list", async (req, res) => {
    const p = orgWorker.safeParse(req.params);
    if (!p.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
    res.status(200).json({ items: await listSharedCredentials(req.auth!.userId, p.data.orgId, p.data.workerId) });
  }));

// Descarga a través del backend (sin URL firmada ni clave del almacenamiento). La ruta antigua /download-url no
// existe: una organización no puede obtener un enlace que sobreviva a una revocación.
router.get("/organizations/:orgId/workers/:workerId/shared-credentials/:grantId/download", requireAuth, walletEnabled,
  route("org-wallet-shared-download", async (req, res) => {
    const p = orgWorker.extend({ grantId: z.string().uuid() }).safeParse(req.params);
    if (!p.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
    try {
      const outcome = await streamSharedDocument(res, { userId: req.auth!.userId, ...p.data });
      if (outcome !== "COMPLETED") console.info(JSON.stringify({ event: "wallet_shared_stream_interrupted", outcome }));
    } catch (err) {
      if (err instanceof WalletError && err.code === "WALLET_DOWNLOAD_BUSY") res.setHeader("Retry-After", "5");
      if (err instanceof WalletError && err.code === "WALLET_DOWNLOAD_RATE_LIMIT") res.setHeader("Retry-After", "3600");
      throw err;
    }
  }));

// Personas autorizadas a ver la cartera compartida (solo administración; revocar funciona siempre).
router.get("/organizations/:orgId/wallet-viewers", requireAuth, route("org-wallet-viewers-list", async (req, res) => {
  const org = uuidParam.safeParse(req.params.orgId);
  if (!org.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(200).json({ items: await listOrgViewers(req.auth!.userId, org.data) });
}));

router.post("/organizations/:orgId/wallet-viewers", requireAuth, route("org-wallet-viewers-set", async (req, res) => {
  const org = uuidParam.safeParse(req.params.orgId);
  const body = walletViewerSchema.safeParse(req.body);
  if (!org.success || !body.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(200).json(await setOrgViewer(req.auth!.userId, org.data, body.data));
}));

export default router;
