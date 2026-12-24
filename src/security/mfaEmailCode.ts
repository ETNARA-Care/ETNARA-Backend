import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/**
 * 3B1-HKDF (GPT and DUET, question 4 on PR #350: "HKDF y hash con clave para el código de correo", mandatory before
 * MFA is turned on). Pure functions, no database and no environment: the caller passes MFA_ENCRYPTION_KEY.
 *
 *  - Every subkey comes from the master key through HKDF-SHA256 (RFC 5869), with one `info` per purpose. The code,
 *    its idempotency key and its stored hash therefore never share a key with each other or with the secret box
 *    (which uses the master key directly).
 *  - The stored value is HMAC-SHA256 with its own subkey, not a plain SHA-256. There are only 10^8 possible codes,
 *    so a plain hash of a pending code could be reversed from a copy of the database; without the key it cannot.
 *  - Stored values carry the prefix "v2:". A value in any other form never matches, so a code stored by the
 *    previous version counts as expired and the person asks for a new one (codes live 10 minutes).
 */
export const EMAIL_CODE_HASH_PREFIX = "v2:";
const SALT = Buffer.from("etnara-mfa-hkdf-salt-v1");
export type MfaSubkeyPurpose = "email-code" | "email-code-idempotency" | "email-code-hash";
const PURPOSES: readonly MfaSubkeyPurpose[] = ["email-code", "email-code-idempotency", "email-code-hash"];

export function mfaSubkey(key: Buffer, purpose: MfaSubkeyPurpose): Buffer {
  if (!PURPOSES.includes(purpose)) throw new Error("Unknown MFA subkey purpose");
  if (key.length !== 32) throw new Error("MFA key must be 32 bytes");
  return Buffer.from(hkdfSync("sha256", key, SALT, `etnara-mfa:${purpose}:v2`, 32));
}

/** The 8-digit code for this account and this expiry moment (the nonce). */
export function deriveEmailCode(key: Buffer, userId: string, nonce: string): string {
  const mac = createHmac("sha256", mfaSubkey(key, "email-code")).update(`code:${userId}:${nonce}`).digest();
  return String(mac.readBigUInt64BE(0) % 100_000_000n).padStart(8, "0");
}

/** Idempotency-Key for one email code: opaque, no personal data, not reversible to the code. */
export function emailCodeIdempotencyKey(key: Buffer, userId: string, nonce: string): string {
  return `mfa-code/${createHmac("sha256", mfaSubkey(key, "email-code-idempotency")).update(`idem:${userId}:${nonce}`).digest("hex").slice(0, 40)}`;
}

export function hashEmailCode(key: Buffer, userId: string, code: string): string {
  return EMAIL_CODE_HASH_PREFIX + createHmac("sha256", mfaSubkey(key, "email-code-hash")).update(`${userId}:${code.trim()}`).digest("hex");
}

export function isCurrentEmailCodeHash(stored: string | null | undefined): stored is string {
  return !!stored && stored.startsWith(EMAIL_CODE_HASH_PREFIX) && /^[0-9a-f]{64}$/.test(stored.slice(EMAIL_CODE_HASH_PREFIX.length));
}

/** Constant-time comparison of two stored values. Anything not in the current form never matches. */
export function sameEmailCodeHash(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!isCurrentEmailCodeHash(a) || !isCurrentEmailCodeHash(b)) return false;
  const x = Buffer.from(a.slice(EMAIL_CODE_HASH_PREFIX.length), "hex");
  const y = Buffer.from(b.slice(EMAIL_CODE_HASH_PREFIX.length), "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
