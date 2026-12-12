import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * DUET-A-004 / DUET-B-004: one-time codes from an authenticator app (RFC 6238 TOTP).
 *
 * Standard parameters every authenticator app supports: HMAC-SHA1, 6 digits, 30-second
 * steps. Only node:crypto is used (no new dependency, no external provider).
 */
export const TOTP_DIGITS = 6;
export const TOTP_STEP_SECONDS = 30;
/** One step before and after the current one: tolerates up to ~30 s of clock drift. */
export const TOTP_WINDOW = 1;
const SECRET_BYTES = 20; // 160 bits, the size RFC 4226 recommends for SHA-1

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error("INVALID_BASE32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(SECRET_BYTES));
}

/** HOTP value (RFC 4226) for one counter, zero-padded to TOTP_DIGITS. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin =
    ((mac[offset] & 0x7f) << 24) | ((mac[offset + 1] & 0xff) << 16) | ((mac[offset + 2] & 0xff) << 8) | (mac[offset + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export function currentStep(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

export function totpAt(secretBase32: string, nowMs = Date.now()): string {
  return hotp(base32Decode(secretBase32), currentStep(nowMs));
}

/**
 * Returns the matching time step, or null. A step at or before `notAfterStep`
 * (the last step already accepted for this account) is rejected, so a code can
 * never be used twice, not even inside its own 30 seconds.
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  opts: { nowMs?: number; lastUsedStep?: number | null } = {}
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretBase32);
  const now = currentStep(opts.nowMs ?? Date.now());
  const given = Buffer.from(code);
  let matched: number | null = null;
  // Check every step of the window (no early exit) so timing does not reveal which one matched.
  for (let delta = -TOTP_WINDOW; delta <= TOTP_WINDOW; delta++) {
    const step = now + delta;
    const expected = Buffer.from(hotp(secret, step));
    if (timingSafeEqual(expected, given) && matched === null) matched = step;
  }
  if (matched === null) return null;
  if (opts.lastUsedStep !== null && opts.lastUsedStep !== undefined && matched <= opts.lastUsedStep) return null;
  return matched;
}

/** otpauth:// address that authenticator apps read from a QR code. Contains the secret: never log it. */
export function otpauthUri(secretBase32: string, accountLabel: string, issuer = "ETNARA Care"): string {
  // Spaces as %20 (not "+"), and a literal ":" between issuer and account, as the Key URI
  // format expects; some authenticator apps show "+" literally.
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountLabel)}`;
  const query = [
    `secret=${secretBase32}`,
    `issuer=${encodeURIComponent(issuer)}`,
    "algorithm=SHA1",
    `digits=${TOTP_DIGITS}`,
    `period=${TOTP_STEP_SECONDS}`,
  ].join("&");
  return `otpauth://totp/${label}?${query}`;
}
