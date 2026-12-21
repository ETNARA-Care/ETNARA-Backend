import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

// Ninguna prueba toca una base de datos: la dirección no lleva a ninguna parte (igual que edgeSecurityHttp.test.ts).
vi.hoisted(() => { process.env.DATABASE_URL = "postgres://demo:demo@127.0.0.1:1/none"; });

import { createDemoRequestsRouter, DEMO_REQUESTS_PATH, PUBLIC_SITE_ORIGINS, type DemoRequestsDeps } from "../src/modules/publicDemoRequests/demoRequests.routes.js";
import { demoRequestSchema, ORGANIZATION_TYPES, TEAM_SIZES, type DemoRequestInput } from "../src/modules/publicDemoRequests/demoRequests.schema.js";
import { DEMO_REQUEST_LIMITS, reserveDemoRequest, resetDemoRequestLimits } from "../src/modules/publicDemoRequests/demoRequests.rateLimit.js";
import { DemoRequestsCapReached, notifyDemoRequest, renderDemoRequestNotice } from "../src/modules/publicDemoRequests/demoRequests.service.js";
import type { postResendEmail } from "../src/modules/email/email.service.js";
import { runDemoRequestNotifyRetry, startDemoRequestNotifyWorker } from "../src/modules/publicDemoRequests/demoRequests.worker.js";
import { createCors, parseAllowedOrigins } from "../src/security/cors.js";

// 228 · Formulario público de demostración. Solo datos ficticios.
const SITE = "https://etnaracare.com";
const valid = {
  nombre: "Persona Ficticia", agencia: "Agencia de Prueba", telefono: "787-555-0100", email: "persona@example.test",
  empleados: "1 a 10", tipo: "Agencia de cuido en el hogar", mensaje: "Quiero ver los turnos.", fundadora: true, sitio: "",
};

let server: Server | undefined;
let saved: DemoRequestInput[] = [];
let notified: Array<{ id: string; to: string }> = [];

async function start(overrides: Partial<DemoRequestsDeps> = {}): Promise<string> {
  const app = express();
  app.use(createDemoRequestsRouter({
    enabled: true, notifyTo: "avisos@example.test", ipOf: () => "203.0.113.7",
    save: async (input) => { saved.push(input); return "00000000-0000-4000-8000-000000000001"; },
    notify: async (id, _input, to) => { notified.push({ id, to }); },
    ...overrides,
  }));
  // Igual que src/app.ts: después vienen el lector general y el CORS del portal.
  app.use(express.json());
  app.use(createCors(parseAllowedOrigins("", "production").origins));
  app.get("/otra", (_req, res) => { res.json({ ok: true }); });
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const e = err as { type?: unknown } | null;
    if (e?.type === "entity.parse.failed") { res.status(400).json({ error: "INVALID_JSON" }); return; }
    if (e?.type === "entity.too.large") { res.status(413).json({ error: "PAYLOAD_TOO_LARGE" }); return; }
    res.status(500).json({ error: "INTERNAL_ERROR" });
  });
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}
const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + DEMO_REQUESTS_PATH, { method: "POST", headers: { "Content-Type": "application/json", Origin: SITE, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => { saved = []; notified = []; resetDemoRequestLimits(); });
afterEach(async () => { vi.restoreAllMocks(); await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); }); server = undefined; });

describe("POST /public/demo-requests", () => {
  it("guarda y responde 201 {ok:true}; el aviso sale después, al destinatario configurado", async () => {
    const base = await start();
    const res = await post(base, valid);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ nombre: "Persona Ficticia", empleados: "1 a 10", fundadora: true });
    await settle();
    expect(notified).toEqual([{ id: "00000000-0000-4000-8000-000000000001", to: "avisos@example.test" }]);
  });

  it("apagado (por defecto) responde 404 y no guarda", async () => {
    const base = await start({ enabled: false });
    const res = await post(base, valid);
    expect(res.status).toBe(404);
    expect(saved).toHaveLength(0);
  });

  it("campo trampa lleno: 201 igual que un envío bueno, pero ni guarda ni avisa", async () => {
    const base = await start();
    const res = await post(base, { ...valid, sitio: "https://spam.example.test" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    await settle();
    expect(saved).toHaveLength(0);
    expect(notified).toHaveLength(0);
  });

  it("rechaza con 400 INVALID_INPUT: campos desconocidos, listas cerradas, longitudes, correo y saltos de línea", async () => {
    const base = await start({ reserve: () => true });
    const bad: unknown[] = [
      { ...valid, extra: "x" },
      { ...valid, organization_id: "00000000-0000-4000-8000-000000000009" },
      { ...valid, empleados: "Muchísimos" },
      { ...valid, tipo: "Hospital" },
      { ...valid, nombre: "" },
      { ...valid, nombre: "a".repeat(121) },
      { ...valid, agencia: "a".repeat(161) },
      { ...valid, telefono: "1".repeat(31) },
      { ...valid, email: "no-es-correo" },
      { ...valid, mensaje: "a".repeat(1001) },
      { ...valid, fundadora: "sí" },
      { ...valid, nombre: "Persona\r\nBcc: otra@example.test" },
      { nombre: "Solo nombre" },
      [valid],
    ];
    for (const body of bad) {
      const res = await post(base, body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(await res.json()).toEqual({ error: "INVALID_INPUT" });
    }
    expect(saved).toHaveLength(0);
  });

  it("solo JSON: otro Content-Type → 415; JSON roto → 400; más de 8 KB → 413", async () => {
    const base = await start();
    const form = await fetch(base + DEMO_REQUESTS_PATH, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: SITE }, body: "nombre=x" });
    expect(form.status).toBe(415);
    const text = await fetch(base + DEMO_REQUESTS_PATH, { method: "POST", headers: { "Content-Type": "text/plain", Origin: SITE }, body: JSON.stringify(valid) });
    expect(text.status).toBe(415);
    const broken = await post(base, "{no es json");
    expect(broken.status).toBe(400);
    expect(await broken.json()).toEqual({ error: "INVALID_JSON" });
    const big = await post(base, JSON.stringify({ ...valid, mensaje: "a".repeat(9000) }));
    expect(big.status).toBe(413);
    expect(saved).toHaveLength(0);
  });

  it("CORS propio: solo el sitio público, solo POST, sin credenciales; otro origen → 403 sin cabecera", async () => {
    expect([...PUBLIC_SITE_ORIGINS]).toEqual(["https://etnaracare.com", "https://www.etnaracare.com"]);
    const base = await start();
    const pre = await fetch(base + DEMO_REQUESTS_PATH, { method: "OPTIONS", headers: { Origin: "https://www.etnaracare.com", "Access-Control-Request-Method": "POST" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("https://www.etnaracare.com");
    expect(pre.headers.get("access-control-allow-methods")).toBe("POST");
    expect(pre.headers.get("access-control-allow-headers")).toBe("Content-Type");
    expect(pre.headers.get("access-control-allow-credentials")).toBeNull();
    for (const origin of ["https://evil.example.test", "https://etnaracare.com.evil.example.test", "http://etnaracare.com", "https://app.etnaracare.com", "null"]) {
      const res = await post(base, valid, { Origin: origin });
      expect(res.status, origin).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(saved).toHaveLength(0);
    const get = await fetch(base + DEMO_REQUESTS_PATH, { headers: { Origin: SITE } });
    expect(get.status).toBe(405);
  });

  it("no cambia el CORS del resto de la API: el sitio público no recibe permiso en otras rutas", async () => {
    const base = await start();
    const other = await fetch(base + "/otra", { headers: { Origin: SITE } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    const portal = await fetch(base + "/otra", { headers: { Origin: "https://app.etnaracare.com" } });
    expect(portal.headers.get("access-control-allow-origin")).toBe("https://app.etnaracare.com");
  });

  it("límite por dirección: el 6.º envío en una hora → 429 RATE_LIMITED y no se guarda", async () => {
    const base = await start();
    for (let i = 0; i < DEMO_REQUEST_LIMITS.perIpPerHour; i++) expect((await post(base, valid)).status).toBe(201);
    const res = await post(base, valid);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "RATE_LIMITED" });
    expect(saved).toHaveLength(DEMO_REQUEST_LIMITS.perIpPerHour);
  });

  it("el campo trampa también consume el límite (un robot no tiene vía libre)", async () => {
    const base = await start();
    for (let i = 0; i < DEMO_REQUEST_LIMITS.perIpPerHour; i++) await post(base, { ...valid, sitio: "x" });
    expect((await post(base, valid)).status).toBe(429);
  });

  it("tope de la base de datos → 429; otro fallo al guardar → 500 sin detalle y sin aviso", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let base = await start({ save: async () => { throw new DemoRequestsCapReached(); } });
    expect((await post(base, valid)).status).toBe(429);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    base = await start({ save: async () => { throw Object.assign(new Error("persona@example.test 787-555-0100"), { code: "08006" }); } });
    const res = await post(base, valid);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "INTERNAL_ERROR" });
    await settle();
    expect(notified).toHaveLength(0);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("DEMO_REQUEST_SAVE_FAILED");
    for (const secret of ["persona@example.test", "787-555-0100", "Persona Ficticia", "Agencia de Prueba"]) expect(logged).not.toContain(secret);
  });

  it("si el aviso falla, el visitante ya recibió su 201 y el registro no lleva datos personales", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const base = await start({ notify: async () => { throw new Error("persona@example.test"); } });
    expect((await post(base, valid)).status).toBe(201);
    await settle();
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("DEMO_REQUEST_NOTIFY_FAILED");
    expect(logged).not.toContain("persona@example.test");
  });
});

describe("validación del formulario", () => {
  it("las listas son exactamente las del formulario publicado", () => {
    expect([...TEAM_SIZES]).toEqual(["Solo yo", "1 a 10", "11 a 20", "Más de 20"]);
    expect([...ORGANIZATION_TYPES]).toEqual(["Cuidador independiente", "Agencia de cuido en el hogar", "Hogar o égida de adultos mayores", "Centro de día para adultos", "Ambos"]);
  });
  it("correo, mensaje, plan y fundadora son opcionales; recorta espacios; el mensaje admite saltos de línea", () => {
    const min = demoRequestSchema.parse({ nombre: "  Persona Ficticia ", agencia: "Agencia", telefono: "7875550100", empleados: "Solo yo", tipo: "Ambos" });
    expect(min).toMatchObject({ nombre: "Persona Ficticia", fundadora: false, sitio: "" });
    expect(min.email).toBeUndefined();
    expect(demoRequestSchema.parse({ ...valid, plan: "Agencia", mensaje: "Línea 1\nLínea 2" }).mensaje).toBe("Línea 1\nLínea 2");
  });
});

describe("límites en memoria", () => {
  it("5 por hora y 20 por día por dirección; direcciones distintas no se estorban; IPv6 cuenta por /64", () => {
    const t0 = 1_800_000_000_000;
    for (let i = 0; i < 5; i++) expect(reserveDemoRequest("203.0.113.1", t0 + i)).toBe(true);
    expect(reserveDemoRequest("203.0.113.1", t0 + 10)).toBe(false);
    expect(reserveDemoRequest("203.0.113.2", t0 + 10)).toBe(true);
    expect(reserveDemoRequest("203.0.113.1", t0 + 61 * 60 * 1000)).toBe(true);
    resetDemoRequestLimits();
    let ok = 0;
    for (let h = 0; h < 24; h++) for (let i = 0; i < 5; i++) if (reserveDemoRequest("198.51.100.9", t0 + h * 59 * 60 * 1000 + h * 2 * 60 * 1000 + i)) ok++;
    expect(ok).toBe(DEMO_REQUEST_LIMITS.perIpPerDay);
    resetDemoRequestLimits();
    for (let i = 0; i < 5; i++) expect(reserveDemoRequest(`2001:db8:1:2::${i + 1}`, t0)).toBe(true);
    expect(reserveDemoRequest("2001:db8:1:2::ffff", t0)).toBe(false);
  });
  it("tope global diario", () => {
    const t0 = 1_800_000_000_000;
    for (let i = 0; i < DEMO_REQUEST_LIMITS.globalPerDay; i++) expect(reserveDemoRequest(`198.51.${100 + (i >> 8)}.${i & 255}`, t0)).toBe(true);
    expect(reserveDemoRequest("192.0.2.200", t0)).toBe(false);
    expect(reserveDemoRequest("192.0.2.200", t0 + 24 * 60 * 60 * 1000 + 1)).toBe(true);
  });
});

describe("aviso por correo", () => {
  const input = demoRequestSchema.parse({ ...valid, nombre: "<script>alert(1)</script>", mensaje: "Hola\n<b>negrita</b>" });
  const config = { apiKey: "clave-ficticia", senderEmail: "avisos@example.test", senderName: "ETNARA Care", activationBaseUrl: "https://app.example.test" };

  it("escapa todo lo que escribió el visitante y no pone datos personales en el asunto", () => {
    const mail = renderDemoRequestNotice(input);
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(mail.html).toContain("Hola<br>&lt;b&gt;negrita&lt;/b&gt;");
    expect(mail.subject).toBe("Nueva solicitud de demostración desde etnaracare.com");
  });

  it("enviado → marca la solicitud como avisada, una sola vez", async () => {
    const marked: string[] = [];
    const send = vi.fn<typeof postResendEmail>(async () => ({ status: "sent", messageId: "m1", outcome: "sent" }));
    expect(await notifyDemoRequest("id-1", input, "avisos@example.test", { config, send, markNotified: async (id) => { marked.push(id); }, sleep: async () => undefined })).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ to: "avisos@example.test", from: "ETNARA Care <avisos@example.test>" });
    expect(marked).toEqual(["id-1"]);
  });

  it("fallo dudoso → reintenta con la MISMA clave de idempotencia; si nunca sale, no marca y registra solo el id", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const marked: string[] = [];
    const send = vi.fn<typeof postResendEmail>(async () => ({ status: "failed", error: "HTTP 503", outcome: "ambiguous" }));
    expect(await notifyDemoRequest("id-2", input, "avisos@example.test", { config, send, markNotified: async (id) => { marked.push(id); }, sleep: async () => undefined })).toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
    const keys = new Set(send.mock.calls.map((c) => c[2]?.idempotencyKey));
    expect(keys.size).toBe(1);
    expect(marked).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).toBe(JSON.stringify([["DEMO_REQUEST_NOTIFY_FAILED", { id: "id-2", outcome: "ambiguous" }]]));
  });

  it("rechazo definitivo → no insiste", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const send = vi.fn<typeof postResendEmail>(async () => ({ status: "failed", error: "HTTP 422", outcome: "rejected" }));
    expect(await notifyDemoRequest("id-3", input, "avisos@example.test", { config, send, markNotified: async () => undefined, sleep: async () => undefined })).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("reintento programado del aviso", () => {
  const input = demoRequestSchema.parse(valid);
  it("hace un intento por cada solicitud pendiente y registra solo cantidades", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const calls: string[] = [];
    const out = await runDemoRequestNotifyRetry("avisos@example.test", {
      claim: async () => [{ id: "a", input }, { id: "b", input }, { id: "c", input }],
      notify: async (id) => { calls.push(id); if (id === "c") throw new Error("persona@example.test"); return id === "a"; },
    });
    expect(calls).toEqual(["a", "b", "c"]);
    expect(out).toEqual({ claimed: 3, sent: 1 });
    expect(JSON.stringify(log.mock.calls)).toBe(JSON.stringify([['DEMO_REQUEST_NOTIFY_RETRY {"claimed":3,"sent":1}']]));
  });
  it("sin pendientes no registra nada; apagado no arranca", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await runDemoRequestNotifyRetry("avisos@example.test", { claim: async () => [], notify: async () => true })).toEqual({ claimed: 0, sent: 0 });
    expect(log).not.toHaveBeenCalled();
    const timers = vi.spyOn(globalThis, "setInterval");
    startDemoRequestNotifyWorker({ enabled: false, notifyTo: "avisos@example.test" })();
    expect(timers).not.toHaveBeenCalled();
  });
  it("un solo intento por pasada cuando se pide (delays [0])", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const send = vi.fn<typeof postResendEmail>(async () => ({ status: "failed", error: "HTTP 503", outcome: "ambiguous" }));
    const config = { apiKey: "clave-ficticia", senderEmail: "avisos@example.test", senderName: "ETNARA Care", activationBaseUrl: "https://app.example.test" };
    await notifyDemoRequest("id-9", input, "avisos@example.test", { config, send, markNotified: async () => undefined, sleep: async () => undefined, delays: [0] });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("migración 228 y montaje", () => {
  const migration = readFileSync(join(process.cwd(), "migrations/228_demo_requests.sql"), "utf8");
  const app = readFileSync(join(process.cwd(), "src/app.ts"), "utf8");
  const env = readFileSync(join(process.cwd(), "src/config/env.ts"), "utf8");

  it("la tabla no pertenece a ninguna agencia y la aplicación no recibe privilegios sobre ella", () => {
    expect(migration).not.toMatch(/organization_id\s+uuid/);
    expect(migration).toContain("ALTER TABLE public.demo_requests ENABLE ROW LEVEL SECURITY");
    expect(migration).toContain("REVOKE ALL ON TABLE public.demo_requests FROM app_runtime");
    expect(migration).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)[^;]*demo_requests/i);
    expect(migration).not.toMatch(/CREATE POLICY/i);
    expect(migration).not.toMatch(/\bip\b|user_agent/i);
    expect(migration).toContain("interval '12 months'");
  });

  it("las funciones fijan search_path y solo app_runtime puede ejecutarlas", () => {
    expect(migration.match(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/g)).toHaveLength(3);
    expect(migration.match(/REVOKE ALL ON FUNCTION public\.app_public_demo_request_/g)).toHaveLength(3);
    expect(migration.match(/GRANT EXECUTE ON FUNCTION public\.app_public_demo_request_[a-z_]+\([^)]*\) TO app_runtime/g)).toHaveLength(3);
    // La única lectura: solo solicitudes sin avisar, con límites de cantidad, intentos y días.
    for (const limit of ["q.notified_at IS NULL", "LIMIT 10", "q.notify_attempts < 12", "interval '7 days'", "FOR UPDATE SKIP LOCKED"]) expect(migration).toContain(limit);
  });

  it("se monta antes del lector y del CORS generales, y nace apagado", () => {
    expect(app.indexOf("createDemoRequestsRouter({")).toBeGreaterThan(-1);
    expect(app.indexOf("createDemoRequestsRouter({")).toBeLessThan(app.indexOf("app.use(express.json())"));
    expect(app.indexOf("createOriginVerification({")).toBeLessThan(app.indexOf("createDemoRequestsRouter({"));
    expect(env).toMatch(/PUBLIC_DEMO_REQUESTS: z\s+\.enum\(\["true", "false"\]\)\s+\.default\("false"\)/);
  });
});
