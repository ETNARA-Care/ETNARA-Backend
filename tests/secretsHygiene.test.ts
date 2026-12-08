import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runtimePasswordCheck } from "../scripts/lib/runtimePasswordCheck.js";

/** Auditoría de seguridad 8-dic-2026, puntos 8 y 13: higiene de secretos en el repositorio (público). */

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);

describe("punto 13: ningún archivo de entorno ni clave versionado", () => {
  it("solo .env.example entre los archivos de entorno", () => {
    expect(tracked.filter((f) => /(^|\/)\.env(\.|$)/.test(f))).toEqual([".env.example"]);
  });
  it("ninguna clave privada, certificado ni archivo de credenciales", () => {
    expect(tracked.filter((f) => /\.(pem|key|p12|pfx)$|(^|\/)id_rsa|credentials[^/]*\.json$|service-account[^/]*\.json$/i.test(f))).toEqual([]);
  });
  it(".gitignore excluye .env y variantes y solo permite .env.example", () => {
    const gi = read(".gitignore").split("\n").map((l) => l.trim());
    for (const rule of [".env", ".env.*", "!.env.example", "*.pem", "*.key"]) expect(gi).toContain(rule);
    expect(gi.filter((l) => l.startsWith("!"))).toEqual(["!.env.example"]);
  });
  it(".env.example solo trae marcadores en los valores secretos", () => {
    const lines = read(".env.example").split("\n").map((l) => l.replace(/^#\s*/, "").trim()).filter((l) => /^[A-Z0-9_]+=/.test(l));
    const secretish = lines.filter((l) => /(PASSWORD|SECRET|KEY|TOKEN|DATABASE_URL)/.test(l.split("=")[0]));
    expect(secretish.length).toBeGreaterThan(0);
    for (const l of secretish) expect(l.split("=").slice(1).join("=")).toMatch(/REPLACE_/);
  });
  it("ningún archivo versionado contiene claves con forma real (Stripe, OpenAI, Anthropic, AWS, GitHub, Slack, Google, Resend, claves privadas)", () => {
    const pattern = /(sk_live_[0-9a-zA-Z]{10,}|rk_live_[0-9a-zA-Z]{10,}|sk-proj-[0-9a-zA-Z_-]{20,}|sk-ant-[0-9a-zA-Z_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{30,}|xox[abprs]-[0-9A-Za-z-]{10,}|AIza[0-9A-Za-z_-]{35}|\bre_[0-9A-Za-z]{24,}\b|-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----)/;
    const hits: string[] = [];
    for (const f of tracked) {
      if (/\.(png|jpe?g|webp|pdf|zip|gz|woff2?|ico|docx)$/i.test(f) || f === "package-lock.json") continue;
      let text: string;
      try { text = read(f); } catch { continue; }
      const m = pattern.exec(text);
      if (m) hits.push(`${f}: ${m[0].slice(0, 8)}…`);
    }
    expect(hits).toEqual([]);
  });
});

describe("punto 8: la contraseña de app_runtime nunca queda en el valor de ejemplo", () => {
  it("detecta el valor de la migración 017 y los marcadores, sin devolver el valor", () => {
    for (const v of ["CHANGE_ME_IN_DEPLOYMENT", "change_me", "REPLACE_ME", "", "password", "x-REPLACE_ME-y"]) {
      expect(runtimePasswordCheck(v).placeholder).toBe(true);
    }
    const ok = runtimePasswordCheck("4f9c1d2e8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b");
    expect(ok).toEqual({ placeholder: false, strong: true });
    expect(Object.keys(ok).sort()).toEqual(["placeholder", "strong"]); // solo booleanos
    expect(runtimePasswordCheck("corta-pero-real").strong).toBe(false);
  });
  it("el bootstrap comprueba y registra ANTES de cambiar la contraseña, y nunca imprime el valor", () => {
    const src = read("scripts/bootstrapStaging.ts");
    const check = src.indexOf("runtimePasswordCheck(runtimePassword)");
    const alter = src.indexOf("ALTER ROLE app_runtime PASSWORD");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(alter);
    expect(src).toMatch(/if \(passwordCheck\.placeholder\) throw/);
    expect(src).not.toMatch(/console\.\w+\([^)]*runtimePassword[^C)]/);
  });
  it("la migración 017 sigue creando el rol con el marcador (solo se reemplaza en el despliegue)", () => {
    expect(read("migrations/017_runtime_security.sql")).toContain("PASSWORD 'CHANGE_ME_IN_DEPLOYMENT'");
  });
});
