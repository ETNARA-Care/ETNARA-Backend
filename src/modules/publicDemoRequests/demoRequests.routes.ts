import express, { Router, type NextFunction, type Request, type Response } from "express";
import { clientIp } from "../../security/clientIp.js";
import { demoRequestSchema, type DemoRequestInput } from "./demoRequests.schema.js";
import { reserveDemoRequest } from "./demoRequests.rateLimit.js";
import { DemoRequestsCapReached, notifyDemoRequest, saveDemoRequest } from "./demoRequests.service.js";

/**
 * POST /public/demo-requests — formulario de demostración de etnaracare.com. Sin sesión y sin cookies.
 *
 * Se monta ANTES del express.json() y del CORS generales porque necesita reglas propias, más estrictas:
 *   - cuerpo de 8 KB como máximo (el general admite 100 KB);
 *   - CORS solo para el sitio público, solo POST, sin credenciales. El CORS general (solo el portal) no cambia.
 * Apagado por defecto (PUBLIC_DEMO_REQUESTS): fusionar esto no abre nada en producción; apagado responde 404.
 *
 * Respuestas: 201 {ok:true} solo después de guardar · 400 INVALID_INPUT · 413 PAYLOAD_TOO_LARGE ·
 * 415 UNSUPPORTED_MEDIA_TYPE · 429 RATE_LIMITED · 500 INTERNAL_ERROR. Nunca se registran datos del visitante.
 */
export const DEMO_REQUESTS_PATH = "/public/demo-requests";
export const PUBLIC_SITE_ORIGINS: ReadonlySet<string> = new Set(["https://etnaracare.com", "https://www.etnaracare.com"]);

export interface DemoRequestsDeps {
  enabled: boolean;
  notifyTo: string;
  allowedOrigins?: ReadonlySet<string>;
  save?: (input: DemoRequestInput) => Promise<string>;
  notify?: (id: string, input: DemoRequestInput, recipient: string) => Promise<unknown>;
  reserve?: (ip: string) => boolean;
  ipOf?: (req: Request) => string;
}

export function createDemoRequestsRouter(deps: DemoRequestsDeps): Router {
  const router = Router();
  const origins = deps.allowedOrigins ?? PUBLIC_SITE_ORIGINS;
  const save = deps.save ?? saveDemoRequest;
  const notify = deps.notify ?? notifyDemoRequest;
  const reserve = deps.reserve ?? reserveDemoRequest;
  const ipOf = deps.ipOf ?? clientIp;

  router.use(DEMO_REQUESTS_PATH, (req: Request, res: Response, next: NextFunction) => {
    if (!deps.enabled) { res.status(404).json({ error: "NOT_FOUND" }); return; }
    res.setHeader("Vary", "Origin");
    res.setHeader("Cache-Control", "no-store");
    const origin = req.headers.origin;
    const allowed = typeof origin === "string" && origins.has(origin);
    if (allowed) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "POST");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") { res.status(204).end(); return; }
    if (req.method !== "POST") { res.setHeader("Allow", "POST, OPTIONS"); res.status(405).json({ error: "METHOD_NOT_ALLOWED" }); return; }
    // Un navegador siempre envía Origin en un POST entre sitios: si viene y no es el sitio público, se rechaza.
    if (typeof origin === "string" && !allowed) { res.status(403).json({ error: "ORIGIN_NOT_ALLOWED" }); return; }
    if (!req.is("application/json")) { res.status(415).json({ error: "UNSUPPORTED_MEDIA_TYPE" }); return; }
    next();
  });

  router.post(DEMO_REQUESTS_PATH, express.json({ limit: "8kb", strict: true }), async (req: Request, res: Response) => {
    const parsed = demoRequestSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "INVALID_INPUT" }); return; }
    // El límite se cuenta antes del campo trampa: un robot tampoco puede usar esta ruta sin freno.
    if (!reserve(ipOf(req))) { res.status(429).json({ error: "RATE_LIMITED" }); return; }
    // Campo trampa lleno: se responde igual que un envío bueno y no se guarda ni se avisa.
    if (parsed.data.sitio.trim() !== "") { res.status(201).json({ ok: true }); return; }
    let id: string;
    try {
      id = await save(parsed.data);
    } catch (error) {
      if (error instanceof DemoRequestsCapReached) { res.status(429).json({ error: "RATE_LIMITED" }); return; }
      const e = error as { name?: unknown; code?: unknown } | null;
      console.error("DEMO_REQUEST_SAVE_FAILED", { name: e?.name, code: e?.code });
      res.status(500).json({ error: "INTERNAL_ERROR" });
      return;
    }
    res.status(201).json({ ok: true });
    // El aviso sale después de responder: un fallo del correo no cambia lo que ve el visitante ni pierde la solicitud.
    setImmediate(() => {
      void Promise.resolve(notify(id, parsed.data, deps.notifyTo)).catch((error: unknown) => {
        console.error("DEMO_REQUEST_NOTIFY_FAILED", { id, name: (error as { name?: unknown } | null)?.name });
      });
    });
  });

  return router;
}
