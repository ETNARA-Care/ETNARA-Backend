import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import {
  attemptAborted, beginGenericAttempt, beginLogin, beginPasswordResetConfirm, beginPasswordResetRequest, checkLimit, cleanupExpired,
  loginSucceeded, passwordResetConfirmSucceeded, rateLimitKeyCountForTests, recordAttempt, resetLimitsForTests,
  LOGIN_LIMITS, RESET_CONFIRM_LIMITS, RESET_REQUEST_LIMITS,
} from "../src/modules/auth/auth.rateLimit.js";
import { createOriginVerification } from "../src/security/originVerification.js";

// Cloudflare Fase 0 · H13 / H19 / H20. Synthetic addresses and accounts only.
function request(ip: string, headers: Record<string, string> = {}): Request {
  return { headers: { "x-forwarded-for": ip, ...headers }, path: "/auth/login", socket: { remoteAddress: "10.0.0.1" } } as unknown as Request;
}
function response() {
  const headers: Record<string, string> = {};
  let status = 200;
  let body: unknown;
  const res = {
    setHeader(k: string, v: string) { headers[k] = v; return this; },
    status(n: number) { status = n; return this; },
    json(value: unknown) { body = value; return this; },
  } as unknown as Response;
  return { res, headers, get status() { return status; }, get body() { return body; } };
}
const fail = (ip: string, account: string) => { const a = beginLogin(request(ip), response().res, account); expect(a).not.toBeNull(); };
const blocked = (req: Request, account: string) => { const r = response(); const a = beginLogin(req, r.res, account); return a === null ? r : null; };

beforeEach(() => { resetLimitsForTests(); vi.useRealTimers(); });

describe("login — límites por IP y por cuenta", () => {
  it("6.º intento fallido de la misma cuenta desde la misma IP → 429 genérico con Retry-After", () => {
    for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp; i++) fail("203.0.113.1", "a@example.test");
    const r = blocked(request("203.0.113.1"), "a@example.test");
    expect(r?.status).toBe(429);
    expect(r?.body).toEqual({ error: "TOO_MANY_ATTEMPTS" });
    expect(Number(r?.headers["Retry-After"])).toBeGreaterThan(0);
  });

  it("H20: los fallos de un tercero NO bloquean a la dueña desde su propia IP (antes sí, 15 min)", () => {
    for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp; i++) fail("198.51.100.66", "victima@example.test");
    expect(blocked(request("198.51.100.66"), "victima@example.test")).not.toBeNull();
    expect(blocked(request("203.0.113.5"), "victima@example.test")).toBeNull();
  });

  it("tope por cuenta desde muchas IP (10): bloquea IP nuevas, pero no la IP donde la cuenta ya entró", () => {
    const owner = request("203.0.113.9");
    loginSucceeded(beginLogin(owner, response().res, "b@example.test")!); // the owner's usual connection is remembered
    for (let i = 0; i < LOGIN_LIMITS.perAccount; i++) fail(`192.0.2.${i + 1}`, "b@example.test");
    expect(blocked(request("192.0.2.200"), "b@example.test")?.status).toBe(429);
    expect(blocked(owner, "b@example.test")).toBeNull();
  });

  it("un acierto borra los fallos propios de esa IP y no cuenta como fallo", () => {
    for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp - 1; i++) fail("203.0.113.2", "c@example.test");
    loginSucceeded(beginLogin(request("203.0.113.2"), response().res, "c@example.test")!);
    for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp; i++) fail("203.0.113.2", "c@example.test");
    expect(blocked(request("203.0.113.2"), "c@example.test")?.status).toBe(429);
  });

  it("bloquea tras 50 fallos desde la misma IP, aunque sean cuentas distintas", () => {
    for (let i = 0; i < LOGIN_LIMITS.perIp; i++) fail("203.0.113.3", `persona${i}@example.test`);
    expect(blocked(request("203.0.113.3"), "otra@example.test")?.status).toBe(429);
  });

  it("permite 25 inicios de sesión correctos seguidos desde una IP", () => {
    for (let i = 0; i < 25; i++) {
      const a = beginLogin(request("203.0.113.4"), response().res, "d@example.test");
      expect(a).not.toBeNull();
      loginSucceeded(a!);
    }
  });

  it("un error del servidor no cuenta contra la persona", () => {
    for (let i = 0; i < 20; i++) attemptAborted(beginLogin(request("203.0.113.6"), response().res, "e@example.test")!);
    expect(blocked(request("203.0.113.6"), "e@example.test")).toBeNull();
  });

  it("misma respuesta 429 para cuentas existentes y desconocidas", () => {
    const output = (ip: string, account: string) => {
      for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp; i++) fail(ip, account);
      const r = blocked(request(ip), account)!;
      return { status: r.status, body: r.body, retryAfter: r.headers["Retry-After"] };
    };
    expect(output("203.0.113.7", "existe@example.test")).toEqual(output("203.0.113.8", "desconocida@example.test"));
  });

  it("concurrencia: 20 intentos simultáneos antes de que termine ninguno → solo 5 pasan", () => {
    const passed = Array.from({ length: 20 }, () => beginLogin(request("203.0.113.10"), response().res, "f@example.test")).filter(Boolean);
    expect(passed).toHaveLength(LOGIN_LIMITS.perAccountAndIp);
  });

  it("el identificador se normaliza (mayúsculas y espacios no reparten el límite)", () => {
    for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp; i++) fail("203.0.113.11", i % 2 ? "G@Example.test " : "g@example.test");
    expect(blocked(request("203.0.113.11"), "  G@EXAMPLE.TEST")?.status).toBe(429);
  });
});

describe("falsificación de cabeceras y compatibilidad con Cloudflare", () => {
  const SECRET = "k".repeat(48);
  const verify = createOriginVerification({ mode: "off", secrets: [SECRET] });
  const viaCloudflare = (ip: string) => {
    const r = request("172.70.10.10", { "cf-connecting-ip": ip, "x-etnara-origin": SECRET });
    verify(r, {} as Response, (() => undefined) as NextFunction);
    return r;
  };

  it("directo a Railway, inventar X-Forwarded-For / X-Real-IP / CF-Connecting-IP no reparte el límite", () => {
    for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp; i++) {
      const spoofed = request(`9.9.9.${i}, 203.0.113.20`, { "x-real-ip": `8.8.8.${i}`, "cf-connecting-ip": `7.7.7.${i}` });
      expect(beginLogin(spoofed, response().res, "h@example.test")).not.toBeNull();
    }
    expect(blocked(request("4.4.4.4, 203.0.113.20", { "cf-connecting-ip": "5.5.5.5" }), "h@example.test")?.status).toBe(429);
  });

  it("detrás de Cloudflare (misma IP de borde) cada persona tiene su propio contador", () => {
    for (let i = 0; i < LOGIN_LIMITS.perIp; i++) {
      expect(beginLogin(viaCloudflare("198.51.100.1"), response().res, `x${i}@example.test`)).not.toBeNull();
    }
    expect(blocked(viaCloudflare("198.51.100.1"), "y@example.test")?.status).toBe(429);
    // another user behind the same Cloudflare edge address is not affected (H13)
    expect(blocked(viaCloudflare("198.51.100.2"), "y@example.test")).toBeNull();
  });

  it("una cabecera secreta inventada no permite elegir la IP", () => {
    for (let i = 0; i < LOGIN_LIMITS.perAccountAndIp; i++) {
      const r = request("203.0.113.30", { "cf-connecting-ip": `6.6.6.${i}`, "x-etnara-origin": "z".repeat(48) });
      verify(r, {} as Response, (() => undefined) as NextFunction);
      expect(beginLogin(r, response().res, "i@example.test")).not.toBeNull();
    }
    expect(blocked(request("203.0.113.30"), "i@example.test")?.status).toBe(429);
  });
});

describe("restablecer contraseña", () => {
  it("solicitud: 3 por dirección e IP; desde otra IP la persona aún puede pedirla", () => {
    for (let i = 0; i < RESET_REQUEST_LIMITS.perAddressAndIp; i++) {
      expect(beginPasswordResetRequest(request("198.51.100.70"), response().res, "r@example.test")).not.toBeNull();
    }
    expect(beginPasswordResetRequest(request("198.51.100.70"), response().res, "r@example.test")).toBeNull();
    expect(beginPasswordResetRequest(request("203.0.113.40"), response().res, "r@example.test")).not.toBeNull();
  });

  it("solicitud: tope de 10 por dirección entre todas las IP (evita bombardear el buzón)", () => {
    for (let i = 0; i < RESET_REQUEST_LIMITS.perAddress; i++) {
      expect(beginPasswordResetRequest(request(`192.0.2.${i + 1}`), response().res, "s@example.test")).not.toBeNull();
    }
    expect(beginPasswordResetRequest(request("192.0.2.99"), response().res, "s@example.test")).toBeNull();
  });

  it("las solicitudes de restablecimiento nunca bloquean el inicio de sesión", () => {
    for (let i = 0; i < 3; i++) beginPasswordResetRequest(request("203.0.113.41"), response().res, "t@example.test");
    expect(blocked(request("203.0.113.41"), "t@example.test")).toBeNull();
  });

  it("confirmación: 5 intentos por token y 20 fallos por IP; un token válido no gasta el cupo de la IP", () => {
    const token = "a".repeat(64);
    for (let i = 0; i < RESET_CONFIRM_LIMITS.perToken; i++) {
      expect(beginPasswordResetConfirm(request(`192.0.2.${i + 1}`), response().res, token)).not.toBeNull();
    }
    expect(beginPasswordResetConfirm(request("192.0.2.77"), response().res, token)).toBeNull();
    for (let i = 0; i < 30; i++) {
      const a = beginPasswordResetConfirm(request("203.0.113.42"), response().res, `${i}`.padStart(64, "b"));
      expect(a).not.toBeNull();
      passwordResetConfirmSucceeded(a!);
    }
    for (let i = 0; i < RESET_CONFIRM_LIMITS.perIp; i++) beginPasswordResetConfirm(request("203.0.113.43"), response().res, `${i}`.padStart(64, "c"));
    expect(beginPasswordResetConfirm(request("203.0.113.43"), response().res, "d".repeat(64))).toBeNull();
  });
});

describe("limitador genérico (registro de cuidadores y cartera) y memoria", () => {
  it("conserva 50 por IP y 5 por identificador, ahora con la IP explícita", () => {
    const req = request("1.1.1.1, 203.0.113.50");
    for (let i = 0; i < 5; i++) { expect(checkLimit(req, response().res, "signup:x")).toBe(true); recordAttempt(req, "signup:x"); }
    expect(checkLimit(request("2.2.2.2, 203.0.113.50"), response().res, "signup:x")).toBe(false);
  });

  it("limpia las claves vencidas", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    beginLogin(request("203.0.113.60"), response().res, "j@example.test");
    expect(rateLimitKeyCountForTests()).toBe(3);
    vi.advanceTimersByTime(16 * 60 * 1000);
    cleanupExpired();
    expect(rateLimitKeyCountForTests()).toBe(0);
  });

  it("limita el almacén rápidamente ante una ráfaga de cuentas únicas", () => {
    const start = Date.now();
    for (let i = 0; i < 30000; i++) beginLogin(request(`10.1.${i % 250}.${(i >> 8) % 250}`), response().res, `spray${i}@example.test`);
    expect(rateLimitKeyCountForTests()).toBeLessThanOrEqual(50_000);
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it("un ataque que llena el almacén con claves basura no borra el contador de una cuenta bloqueada", () => {
    for (let i = 0; i < 5; i++) fail("203.0.113.70", "objetivo@example.test");
    expect(blocked(request("203.0.113.70"), "objetivo@example.test")).not.toBeNull();
    for (let i = 0; i < 20000; i++) beginLogin(request(`10.2.${i % 250}.${(i >> 8) % 250}`), response().res, `basura${i}@example.test`);
    expect(rateLimitKeyCountForTests()).toBeLessThanOrEqual(50_000);
    expect(blocked(request("203.0.113.70"), "objetivo@example.test")).not.toBeNull();
  });
});

describe("IPv6 — se cuenta por /64", () => {
  it("rotar direcciones dentro del mismo /64 no da intentos extra; otro /64 es otro usuario", () => {
    for (let i = 1; i <= 5; i++) fail(`2001:db8:1:2::${i}`, "v6@example.test");
    expect(blocked(request("2001:db8:1:2:ffff::99"), "v6@example.test")).not.toBeNull();
    expect(blocked(request("2001:db8:1:3::1"), "v6@example.test")).toBeNull();
  });
});

describe("límite genérico con reserva (cierre de cuenta)", () => {
  it("20 peticiones simultáneas: solo 5 pasan a comprobar la contraseña", () => {
    const passed = Array.from({ length: 20 }, () => beginGenericAttempt(request("203.0.113.80"), response().res, "account-closure:u1"));
    expect(passed.filter(Boolean)).toHaveLength(5);
  });

  it("una contraseña correcta o un error del servidor no cuentan", () => {
    for (let i = 0; i < 10; i++) {
      const a = beginGenericAttempt(request("203.0.113.81"), response().res, "account-closure:u2");
      expect(a).not.toBeNull();
      attemptAborted(a!);
    }
  });
});
