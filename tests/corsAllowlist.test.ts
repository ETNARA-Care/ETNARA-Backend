import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OFFICIAL_APP_ORIGIN, parseAllowedOrigins } from "../src/security/cors.js";

// Cloudflare Fase 0 · H14: only the official portal plus exact https origins from ALLOWED_ORIGIN.
describe("production CORS allowlist", () => {
  it("always includes the official portal and no GitHub Pages or wildcard origin", () => {
    expect(OFFICIAL_APP_ORIGIN).toBe("https://app.etnaracare.com");
    expect([...parseAllowedOrigins("", "production").origins]).toEqual(["https://app.etnaracare.com"]);
    const app = readFileSync(join(process.cwd(), "src/app.ts"), "utf8");
    const cors = readFileSync(join(process.cwd(), "src/security/cors.ts"), "utf8");
    expect(app).not.toContain("github.io");
    expect(cors).not.toContain('"https://etnara-care.github.io"');
    for (const source of [app, cors]) {
      expect(source).not.toContain('Access-Control-Allow-Origin", "*"');
    }
  });

  it("ignores entries that are not an exact origin and reports them", () => {
    const parsed = parseAllowedOrigins("https://ok.example.test, https://*.example.test, https://x.example.test/, http://plain.example.test,", "production");
    expect([...parsed.origins]).toEqual(["https://app.etnaracare.com", "https://ok.example.test"]);
    expect(parsed.ignored).toEqual(["https://*.example.test", "https://x.example.test/", "http://plain.example.test"]);
  });
});
