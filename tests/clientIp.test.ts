import { describe, expect, it } from "vitest";
import type { NextFunction, Request, Response } from "express";
import { clientIp, isPrivateOrInternal, normalizeIp, rateLimitIpKey, storableClientIp } from "../src/security/clientIp.js";
import { createOriginVerification } from "../src/security/originVerification.js";

// Cloudflare Fase 0 · H13 / H19: explicit client IP, independent of how many proxies Railway adds.
const SECRET = "s".repeat(40);
const verify = createOriginVerification({ mode: "off", secrets: [SECRET] });

function req(headers: Record<string, string | string[]>, remote = "10.250.0.9"): Request {
  return { headers: { ...headers }, path: "/auth/login", socket: { remoteAddress: remote } } as unknown as Request;
}
function verified(headers: Record<string, string>): Request {
  const r = req({ ...headers, "x-etnara-origin": SECRET });
  verify(r, {} as Response, (() => undefined) as NextFunction);
  return r;
}

describe("clientIp — IP del cliente explícita", () => {
  it("toma la IP que vio el borde de Railway (la más a la derecha), no la que escribe el cliente", () => {
    expect(clientIp(req({ "x-forwarded-for": "1.2.3.4, 203.0.113.7" }))).toBe("203.0.113.7");
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("ignora X-Real-IP y CF-Connecting-IP enviados directamente a Railway (falsificación)", () => {
    const spoofed = req({ "x-forwarded-for": "203.0.113.7", "x-real-ip": "9.9.9.9", "cf-connecting-ip": "8.8.8.8" });
    expect(clientIp(spoofed)).toBe("203.0.113.7");
  });

  it("CF-Connecting-IP con una cabecera secreta inventada sigue ignorado", () => {
    const r = req({ "x-forwarded-for": "203.0.113.7", "cf-connecting-ip": "8.8.8.8", "x-etnara-origin": "x".repeat(40) });
    verify(r, {} as Response, (() => undefined) as NextFunction);
    expect(clientIp(r)).toBe("203.0.113.7");
  });

  it("con la cabecera secreta válida (vino por Cloudflare) usa CF-Connecting-IP", () => {
    expect(clientIp(verified({ "x-forwarded-for": "172.70.1.1", "cf-connecting-ip": "198.51.100.23" }))).toBe("198.51.100.23");
    expect(clientIp(verified({ "x-forwarded-for": "172.70.1.1", "cf-connecting-ip": "2001:DB8::5" }))).toBe("2001:db8::5");
  });

  it("con cabecera válida pero CF-Connecting-IP ausente, malformado o con lista vuelve al borde de Railway", () => {
    expect(clientIp(verified({ "x-forwarded-for": "172.70.1.1" }))).toBe("172.70.1.1");
    expect(clientIp(verified({ "x-forwarded-for": "172.70.1.1", "cf-connecting-ip": "no-es-ip" }))).toBe("172.70.1.1");
    expect(clientIp(verified({ "x-forwarded-for": "172.70.1.1", "cf-connecting-ip": "1.1.1.1, 2.2.2.2" }))).toBe("172.70.1.1");
  });

  it("no depende del número de saltos: salta saltos internos añadidos a la derecha", () => {
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 203.0.113.7, 10.0.0.3" }))).toBe("203.0.113.7");
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 203.0.113.7, 100.64.3.2, 127.0.0.1" }))).toBe("203.0.113.7");
  });

  it("entradas basura o vacías no se eligen", () => {
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.7, , no-ip" }))).toBe("203.0.113.7");
  });

  it("sin cabecera usa la dirección del socket; IPv4 en IPv6 se normaliza", () => {
    expect(clientIp(req({}, "::ffff:203.0.113.9"))).toBe("203.0.113.9");
    expect(clientIp(req({}, ""))).toBe("unknown");
  });

  it("si todo es interno (pruebas locales) usa la entrada válida más a la derecha", () => {
    expect(clientIp(req({ "x-forwarded-for": "10.0.0.1, 10.0.0.2" }))).toBe("10.0.0.2");
  });

  it("normaliza y clasifica direcciones", () => {
    expect(normalizeIp("[2001:db8::1]:443")).toBe("2001:db8::1");
    expect(normalizeIp("203.0.113.7:8080")).toBe("203.0.113.7");
    expect(normalizeIp("999.1.1.1")).toBeNull();
    for (const ip of ["10.1.1.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "169.254.1.1", "100.64.0.1", "::1", "fd00::1", "fe80::1"]) {
      expect(isPrivateOrInternal(ip), ip).toBe(true);
    }
    for (const ip of ["172.32.0.1", "8.8.8.8", "100.128.0.1", "2001:db8::1"]) expect(isPrivateOrInternal(ip), ip).toBe(false);
  });

  it("rechaza identificadores de zona IPv6 y devuelve null para guardar cuando no hay IP", () => {
    expect(normalizeIp("fe80::1%eth0")).toBeNull();
    expect(clientIp(req({ "x-forwarded-for": "fe80::1%eth0" }, ""))).toBe("unknown");
    expect(storableClientIp(req({}, ""))).toBeNull();
    expect(storableClientIp(req({ "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("agrupa IPv6 por /64 para los límites; IPv4 no cambia", () => {
    expect(rateLimitIpKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(rateLimitIpKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(rateLimitIpKey("2001:0db8:0001:0002::ffff")).toBe("2001:db8:1:2::/64");
    expect(rateLimitIpKey("::ffff:0:203.0.113.9")).toBe("0:0:0:0::/64");
    expect(rateLimitIpKey("203.0.113.7")).toBe("203.0.113.7");
  });
});
