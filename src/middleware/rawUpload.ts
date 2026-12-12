import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";

/**
 * Cuerpo binario de una subida, con tope real (auditoría 8-dic-2026, punto 12). Debe ir DESPUÉS de requireAuth para
 * que nadie sin sesión haga al servidor leer y guardar en memoria un archivo. Al pasar el tope, body-parser deja de
 * leer y la ruta responde 413 con su propio código (antes el flujo seguía leyendo todo el cuerpo aunque lo descartara).
 * Si no llega un cuerpo binario (p. ej. JSON ya leído por express.json), req.body queda como un Buffer vacío y la
 * inspección lo rechaza.
 */
export function rawUpload(limitBytes: number, tooLargeCode = "FILE_TOO_LARGE"): RequestHandler {
  const parser = express.raw({ type: () => true, limit: limitBytes });
  return (req: Request, res: Response, next: NextFunction) => {
    parser(req, res, (err?: unknown) => {
      const e = err as { type?: unknown } | undefined;
      if (e && e.type === "entity.too.large") { res.status(413).json({ error: tooLargeCode }); return; }
      if (err) { next(err); return; }
      if (!Buffer.isBuffer(req.body)) req.body = Buffer.alloc(0);
      next();
    });
  };
}
