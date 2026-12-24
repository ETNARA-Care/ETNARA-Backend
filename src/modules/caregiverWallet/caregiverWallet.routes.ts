import express, { Router, type NextFunction, type Response } from "express";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import { respondInternalError } from "../../observability/internalError.js";
import { attemptAborted, beginGenericAttempt } from "../auth/auth.rateLimit.js";
import {
  WalletError, cancelAccountClosure, createWalletCredential, deleteWalletCredential, deleteWalletFile, getAccountClosure,
  getWallet, isWalletEnabled, listWalletTypes, requestAccountClosure, updateWalletCredential, uploadWalletFile, walletDownloadUrl,
} from "./caregiverWallet.service.js";
import {
  WALLET_UPLOAD_TYPES, accountClosureRequestSchema, uuidParam, walletCredentialCreateSchema, walletCredentialUpdateSchema,
  walletFilenameParam, walletUploadContentType,
} from "./caregiverWallet.validation.js";
import { WALLET_MAX_FILE_BYTES, WalletFileRejectedError } from "./walletFileInspection.js";

/**
 * Cartera de credenciales del cuidador (191). Rutas /me/*: solo la persona autenticada, con withUserContext y sin
 * contexto de organización. Con CAREGIVER_WALLET apagado responden 404 NOT_AVAILABLE (salvo consultar o cancelar
 * un cierre de cuenta ya pedido). El interruptor NO es la barrera de aislamiento: la base solo deja ver la cartera
 * a su dueño, con el interruptor encendido o apagado.
 */
const router = Router();
type Handler = (req: AuthenticatedRequest, res: Response) => Promise<void>;

const FILE_REJECT_STATUS: Record<string, number> = {
  WALLET_FILE_TOO_LARGE: 413, WALLET_FILE_TYPE_NOT_ALLOWED: 415, WALLET_FILE_TYPE_MISMATCH: 415,
};

const walletRoute = (scope: string, handler: Handler) => async (req: AuthenticatedRequest, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  try { await handler(req, res); } catch (err) {
    if (err instanceof WalletError) return void res.status(err.status).json({ error: err.code === "WALLET_NOT_AVAILABLE" ? "NOT_AVAILABLE" : err.code });
    if (err instanceof WalletFileRejectedError) return void res.status(FILE_REJECT_STATUS[err.code] ?? 422).json({ error: err.code });
    respondInternalError(res, scope, err, req);
  }
};

/** Corta antes de leer el cuerpo si la cartera está apagada. */
const walletEnabled = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (!(await isWalletEnabled())) { res.setHeader("Cache-Control", "no-store"); return void res.status(404).json({ error: "NOT_AVAILABLE" }); }
    next();
  } catch (err) { respondInternalError(res, "caregiver-wallet-switch", err, req); }
};

router.get("/me/wallet", requireAuth, walletEnabled, walletRoute("caregiver-wallet-get", async (req, res) => {
  res.status(200).json(await getWallet(req.auth!.userId));
}));

router.get("/me/wallet/credential-types", requireAuth, walletEnabled, walletRoute("caregiver-wallet-types", async (req, res) => {
  res.status(200).json({ items: await listWalletTypes(req.auth!.userId) });
}));

router.post("/me/wallet/credentials", requireAuth, walletEnabled, walletRoute("caregiver-wallet-credential-create", async (req, res) => {
  const parsed = walletCredentialCreateSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  const { credentialTypeCode, ...input } = parsed.data;
  res.status(201).json({ id: await createWalletCredential(req.auth!.userId, credentialTypeCode, input) });
}));

router.patch("/me/wallet/credentials/:credentialId", requireAuth, walletEnabled, walletRoute("caregiver-wallet-credential-update", async (req, res) => {
  const id = uuidParam.safeParse(req.params.credentialId);
  const parsed = walletCredentialUpdateSchema.safeParse(req.body);
  if (!id.success || !parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  await updateWalletCredential(req.auth!.userId, id.data, parsed.data);
  res.status(204).end();
}));

router.delete("/me/wallet/credentials/:credentialId", requireAuth, walletEnabled, walletRoute("caregiver-wallet-credential-delete", async (req, res) => {
  const id = uuidParam.safeParse(req.params.credentialId);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  await deleteWalletCredential(req.auth!.userId, id.data);
  res.status(204).end();
}));

router.post(
  "/me/wallet/credentials/:credentialId/files",
  requireAuth,
  walletEnabled,
  express.raw({ type: [...WALLET_UPLOAD_TYPES], limit: WALLET_MAX_FILE_BYTES }),
  walletRoute("caregiver-wallet-upload", async (req, res) => {
    const id = uuidParam.safeParse(req.params.credentialId);
    const contentType = walletUploadContentType.safeParse(String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase());
    const filename = walletFilenameParam.safeParse(typeof req.query.filename === "string" ? req.query.filename : undefined);
    if (!id.success || !filename.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
    if (!contentType.success || !Buffer.isBuffer(req.body)) return void res.status(415).json({ error: "WALLET_FILE_TYPE_NOT_ALLOWED" });
    res.status(201).json(await uploadWalletFile(req.auth!.userId, id.data, req.body, contentType.data, filename.data));
  }),
);

router.get("/me/wallet/files/:fileId/download-url", requireAuth, walletEnabled, walletRoute("caregiver-wallet-download", async (req, res) => {
  const id = uuidParam.safeParse(req.params.fileId);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  res.status(200).json(await walletDownloadUrl(req.auth!.userId, id.data));
}));

router.delete("/me/wallet/files/:fileId", requireAuth, walletEnabled, walletRoute("caregiver-wallet-file-delete", async (req, res) => {
  const id = uuidParam.safeParse(req.params.fileId);
  if (!id.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  await deleteWalletFile(req.auth!.userId, id.data);
  res.status(204).end();
}));

// Cierre de cuenta. Consultar y cancelar funcionan siempre (quien lo pidió debe poder deshacerlo).
router.get("/me/account-closure", requireAuth, walletRoute("caregiver-closure-get", async (req, res) => {
  res.status(200).json(await getAccountClosure(req.auth!.userId));
}));

router.post("/me/account-closure", requireAuth, walletEnabled, walletRoute("caregiver-closure-request", async (req, res) => {
  const parsed = accountClosureRequestSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: "INVALID_PAYLOAD" });
  const limitKey = `account-closure:${req.auth!.userId}`;
  // Reserved before the password check so concurrent requests cannot all pass (Cloudflare Fase 0 · H20).
  const attempt = beginGenericAttempt(req, res, limitKey);
  if (!attempt) return;
  try {
    res.status(202).json(await requestAccountClosure(req.auth!.userId, parsed.data.password));
    attemptAborted(attempt);
  } catch (err) {
    // A wrong password stays counted; any other outcome does not.
    if (!(err instanceof WalletError && err.code === "INVALID_PASSWORD")) attemptAborted(attempt);
    throw err;
  }
}));

router.delete("/me/account-closure", requireAuth, walletRoute("caregiver-closure-cancel", async (req, res) => {
  await cancelAccountClosure(req.auth!.userId);
  res.status(204).end();
}));

export default router;
