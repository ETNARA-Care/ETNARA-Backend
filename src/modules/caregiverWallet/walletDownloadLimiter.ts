/**
 * 192 · Límite de descargas simultáneas a través del backend (por proceso). Acota memoria, conexiones a S3 y
 * conexiones a la base: cada transmisión usa un búfer de ~64 KiB y repite comprobaciones cortas en la base.
 * Sin dependencias ni servicios nuevos. Si se supera, la API responde 429 y el cliente reintenta.
 */
export const WALLET_STREAM_MAX_GLOBAL = 8;
export const WALLET_STREAM_MAX_PER_USER = 2;

export class DownloadLimiter {
  private active = 0;
  private readonly perUser = new Map<string, number>();
  constructor(private readonly maxGlobal = WALLET_STREAM_MAX_GLOBAL, private readonly maxPerUser = WALLET_STREAM_MAX_PER_USER) {}

  /** Devuelve una función para liberar el cupo (idempotente) o null si no hay cupo. */
  tryAcquire(userId: string): (() => void) | null {
    const mine = this.perUser.get(userId) ?? 0;
    if (this.active >= this.maxGlobal || mine >= this.maxPerUser) return null;
    this.active += 1;
    this.perUser.set(userId, mine + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      const left = (this.perUser.get(userId) ?? 1) - 1;
      if (left <= 0) this.perUser.delete(userId); else this.perUser.set(userId, left);
    };
  }

  stats() { return { active: this.active, users: this.perUser.size }; }
}

export const walletDownloadLimiter = new DownloadLimiter();
