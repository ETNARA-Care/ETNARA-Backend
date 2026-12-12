import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * DUET-A-004: authenticator secrets are stored encrypted (AES-256-GCM), bound to the
 * account they belong to (the user id is authenticated data), so a copy of the table,
 * or a row moved to another account, is useless without MFA_ENCRYPTION_KEY.
 *
 * Format: v1.<iv base64url>.<tag base64url>.<ciphertext base64url>
 */
export class MfaKeyMissingError extends Error {
  constructor() {
    super("MFA_NOT_CONFIGURED");
    this.name = "MfaKeyMissingError";
  }
}

export function parseMfaKey(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("MFA_ENCRYPTION_KEY must be 32 bytes in base64");
  return key;
}

export function sealSecret(key: Buffer | null, userId: string, secret: string): string {
  if (!key) throw new MfaKeyMissingError();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`etnara-mfa:${userId}`));
  const ct = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function openSecret(key: Buffer | null, userId: string, sealed: string): string {
  if (!key) throw new MfaKeyMissingError();
  const [version, iv, tag, ct] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !ct) throw new Error("MFA_SECRET_FORMAT");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(`etnara-mfa:${userId}`));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
