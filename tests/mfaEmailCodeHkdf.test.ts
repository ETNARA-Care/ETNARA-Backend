import { createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EMAIL_CODE_HASH_PREFIX, deriveEmailCode, emailCodeIdempotencyKey, hashEmailCode, isCurrentEmailCodeHash, mfaSubkey, sameEmailCodeHash,
} from "../src/security/mfaEmailCode.js";

// 3B1-HKDF (M1): HKDF subkeys and a keyed hash for the second-factor email code. Throwaway keys only.
const key = () => randomBytes(32);
const user = "00000000-0000-4000-8000-000000000001";

describe("3B1-HKDF: subkeys", () => {
  it("are HKDF-SHA256 (RFC 5869) of the master key, one per purpose", () => {
    const k = key();
    const expected = Buffer.from(hkdfSync("sha256", k, Buffer.from("etnara-mfa-hkdf-salt-v1"), "etnara-mfa:email-code-hash:v2", 32));
    expect(mfaSubkey(k, "email-code-hash").equals(expected)).toBe(true);
    const all = (["email-code", "email-code-idempotency", "email-code-hash"] as const).map((p) => mfaSubkey(k, p).toString("hex"));
    expect(new Set(all).size).toBe(3);
    for (const s of all) expect(s).not.toBe(k.toString("hex"));
  });

  it("differ from the previous ad-hoc HMAC derivation and between master keys", () => {
    const k = key();
    const v1 = createHmac("sha256", k).update("etnara-mfa-email-code-v1").digest();
    expect(mfaSubkey(k, "email-code").equals(v1)).toBe(false);
    expect(mfaSubkey(k, "email-code").equals(mfaSubkey(key(), "email-code"))).toBe(false);
  });

  it("refuse unknown purposes and keys that are not 32 bytes", () => {
    expect(() => mfaSubkey(key(), "other" as never)).toThrow();
    expect(() => mfaSubkey(randomBytes(16), "email-code")).toThrow();
  });
});

describe("3B1-HKDF: derived code and idempotency key", () => {
  it("are stable for the same account and nonce, and change with either", () => {
    const k = key();
    const c = deriveEmailCode(k, user, "1797645580000");
    expect(c).toMatch(/^\d{8}$/);
    expect(deriveEmailCode(k, user, "1797645580000")).toBe(c);
    expect(emailCodeIdempotencyKey(k, user, "1797645580000")).toMatch(/^mfa-code\/[0-9a-f]{40}$/);
    const others = [deriveEmailCode(k, user, "1797645580001"), deriveEmailCode(k, "00000000-0000-4000-8000-000000000002", "1797645580000")];
    expect(others.every((o) => o !== c) || others.filter((o) => o === c).length <= 1).toBe(true); // 10^-8 collision allowance
  });

  it("the idempotency key reveals neither the code nor the account", () => {
    const k = key();
    const idem = emailCodeIdempotencyKey(k, user, "1797645580000");
    expect(idem).not.toContain(user);
    expect(idem).not.toContain(deriveEmailCode(k, user, "1797645580000"));
  });
});

describe("3B1-HKDF: stored hash", () => {
  it("is a keyed HMAC with the v2 prefix, not a plain SHA-256", () => {
    const k = key();
    const h = hashEmailCode(k, user, "12345678");
    expect(h.startsWith(EMAIL_CODE_HASH_PREFIX)).toBe(true);
    expect(isCurrentEmailCodeHash(h)).toBe(true);
    const plainV1 = createHash("sha256").update(`etnara-mfa-email:${user}:12345678`).digest("hex");
    expect(h.slice(3)).not.toBe(plainV1);
    // Without the key, the 10^8 code space cannot be searched against a stored value.
    expect(hashEmailCode(key(), user, "12345678")).not.toBe(h);
  });

  it("matches only the same code for the same account, ignoring surrounding spaces", () => {
    const k = key();
    const h = hashEmailCode(k, user, "12345678");
    expect(sameEmailCodeHash(hashEmailCode(k, user, " 12345678 "), h)).toBe(true);
    expect(sameEmailCodeHash(hashEmailCode(k, user, "12345679"), h)).toBe(false);
    expect(sameEmailCodeHash(hashEmailCode(k, "00000000-0000-4000-8000-000000000002", "12345678"), h)).toBe(false);
  });

  it("a value stored by the previous version (no prefix) never matches: the pending code counts as expired", () => {
    const k = key();
    const plainV1 = createHash("sha256").update(`etnara-mfa-email:${user}:12345678`).digest("hex");
    expect(isCurrentEmailCodeHash(plainV1)).toBe(false);
    expect(sameEmailCodeHash(hashEmailCode(k, user, "12345678"), plainV1)).toBe(false);
    expect(sameEmailCodeHash(plainV1, plainV1)).toBe(false);
    for (const bad of [null, undefined, "", "v2:", "v2:zz", `v2:${"a".repeat(63)}`, `V2:${"a".repeat(64)}`]) {
      expect(isCurrentEmailCodeHash(bad)).toBe(false);
      expect(sameEmailCodeHash(bad, bad)).toBe(false);
    }
  });

  it("the MFA service keeps no ad-hoc derivation and treats non-current hashes as expired", () => {
    const svc = readFileSync("src/modules/auth/mfa.service.ts", "utf8");
    expect(svc).not.toMatch(/etnara-mfa-email-code-v1/);
    expect(svc).not.toMatch(/createHash\("sha256"\)\.update\(`etnara-mfa-email:/);
    expect(svc).toMatch(/function emailCodeOpen\(row: MfaRow\): boolean \{\n  return currentFormat\(row\.email_code_hash\)/);
  });
});
