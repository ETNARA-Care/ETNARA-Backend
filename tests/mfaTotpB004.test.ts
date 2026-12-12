import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, generateTotpSecret, hotp, otpauthUri, totpAt, verifyTotp } from "../src/security/totp.js";
import { openSecret, parseMfaKey, sealSecret } from "../src/security/mfaSecretBox.js";

// DUET-B-004 / DUET-A-004 / DUET-A-001 / DUET-A-005. The HTTP chain runs in scripts/verifyMfaLogin.ts.

const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890", "ascii"));

describe("TOTP (RFC 6238 / RFC 4226)", () => {
  it("matches the RFC 4226 HOTP test values", () => {
    const key = Buffer.from("12345678901234567890", "ascii");
    expect([0, 1, 2, 3, 9].map((c) => hotp(key, c))).toEqual(["755224", "287082", "359152", "969429", "520489"]);
  });

  it("matches the RFC 6238 SHA1 test vectors (last 6 digits)", () => {
    const vectors: Array<[number, string]> = [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"]];
    for (const [t, code] of vectors) expect(totpAt(RFC_SECRET, t * 1000)).toBe(code);
  });

  it("base32 round trips and secrets are 160 bits", () => {
    const raw = randomBytes(20);
    expect(base32Decode(base32Encode(raw)).equals(raw)).toBe(true);
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
  });

  it("accepts one step of clock drift either way, not two, and refuses replay of a used step", () => {
    const now = 1_700_000_000_000;
    const s = generateTotpSecret();
    expect(verifyTotp(s, totpAt(s, now - 30_000), { nowMs: now })).not.toBeNull();
    expect(verifyTotp(s, totpAt(s, now + 30_000), { nowMs: now })).not.toBeNull();
    expect(verifyTotp(s, totpAt(s, now - 90_000), { nowMs: now })).toBeNull();
    const step = verifyTotp(s, totpAt(s, now), { nowMs: now });
    expect(step).not.toBeNull();
    expect(verifyTotp(s, totpAt(s, now), { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(s, "12345", { nowMs: now })).toBeNull();
    expect(verifyTotp(s, "abcdef", { nowMs: now })).toBeNull();
  });

  it("builds an otpauth URI for authenticator apps", () => {
    const uri = otpauthUri("JBSWY3DPEHPK3PXP", "admin@example.invalid");
    expect(uri).toMatch(/^otpauth:\/\/totp\/ETNARA%20Care:admin%40example\.invalid\?/);
    expect(uri).toContain("secret=JBSWY3DPEHPK3PXP");
    expect(uri).toContain("issuer=ETNARA%20Care");
  });
});

describe("secret at rest (AES-256-GCM)", () => {
  const key = parseMfaKey(randomBytes(32).toString("base64"));
  it("round trips, hides the secret and is bound to the account", () => {
    const sealed = sealSecret(key, "user-a", "JBSWY3DPEHPK3PXP");
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(openSecret(key, "user-a", sealed)).toBe("JBSWY3DPEHPK3PXP");
    expect(() => openSecret(key, "user-b", sealed)).toThrow();
    const parts = sealed.split(".");
    parts[3] = Buffer.from("x" + Buffer.from(parts[3], "base64url").toString("latin1"), "latin1").toString("base64url");
    expect(() => openSecret(key, "user-a", parts.join("."))).toThrow();
    expect(() => openSecret(parseMfaKey(randomBytes(32).toString("base64")), "user-a", sealed)).toThrow();
  });
  it("refuses a key that is not 32 bytes and treats an empty one as missing", () => {
    expect(parseMfaKey(undefined)).toBeNull();
    expect(() => parseMfaKey(randomBytes(16).toString("base64"))).toThrow();
  });
});

describe("login and routes (source checks)", () => {
  const service = readFileSync("src/modules/auth/auth.service.ts", "utf8");
  const routes = readFileSync("src/modules/auth/auth.routes.ts", "utf8");
  const mfaRoutes = readFileSync("src/modules/auth/mfa.routes.ts", "utf8");
  const mfa = readFileSync("src/modules/auth/mfa.service.ts", "utf8");
  const migration = readFileSync("migrations/199_mfa_totp_privileged.sql", "utf8");
  const env = readFileSync("src/config/env.ts", "utf8");

  it("DUET-A-001: a missing account verifies against a real scrypt hash, not a malformed constant", () => {
    expect(service).not.toMatch(/DUMMY_HASH\s*=\s*"scrypt\$/);
    expect(service).toMatch(/verifyPassword\(password, await dummyPasswordHash\(\)\)/);
  });

  it("DUET-A-005: needsRehash is called after a correct password", () => {
    expect(service).toMatch(/await rehashIfNeeded\(user\.id, password, user\.password_hash\)/);
  });

  it("DUET-A-004: only createSession inserts sessions, and login asks for the second factor first", () => {
    expect(service).not.toMatch(/INSERT INTO sessions/);
    expect(service.indexOf("secondFactorAfterPassword(user.id)")).toBeLessThan(service.lastIndexOf("createSession(user.id, meta)"));
    expect(routes).toMatch(/result\.kind === "mfa"[\s\S]*mfaRequired: true[\s\S]*return;/);
  });

  it("MFA routes never read req.ip (PR #344) and the lock lives in PostgreSQL", () => {
    expect(mfaRoutes).not.toMatch(/req\.ip\b/);
    expect(mfa).toMatch(/locked_until = now\(\) \+ make_interval/);
    expect(migration).toMatch(/lock_count\s+integer NOT NULL DEFAULT 0/);
    expect(migration).toMatch(/ALTER TABLE public\.user_mfa FORCE ROW LEVEL SECURITY/);
  });

  it("enforcement is off by default and refuses to start without the key when on", () => {
    expect(env).toMatch(/MFA_ENFORCEMENT: z\.enum\(\["off", "on"\]\)\.default\("off"\)/);
    expect(mfa).toMatch(/MFA_ENFORCEMENT === "on" && !mfaKey[\s\S]*throw new Error/);
  });
});
