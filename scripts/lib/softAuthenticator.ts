/**
 * 3B-P · software WebAuthn authenticator for tests only (ES256, attestation "none").
 *
 * Builds the same JSON a browser hands to the server after navigator.credentials.create()/get(), signed with a
 * P-256 key held in memory. Every field the server checks can be bent on purpose (origin, RP ID, UV flag, counter,
 * signature, backup flags) so the negative cases are real WebAuthn messages, not mocks of the library.
 * Never used by the application.
 */
import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";

const b64u = (b: Uint8Array | Buffer) => Buffer.from(b).toString("base64url");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();

export interface Bend {
  origin?: string;
  rpId?: string;
  uv?: boolean;          // user verification flag (default true)
  counter?: number;      // signature counter to report (default: next value)
  badSignature?: boolean;
  type?: string;         // clientData type
}

export class SoftAuthenticator {
  readonly credentialId: Buffer = randomBytes(32);
  private readonly privateKey: KeyObject;
  private readonly x: Buffer;
  private readonly y: Buffer;
  counter = 0;

  constructor(private readonly rpId: string, private readonly origin: string, readonly backupEligible = false, readonly countsUses = true) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = privateKey;
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    this.x = Buffer.from(jwk.x, "base64url");
    this.y = Buffer.from(jwk.y, "base64url");
  }

  get id(): string { return b64u(this.credentialId); }

  private authData(rpId: string, flags: number, counter: number, attested: boolean): Buffer {
    const head = Buffer.alloc(37);
    sha256(rpId).copy(head, 0);
    head[32] = flags;
    head.writeUInt32BE(counter >>> 0, 33);
    if (!attested) return head;
    const cose = new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(this.x)], [-3, new Uint8Array(this.y)]]);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.credentialId.length);
    return Buffer.concat([head, Buffer.alloc(16), len, this.credentialId, Buffer.from(isoCBOR.encode(cose as never))]);
  }

  private flags(bend: Bend, attested: boolean): number {
    let f = 0x01; // UP
    if (bend.uv !== false) f |= 0x04;
    if (this.backupEligible) f |= 0x08 | 0x10; // BE + BS
    if (attested) f |= 0x40;
    return f;
  }

  private clientData(type: string, challenge: string, bend: Bend): Buffer {
    return Buffer.from(JSON.stringify({ type: bend.type ?? type, challenge, origin: bend.origin ?? this.origin, crossOrigin: false }));
  }

  /** Answer to navigator.credentials.create() for the given options. */
  register(options: { challenge: string }, bend: Bend = {}) {
    const clientDataJSON = this.clientData("webauthn.create", options.challenge, bend);
    const authData = this.authData(bend.rpId ?? this.rpId, this.flags(bend, true), 0, true);
    const attestationObject = isoCBOR.encode(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(authData)]]) as never);
    return {
      id: this.id, rawId: this.id, type: "public-key" as const,
      response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ["internal"] },
      clientExtensionResults: {}, authenticatorAttachment: "platform" as const,
    };
  }

  /** Answer to navigator.credentials.get() for the given options. */
  sign(options: { challenge: string }, bend: Bend = {}) {
    let counter: number;
    if (bend.counter !== undefined) counter = bend.counter;
    else if (this.countsUses) counter = ++this.counter;
    else counter = 0;
    const clientDataJSON = this.clientData("webauthn.get", options.challenge, bend);
    const authData = this.authData(bend.rpId ?? this.rpId, this.flags(bend, false), counter, false);
    const signer = createSign("sha256");
    signer.update(Buffer.concat([authData, sha256(clientDataJSON)]));
    let signature = signer.sign(this.privateKey);
    if (bend.badSignature) signature = Buffer.from(signature.map((b, i) => (i === signature.length - 3 ? b ^ 0xff : b)));
    return {
      id: this.id, rawId: this.id, type: "public-key" as const,
      response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature) },
      clientExtensionResults: {}, authenticatorAttachment: "platform" as const,
    };
  }
}
