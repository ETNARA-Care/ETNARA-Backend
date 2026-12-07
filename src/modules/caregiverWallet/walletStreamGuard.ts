import { createHash } from "node:crypto";
import { Transform, type TransformCallback } from "node:stream";

/**
 * 192 · Pieza pura de la descarga a través del backend (sin configuración ni base): el guardián de la transmisión.
 * La autorización, las cabeceras y la orquestación están en walletSharedStream.ts (con contexto de organización).
 */
export const RECHECK_MS = 250;

export class StreamAbort extends Error {
  constructor(readonly reason: "REVOKED" | "INTEGRITY" | "LENGTH" | "TIMEOUT") { super(reason); this.name = "StreamAbort"; }
}

/**
 * Guardián de la transmisión: cuenta bytes, calcula el hash, repite la comprobación de acceso y retiene el último
 * fragmento hasta la verificación final.
 */
export class GuardedStream extends Transform {
  /** Máximo de bytes retenidos dentro del guardián en cualquier transmisión (instrumentación para pruebas). */
  static maxBufferedBytes = 0;
  /** Comprobaciones en la base hechas por todas las transmisiones (instrumentación para medir la carga). */
  static recheckCount = 0;
  private bytes = 0;
  private lastCheck = Date.now();
  private held: Buffer | null = null;
  private readonly hash = createHash("sha256");
  constructor(private readonly opts: { expectedSize: number; expectedSha256: string; stillAllowed: () => Promise<boolean>; recheckMs?: number }) {
    super({ highWaterMark: 64 * 1024 });
  }
  private async gate(force: boolean) {
    if (!force && Date.now() - this.lastCheck < (this.opts.recheckMs ?? RECHECK_MS)) return;
    this.lastCheck = Date.now();
    GuardedStream.recheckCount += 1;
    if (!(await this.opts.stillAllowed())) throw new StreamAbort("REVOKED");
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    void (async () => {
      this.bytes += chunk.length;
      if (this.bytes > this.opts.expectedSize) throw new StreamAbort("LENGTH");
      this.hash.update(chunk);
      await this.gate(false);
      if (this.held) this.push(this.held);
      this.held = chunk;
      GuardedStream.maxBufferedBytes = Math.max(GuardedStream.maxBufferedBytes, this.readableLength + this.writableLength + chunk.length);
    })().then(() => cb(), (e: Error) => cb(e));
  }
  override _flush(cb: TransformCallback) {
    void (async () => {
      if (this.bytes !== this.opts.expectedSize) throw new StreamAbort("LENGTH");
      if (this.hash.digest("hex") !== this.opts.expectedSha256) throw new StreamAbort("INTEGRITY");
      await this.gate(true);
      if (this.held) this.push(this.held);
      this.held = null;
    })().then(() => cb(), (e: Error) => cb(e));
  }
}

