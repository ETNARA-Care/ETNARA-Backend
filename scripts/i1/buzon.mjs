// I1 · Buzón de laboratorio. Corre junto al backend de I1 (mismo contenedor) y expone, SOLO por la red privada y con un
// token compartido con la puerta, los correos de MFA que el backend captura en archivo (MFA_EMAIL_TRANSPORT=capture) en
// vez de enviarlos. No registra nada: ni rutas, ni cabeceras, ni el contenido de los correos.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";

const FILE = process.env.MFA_EMAIL_CAPTURE_FILE;
const TOKEN = Buffer.from(process.env.I1_BUZON_TOKEN ?? "");
const PORT = Number(process.env.I1_BUZON_PORT ?? 8790);
const VENTANA_MS = 30 * 60_000;
if (!FILE || TOKEN.length < 32) throw new Error("buzón: faltan MFA_EMAIL_CAPTURE_FILE o I1_BUZON_TOKEN (32+ caracteres)");

const ok = (h) => { const d = Buffer.from(String(h ?? "")); return d.length === TOKEN.length && timingSafeEqual(d, TOKEN); };
const servidor = createServer(async (req, res) => {
  if (req.method !== "GET" || req.url !== "/mensajes" || !ok(req.headers["x-i1-buzon"])) { res.writeHead(404); return res.end(); }
  const lineas = (await readFile(FILE, "utf8").catch(() => "")).split("\n").filter(Boolean);
  const desde = Date.now() - VENTANA_MS;
  const msgs = lineas.map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((m) => m && Date.parse(m.at) >= desde)
    .map((m) => ({ at: m.at, to: m.to, kind: m.kind, subject: m.subject, text: m.text }))
    .reverse().slice(0, 20);
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(msgs));
});
// Red privada de Railway: IPv6 (::); si el sistema no tiene IPv6 (prueba local), IPv4.
servidor.on("error", (e) => { if (e.code === "EAFNOSUPPORT" && !servidor.listening) servidor.listen(PORT, "0.0.0.0"); else throw e; });
servidor.listen(PORT, "::");
