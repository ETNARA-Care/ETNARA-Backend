import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

// Corrección B-R2 (auditoría B, PR #357): the device token is looked up in PostgreSQL only after the in-memory
// counters, and every lookup counts on the per-IP counter. Synthetic addresses and accounts only; the database
// calls are replaced by counters, so this test measures how many lookups an attacker gets, not their timing.
const calls = vi.hoisted(() => ({ lookups: 0, logins: 0 }));

vi.mock("../src/modules/auth/auth.service.js", () => {
  class InvalidCredentialsError extends Error {}
  class InvalidPasswordResetTokenError extends Error {}
  class LoginDelayError extends Error { retryAfterSeconds = 1; }
  return {
    InvalidCredentialsError, InvalidPasswordResetTokenError, LoginDelayError,
    loginDeviceRecognized: vi.fn(async () => { calls.lookups++; return false; }),
    login: vi.fn(async () => { calls.logins++; throw new InvalidCredentialsError(); }),
    logout: vi.fn(), requestPasswordReset: vi.fn(), confirmPasswordReset: vi.fn(),
  };
});
vi.mock("../src/modules/auth/mfa.service.js", () => ({ MfaNotConfiguredError: class extends Error {}, MfaStateError: class extends Error { code = ""; } }));
vi.mock("../src/middleware/auth.js", () => ({ requireAuth: vi.fn() }));

const { default: router } = await import("../src/modules/auth/auth.routes.js");
const { resetLimitsForTests, LOGIN_LIMITS } = await import("../src/modules/auth/auth.rateLimit.js");
const service = await import("../src/modules/auth/auth.service.js");

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: (req: Request, res: Response) => Promise<void> }[] } };
const handler = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/auth/login" && l.route.methods.post)!.route!.stack[0].handle;

const DEVICE = "A".repeat(43);
async function post(ip: string, email: string, device = true): Promise<number> {
  let status = 200;
  const res = { setHeader() { return this; }, status(n: number) { status = n; return this; }, json() { return this; } } as unknown as Response;
  const req = { body: { email, password: "x-not-a-real-password" }, headers: { "x-forwarded-for": ip, ...(device ? { "x-etnara-device": DEVICE } : {}) }, path: "/auth/login", socket: { remoteAddress: "10.0.0.1" } } as unknown as Request;
  await handler(req, res);
  return status;
}

beforeEach(() => { resetLimitsForTests(); calls.lookups = 0; calls.logins = 0; vi.mocked(service.loginDeviceRecognized).mockClear(); });

describe("B-R2 · consulta del dispositivo después del limitador", () => {
  it("con el cubo por cuenta libre, una cabecera de dispositivo no provoca ninguna consulta", async () => {
    for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp; i++) expect(await post("203.0.113.10", "a@example.test")).toBe(401);
    expect(calls.lookups).toBe(0);
  });

  it("con el cubo por IP lleno, 200 peticiones más con cabecera no hacen ninguna consulta (antes: 200)", async () => {
    for (let i = 0; i < LOGIN_LIMITS.perIp; i++) await post("203.0.113.20", `u${i}@example.test`, false);
    const before = calls.lookups;
    let blocked = 0;
    for (let i = 0; i < 200; i++) if ((await post("203.0.113.20", `enum${i % 7}@example.test`)) === 429) blocked++;
    expect(blocked).toBe(200);
    expect(calls.lookups - before).toBe(0);
  });

  it("con el cubo por cuenta lleno, una IP obtiene a lo sumo 50 consultas por ventana, no ilimitadas", async () => {
    // Someone fills the per-account counter of the target from ten addresses.
    for (let i = 0; i < LOGIN_LIMITS.perAccount; i++) expect(await post(`192.0.2.${i + 1}`, "objetivo@example.test", false)).toBe(401);
    let lookups429 = 0;
    for (let i = 0; i < 500; i++) if ((await post("198.51.100.7", "objetivo@example.test")) === 429) lookups429++;
    expect(lookups429).toBe(500);
    expect(calls.lookups).toBeLessThanOrEqual(LOGIN_LIMITS.perIp);
    expect(calls.lookups).toBeGreaterThan(0);
    console.info(`B-R2: 500 peticiones con cabecera contra una cuenta con el cubo lleno → ${calls.lookups} consultas`);
  });

  it("un dispositivo reconocido sigue entrando aunque el cubo por cuenta esté lleno (A2 intacto)", async () => {
    for (let i = 0; i < LOGIN_LIMITS.perAccount; i++) await post(`192.0.2.${i + 1}`, "duena@example.test", false);
    vi.mocked(service.loginDeviceRecognized).mockImplementationOnce(async () => { calls.lookups++; return true; });
    expect(await post("198.51.100.9", "duena@example.test")).toBe(401); // reaches the password check (mocked wrong)
    expect(calls.logins).toBe(LOGIN_LIMITS.perAccount + 1);
  });
});
