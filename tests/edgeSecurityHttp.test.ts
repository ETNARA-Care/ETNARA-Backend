import { afterEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

/**
 * Cloudflare Fase 0 — the real app (createApp) over HTTP, with the password check mocked.
 * Synthetic accounts only; no database is reached (DATABASE_URL points nowhere).
 * Covers: origin header off/report/enforce, direct access to the Railway domain, secret rotation,
 * header spoofing against the login limit, concurrency, CORS (H14) and /health/db (H17).
 */

const GOOD_PASSWORD = "contraseña-sintética-correcta";
const loginCalls: string[] = [];

vi.mock("../src/modules/auth/auth.service.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/modules/auth/auth.service.js")>();
  return {
    ...original,
    login: vi.fn(async (identifier: string, password: string) => {
      loginCalls.push(identifier);
      await new Promise((r) => setTimeout(r, 30));
      if (password !== GOOD_PASSWORD) throw new original.InvalidCredentialsError();
      return { token: "t".repeat(64), expiresAt: new Date("2030-01-01T00:00:00Z"), keepSignedIn: false };
    }),
  };
});

const SECRET_A = "A".repeat(40);
const SECRET_B = "B".repeat(40);
const HEALTH_TOKEN = "h".repeat(40);
let server: Server | undefined;

async function start(env: Record<string, string | undefined>): Promise<string> {
  vi.resetModules();
  for (const key of ["ORIGIN_VERIFY_MODE", "ORIGIN_VERIFY_SECRETS", "ALLOWED_ORIGIN", "HEALTH_DB_TOKEN"]) delete process.env[key];
  process.env.DATABASE_URL = "postgres://edge:edge@127.0.0.1:1/none";
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  const { createApp } = await import("../src/app.js");
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server!.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  loginCalls.length = 0;
  if (server) await new Promise((r) => server!.close(r));
  server = undefined;
});

const login = (base: string, email: string, password: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/auth/login`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ email, password }) });

describe("cabecera secreta de origen (H18)", () => {
  it("apagada por defecto: el acceso directo funciona igual que hoy", async () => {
    const base = await start({});
    expect((await login(base, "a@example.test", GOOD_PASSWORD)).status).toBe(200);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("enforce: acceso directo al dominio de Railway sin cabecera → 403; por Cloudflare (cabecera) → 200; /health sigue 200", async () => {
    const base = await start({ ORIGIN_VERIFY_MODE: "enforce", ORIGIN_VERIFY_SECRETS: SECRET_A });
    expect((await login(base, "a@example.test", GOOD_PASSWORD)).status).toBe(403);
    expect((await login(base, "a@example.test", GOOD_PASSWORD, { "x-etnara-origin": "x".repeat(40) })).status).toBe(403);
    expect(loginCalls).toHaveLength(0); // refused before any route
    expect((await login(base, "a@example.test", GOOD_PASSWORD, { "x-etnara-origin": SECRET_A })).status).toBe(200);
    expect((await fetch(`${base}/health`)).status).toBe(200);
    const preflight = await fetch(`${base}/auth/login`, { method: "OPTIONS", headers: { origin: "https://app.etnaracare.com" } });
    expect(preflight.status).toBe(403);
  });

  it("rotación: con dos secretos valen los dos; al dejar solo el nuevo, el viejo es 403", async () => {
    let base = await start({ ORIGIN_VERIFY_MODE: "enforce", ORIGIN_VERIFY_SECRETS: `${SECRET_A},${SECRET_B}` });
    expect((await login(base, "a@example.test", GOOD_PASSWORD, { "x-etnara-origin": SECRET_A })).status).toBe(200);
    expect((await login(base, "a@example.test", GOOD_PASSWORD, { "x-etnara-origin": SECRET_B })).status).toBe(200);
    await new Promise((r) => server!.close(r));
    base = await start({ ORIGIN_VERIFY_MODE: "enforce", ORIGIN_VERIFY_SECRETS: SECRET_B });
    expect((await login(base, "a@example.test", GOOD_PASSWORD, { "x-etnara-origin": SECRET_A })).status).toBe(403);
    expect((await login(base, "a@example.test", GOOD_PASSWORD, { "x-etnara-origin": SECRET_B })).status).toBe(200);
  });

  it("report: no bloquea a nadie", async () => {
    const base = await start({ ORIGIN_VERIFY_MODE: "report", ORIGIN_VERIFY_SECRETS: SECRET_A });
    expect((await login(base, "a@example.test", GOOD_PASSWORD)).status).toBe(200);
  });

  it("configuración inválida no arranca (enforce sin secretos, secreto corto)", async () => {
    await expect(start({ ORIGIN_VERIFY_MODE: "enforce" })).rejects.toThrow(/Environment validation failed/);
    await expect(start({ ORIGIN_VERIFY_MODE: "enforce", ORIGIN_VERIFY_SECRETS: "corto" })).rejects.toThrow(/Environment validation failed/);
  });
});

describe("límite de login por HTTP (H13 / H19 / H20)", () => {
  it("acceso directo a Railway: inventar X-Real-IP, CF-Connecting-IP o una cabecera secreta falsa no da intentos extra", async () => {
    // Railway's edge replaces X-Forwarded-For with the address it saw (simulated here as 203.0.113.50).
    const base = await start({});
    for (let i = 0; i < 5; i++) {
      const r = await login(base, "b@example.test", "mal", {
        "x-forwarded-for": "203.0.113.50", "x-real-ip": `8.8.8.${i}`, "cf-connecting-ip": `7.7.7.${i}`, "x-etnara-origin": `${"f".repeat(39)}${i}`,
      });
      expect(r.status).toBe(401);
    }
    const sixth = await login(base, "b@example.test", GOOD_PASSWORD, { "x-forwarded-for": "203.0.113.50", "cf-connecting-ip": "5.5.5.5" });
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toEqual({ error: "TOO_MANY_ATTEMPTS" });
  });

  it("defensa en profundidad: aunque un proxy dejara pasar un X-Forwarded-For inventado, el tope por cuenta (10) para la fuerza bruta", async () => {
    const base = await start({});
    for (let i = 0; i < 10; i++) expect((await login(base, "e@example.test", "mal", { "x-forwarded-for": `9.9.9.${i}` })).status).toBe(401);
    expect((await login(base, "e@example.test", "mal", { "x-forwarded-for": "9.9.9.99" })).status).toBe(429);
    expect(loginCalls).toHaveLength(10);
  });

  it("concurrencia: 20 intentos simultáneos con contraseña mala → solo 5 llegan a comprobar la contraseña", async () => {
    const base = await start({});
    const results = await Promise.all(Array.from({ length: 20 }, () => login(base, "c@example.test", "mal")));
    expect(results.filter((r) => r.status === 401)).toHaveLength(5);
    expect(results.filter((r) => r.status === 429)).toHaveLength(15);
    expect(loginCalls).toHaveLength(5);
  });

  it("detrás de Cloudflare (con secreto) cuenta por la IP real del usuario, no por la de Cloudflare", async () => {
    const base = await start({ ORIGIN_VERIFY_MODE: "enforce", ORIGIN_VERIFY_SECRETS: SECRET_A });
    const via = (ip: string) => ({ "x-etnara-origin": SECRET_A, "cf-connecting-ip": ip });
    for (let i = 0; i < 5; i++) expect((await login(base, "d@example.test", "mal", via("198.51.100.1"))).status).toBe(401);
    expect((await login(base, "d@example.test", GOOD_PASSWORD, via("198.51.100.1"))).status).toBe(429);
    expect((await login(base, "d@example.test", GOOD_PASSWORD, via("198.51.100.2"))).status).toBe(200);
  });
});

describe("CORS (H14)", () => {
  const preflight = (base: string, origin: string) =>
    fetch(`${base}/auth/login`, { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } });

  it("el portal oficial recibe 204 con Access-Control-Allow-Origin; GitHub Pages y orígenes ajenos no", async () => {
    const base = await start({ NODE_ENV: "production" });
    const ok = await preflight(base, "https://app.etnaracare.com");
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://app.etnaracare.com");
    expect(ok.headers.get("vary")).toContain("Origin");
    for (const origin of ["https://etnara-care.github.io", "https://rafaelvegafigueroa-eng.github.io", "https://evil.example", "null"]) {
      const r = await preflight(base, origin);
      expect(r.headers.get("access-control-allow-origin"), origin).toBeNull();
    }
  });

  it("ALLOWED_ORIGIN solo añade orígenes exactos https; patrones, rutas y http se ignoran", async () => {
    const base = await start({ NODE_ENV: "production", ALLOWED_ORIGIN: "https://extra.example.test, https://*.example.test, https://x.example.test/path, http://plain.example.test, http://localhost:5173" });
    expect((await preflight(base, "https://extra.example.test")).headers.get("access-control-allow-origin")).toBe("https://extra.example.test");
    for (const origin of ["https://a.example.test", "https://x.example.test", "http://plain.example.test", "http://localhost:5173"]) {
      expect((await preflight(base, origin)).headers.get("access-control-allow-origin"), origin).toBeNull();
    }
  });

  it("fuera de producción se admite http://localhost para desarrollo", async () => {
    const base = await start({ NODE_ENV: "development", ALLOWED_ORIGIN: "http://localhost:5173" });
    expect((await preflight(base, "http://localhost:5173")).headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });
});

describe("/health/db (H17)", () => {
  it("sin HEALTH_DB_TOKEN responde como hoy (200/503 sin detalles)", async () => {
    const base = await start({});
    const r = await fetch(`${base}/health/db`);
    expect([200, 503]).toContain(r.status);
    expect(await r.json()).toEqual({ status: "unavailable" });
  });

  it("HEALTH_DB_TOKEN vacío equivale a no definido (no impide arrancar)", async () => {
    const base = await start({ HEALTH_DB_TOKEN: "" });
    expect((await fetch(`${base}/health/db`)).status).toBe(503);
  });

  it("con HEALTH_DB_TOKEN: sin token o con token malo → 404; con el token → 200/503", async () => {
    const base = await start({ HEALTH_DB_TOKEN: HEALTH_TOKEN });
    expect((await fetch(`${base}/health/db`)).status).toBe(404);
    expect((await fetch(`${base}/health/db`, { headers: { authorization: `Bearer ${"x".repeat(40)}` } })).status).toBe(404);
    const ok = await fetch(`${base}/health/db`, { headers: { authorization: `Bearer ${HEALTH_TOKEN}` } });
    expect(ok.status).toBe(503); // no database in this test: the route is reached and answers without details
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("con enforce, /health/db sigue accesible para el monitor directo (con su token)", async () => {
    const base = await start({ ORIGIN_VERIFY_MODE: "enforce", ORIGIN_VERIFY_SECRETS: SECRET_A, HEALTH_DB_TOKEN: HEALTH_TOKEN });
    expect((await fetch(`${base}/health/db`, { headers: { authorization: `Bearer ${HEALTH_TOKEN}` } })).status).toBe(503);
    expect((await fetch(`${base}/health/db`)).status).toBe(404);
  });
});
