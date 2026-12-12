import { describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import {
  createOriginVerification, isOriginVerified, matchesAnySecret, OriginSecretConfigError, parseOriginSecrets,
} from "../src/security/originVerification.js";
import { createHash } from "node:crypto";

// Cloudflare Fase 0 · H18: cabecera secreta de origen, apagada por defecto.
const OLD = "a".repeat(32) + "-old-secret";
const NEW = "b".repeat(32) + "-new-secret";
const digest = (s: string) => createHash("sha256").update(s).digest();

function run(mw: ReturnType<typeof createOriginVerification>, headers: Record<string, string>, path = "/auth/login") {
  const req = { headers: { ...headers }, path } as unknown as Request;
  let status = 0; let body: unknown; let passed = false;
  const res = { status(n: number) { status = n; return this; }, json(v: unknown) { body = v; return this; } } as unknown as Response;
  mw(req, res, (() => { passed = true; }) as NextFunction);
  return { req, status, body, passed, verified: isOriginVerified(req) };
}

describe("parseOriginSecrets — configuración", () => {
  it("acepta uno o dos secretos (actual y siguiente) y rechaza secretos débiles", () => {
    expect(parseOriginSecrets(undefined)).toEqual([]);
    expect(parseOriginSecrets(` ${OLD} , ${NEW} `)).toEqual([OLD, NEW]);
    expect(() => parseOriginSecrets("corto")).toThrow(OriginSecretConfigError);
    expect(() => parseOriginSecrets(`${OLD},${NEW},${"c".repeat(40)}`)).toThrow(/at most two/);
    expect(() => parseOriginSecrets(`${OLD},${OLD}`)).toThrow(/differ/);
    expect(() => parseOriginSecrets("x".repeat(20) + " " + "y".repeat(20))).toThrow(/visible ASCII/);
  });
  it("report/enforce sin secretos no arranca (falla cerrada en la configuración)", () => {
    expect(() => createOriginVerification({ mode: "enforce", secrets: [] })).toThrow(OriginSecretConfigError);
    expect(() => createOriginVerification({ mode: "report", secrets: [] })).toThrow(OriginSecretConfigError);
  });
});

describe("matchesAnySecret — comparación", () => {
  it("compara siempre todos los secretos y rechaza valores no texto o enormes", () => {
    const d = [digest(OLD), digest(NEW)];
    expect(matchesAnySecret(OLD, d)).toBe(true);
    expect(matchesAnySecret(NEW, d)).toBe(true);
    expect(matchesAnySecret(OLD + "x", d)).toBe(false);
    expect(matchesAnySecret(OLD.slice(0, -1), d)).toBe(false);
    expect(matchesAnySecret(["a"], d)).toBe(false);
    expect(matchesAnySecret("", d)).toBe(false);
    expect(matchesAnySecret("z".repeat(10_000), d)).toBe(false);
  });
  it("usa timingSafeEqual sobre resúmenes de longitud fija (sin comparación de cadenas)", async () => {
    const source = (await import("node:fs")).readFileSync(new URL("../src/security/originVerification.ts", import.meta.url), "utf8");
    expect(source).toContain("timingSafeEqual(d, s)");
    expect(source).not.toMatch(/presented\s*===/);
  });
});

describe("createOriginVerification — modos", () => {
  it("off (por defecto): no rechaza nada, pero marca como verificada la petición con secreto válido", () => {
    const mw = createOriginVerification({ mode: "off", secrets: [OLD] });
    expect(run(mw, {}).passed).toBe(true);
    const ok = run(mw, { "x-etnara-origin": OLD });
    expect(ok.passed && ok.verified).toBe(true);
    expect(run(createOriginVerification({ mode: "off", secrets: [] }), { "x-etnara-origin": OLD }).verified).toBe(false);
  });

  it("enforce: sin cabecera, con cabecera falsa o duplicada → 403 antes de cualquier ruta", () => {
    const mw = createOriginVerification({ mode: "enforce", secrets: [OLD] });
    for (const headers of [{}, { "x-etnara-origin": "falso".repeat(10) }, { "x-etnara-origin": `${OLD}, ${OLD}` }] as Record<string, string>[]) {
      const r = run(mw, headers);
      expect(r.passed).toBe(false);
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ error: "FORBIDDEN" });
    }
    expect(run(mw, { "x-etnara-origin": OLD }).passed).toBe(true);
  });

  it("enforce: los healthchecks de Railway (/health y /health/db exactos) siguen respondiendo", () => {
    const mw = createOriginVerification({ mode: "enforce", secrets: [OLD] });
    expect(run(mw, {}, "/health").passed).toBe(true);
    expect(run(mw, {}, "/health/db").passed).toBe(true);
    expect(run(mw, {}, "/health/x").status).toBe(403);
    expect(run(mw, {}, "/auth/health").status).toBe(403);
  });

  it("rotación: con los dos secretos ambos valen; al quitar el viejo deja de valer", () => {
    const during = createOriginVerification({ mode: "enforce", secrets: [OLD, NEW] });
    expect(run(during, { "x-etnara-origin": OLD }).passed).toBe(true);
    expect(run(during, { "x-etnara-origin": NEW }).passed).toBe(true);
    const after = createOriginVerification({ mode: "enforce", secrets: [NEW] });
    expect(run(after, { "x-etnara-origin": OLD }).status).toBe(403);
    expect(run(after, { "x-etnara-origin": NEW }).passed).toBe(true);
  });

  it("el secreto nunca llega a las rutas ni a los registros: la cabecera se borra siempre", () => {
    for (const mode of ["off", "report", "enforce"] as const) {
      const mw = createOriginVerification({ mode, secrets: [OLD] });
      expect(run(mw, { "x-etnara-origin": OLD }).req.headers["x-etnara-origin"]).toBeUndefined();
      expect(run(mw, { "x-etnara-origin": "otro".repeat(10) }).req.headers["x-etnara-origin"]).toBeUndefined();
    }
  });

  it("report: deja pasar y cuenta (cada minuto, sin ruta, IP ni valor) las peticiones sin cabecera válida", () => {
    vi.useFakeTimers();
    const reported: number[] = [];
    const mw = createOriginVerification({ mode: "report", secrets: [OLD], report: (n) => reported.push(n) });
    expect(run(mw, {}).passed).toBe(true);
    expect(run(mw, { "x-etnara-origin": "mal".repeat(12) }).passed).toBe(true);
    expect(run(mw, { "x-etnara-origin": OLD }).passed).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(reported).toEqual([2]);
    vi.advanceTimersByTime(60_000);
    expect(reported).toEqual([2]);
    vi.useRealTimers();
  });
});
