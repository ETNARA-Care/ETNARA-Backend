import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, generateTotpSecret, hotp, otpauthUri, totpAt, verifyTotp } from "../src/security/totp.js";
import { openSecret, parseMfaKey, sealSecret } from "../src/security/mfaSecretBox.js";
import { renderMfaAccountEmail } from "../src/modules/email/email.service.js";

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
    expect(service.indexOf("secondFactorAfterPassword(user.id)")).toBeLessThan(service.lastIndexOf("createSession(user.id, meta,"));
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

  it("verification A, O-1: adding an app needs the emailed code, checked before the app code, and counted toward the lock", () => {
    expect(mfaRoutes).toMatch(/challengeEnrollSchema = z\.object\(\{ challengeToken, code: totpCode, emailCode \}\)\.strict\(\)/);
    expect(mfaRoutes).toMatch(/selfEnrollSchema = z\.object\(\{ code: totpCode, emailCode \}\)\.strict\(\)/);
    const finish = mfa.slice(mfa.indexOf("async function finishEnrollment"), mfa.indexOf("/** Forced enrollment during login"));
    expect(finish.indexOf("hashEmailCode(userId, emailCode)")).toBeGreaterThan(0);
    expect(finish.indexOf("hashEmailCode(userId, emailCode)")).toBeLessThan(finish.indexOf("verifyTotp(secret, code)"));
    expect(finish).toMatch(/email_code_attempts = email_code_attempts \+ 1[\s\S]*recordFailure\(trx, row\)[\s\S]*MfaEmailCodeInvalidError/);
    expect(migration).toMatch(/email_code_hash\s+text NULL/);
    expect(mfa).toMatch(/MFA_ENFORCEMENT === "on" && !mfaMailerAvailable\(\)[\s\S]*throw new Error/);
    expect(mfa).toMatch(/notifyMfaChange\(challenge\.user_id, "enabled"\)/);
    expect(mfa).toMatch(/notifyMfaChange\(userId, "disabled"\)/);
    const mailer = readFileSync("src/modules/auth/mfaMailer.ts", "utf8");
    expect(mailer).toMatch(/MFA_EMAIL_TRANSPORT === "capture"[\s\S]*NODE_ENV === "production"[\s\S]*throw new Error/);
  });

  it("verification A v2: every session the second factor opens stores the client IP, like /auth/login", () => {
    expect(mfaRoutes).toMatch(/import \{ storableClientIp \} from "\.\.\/\.\.\/security\/clientIp\.js"/);
    for (const fn of ["verifyLoginChallenge", "confirmEnrollmentFromChallenge", "confirmReplacementFromChallenge"]) {
      const call = mfaRoutes.slice(mfaRoutes.indexOf(`await ${fn}(`));
      expect(call.slice(0, call.indexOf(";"))).toMatch(/\{ ipAddress: storableClientIp\(req\) \}\)$/);
    }
    // In the service, every createSession call passes the meta it received.
    const sessions = mfa.match(/createSession\([^)]*\)/g) ?? [];
    expect(sessions.length).toBe(3);
    // 3B-P: the sessions the second factor opens are marked as verified (sessions.mfa_verified_at).
    for (const c of sessions) expect(c).toMatch(/createSession\(challenge\.user_id, meta, \{ mfaVerified: ("totp"|"code" in proof \? "totp" : "recovery_code") \}/);
  });

  it("lost phone: replacing the app needs the login challenge, a recovery code, the emailed code and the new app; other routes refuse it", () => {
    expect(mfaRoutes).toMatch(/replaceStartSchema = z\.object\(\{ challengeToken, recoveryCode \}\)\.strict\(\)/);
    // 3B-1 IC-1: the confirmation also carries the recovery code, spent only there.
    expect(mfaRoutes).toMatch(/replaceConfirmSchema = z\.object\(\{ challengeToken, code: totpCode, emailCode, recoveryCode \}\)\.strict\(\)/);
    expect(mfaRoutes).toMatch(/"\/auth\/mfa\/replace\/confirm"[\s\S]*replaceConfirmSchema/);
    const start = mfa.slice(mfa.indexOf("export async function startReplacementFromChallenge"), mfa.indexOf("export async function confirmReplacementFromChallenge"));
    expect(start).toMatch(/resolveChallenge\(rawToken, "verify"\)/);
    expect(start.indexOf("recoveryCodeUnused(trx, row.user_id, recoveryCode)")).toBeGreaterThan(-1);
    expect(start.indexOf("recoveryCodeUnused(trx, row.user_id, recoveryCode)")).toBeLessThan(start.indexOf("reserveEnrollment(trx, challenge.user_id, { replace: true })"));
    // IC-1: starting never spends the recovery code.
    expect(start).not.toMatch(/checkProof\(|UPDATE mfa_recovery_codes/);
    expect(start).toMatch(/recordFailure\(trx, row\)/);
    const finish = mfa.slice(mfa.indexOf("async function finishEnrollment"), mfa.indexOf("/** Forced enrollment during login"));
    expect(finish).toMatch(/row\.enabled_at && !opts\.replace[\s\S]*MFA_ALREADY_ENABLED/);
    expect(finish).toMatch(/consumeRecoveryCode[\s\S]*used_at IS NULL[\s\S]*throw new MfaCodeInvalidError\(\)[\s\S]*issueRecoveryCodes/);
    expect(mfa).toMatch(/finishEnrollment\(trx, challenge\.user_id, code, emailCode, \{ replace: true, consumeRecoveryCode: recoveryCode \}\)/);
    expect(mfa).toMatch(/notifyMfaChange\(challenge\.user_id, "replaced"\)/);
    // Forced enrollment and own-account enrollment never pass replace.
    expect(mfa.match(/\{ replace: true(, consumeRecoveryCode: recoveryCode)? \}/g)?.length).toBe(2);
  });

  it("verification A v3 (O-16): confirming the new app revokes every earlier session of the account, inside the same transaction, before the new session", () => {
    const confirm = mfa.slice(mfa.indexOf("export async function confirmReplacementFromChallenge"), mfa.indexOf("// ------------------------------------------------------------------------------ own account"));
    const revoke = confirm.indexOf("UPDATE sessions SET revoked_at = now() WHERE user_id = ${challenge.user_id} AND revoked_at IS NULL");
    expect(revoke).toBeGreaterThan(confirm.indexOf("if (result.ok) {"));
    expect(revoke).toBeLessThan(confirm.indexOf("return result;"));
    expect(revoke).toBeLessThan(confirm.indexOf("createSession(challenge.user_id, meta,"));
  });
});

describe("support SQL in the unlock and recovery procedure (verification A v3: O-14, O-15, O-16)", () => {
  const guide = readFileSync(new URL("../docs/security/mfa-b004-second-factor.md", import.meta.url), "utf8");
  const blocks = [...guide.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]);
  const block = (name: string) => blocks.filter((b) => b.startsWith(`-- ${name} `));

  it("each case is its own transaction: SQL 1 (unlock) and SQL 2 (remove the app) never share a block", () => {
    for (const name of ["SQL 0", "SQL 1", "SQL 2", "SQL 3"]) expect(block(name)).toHaveLength(1);
    expect(block("SQL 1")[0]).not.toMatch(/DELETE FROM/);
    expect(block("SQL 2")[0]).not.toMatch(/locked_until = NULL/);
    expect(block("SQL 0")[0]).not.toMatch(/UPDATE|DELETE|BEGIN|COMMIT/);
  });

  it("SQL 1 and SQL 2 set the account for row-level security and abort before COMMIT when they do not touch the expected rows", () => {
    for (const name of ["SQL 1", "SQL 2"]) {
      const b = block(name)[0];
      expect(b.indexOf("BEGIN;")).toBeLessThan(b.indexOf("set_config('app.current_user_id', '<id>', true)"));
      expect(b).toMatch(/GET DIAGNOSTICS n = ROW_COUNT;/);
      expect(b).toMatch(/RAISE EXCEPTION/);
      expect(b.trimEnd().endsWith("COMMIT;")).toBe(true);
    }
    expect(block("SQL 2")[0]).toMatch(/UPDATE sessions SET revoked_at = now\(\)/);
  });

  it("SQL 3 (every account) refuses to run without BYPASSRLS or superuser and checks that nothing is left", () => {
    const b = block("SQL 3")[0];
    expect(b).toMatch(/rolsuper OR rolbypassrls/);
    expect(b).toMatch(/EXISTS \(SELECT 1 FROM user_mfa\)/);
  });
});

describe("second-factor emails", () => {
  it("the code email carries the code and a warning, and the notices carry neither secrets nor codes", () => {
    const code = renderMfaAccountEmail({ kind: "email_code", code: "01234567", minutes: 10 });
    expect(code.text).toContain("01234567");
    expect(code.html).toContain("01234567");
    expect(code.text).toMatch(/Si no fuiste tú, cambia tu contraseña/);
    for (const kind of ["enabled", "replaced", "disabled"] as const) {
      const n = renderMfaAccountEmail({ kind });
      expect(n.text).toMatch(kind === "enabled" ? /se activó/ : kind === "replaced" ? /se cambió la app/ : /se desactivó/);
      expect(n.text).not.toMatch(/\d{6,}/);
    }
  });
});
