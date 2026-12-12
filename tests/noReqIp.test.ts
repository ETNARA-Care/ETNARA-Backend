import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Cloudflare Fase 0 · H19: the client IP must come from src/security/clientIp.ts, never from req.ip,
// whose value depends on `trust proxy` and on how many proxies sit in front of the app.
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("no code reads req.ip", () => {
  it("src/ has no req.ip outside comments", () => {
    const offenders = files(join(process.cwd(), "src")).filter((file) => {
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      return /\breq\.ip\b|\brequest\.ip\b|\breq\.ips\b/.test(code);
    });
    expect(offenders).toEqual([]);
  });
});
