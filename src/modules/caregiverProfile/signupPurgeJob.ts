import { sql } from "kysely";
import { db } from "../../config/db.js";
import { env } from "../../config/env.js";

/**
 * 194 · Purga de solicitudes de alta de cuidadores (pendiente de seguridad 1 de la 190). Apagada salvo
 * CAREGIVER_SIGNUP_PURGE_JOB=on. Borra solicitudes vencidas, usadas o sustituidas hace más de 24 h (idempotente en la
 * base; dos instancias no chocan: FOR UPDATE SKIP LOCKED). Los logs solo llevan el conteo, nunca correos.
 */
const errName = (err: unknown) => (err instanceof Error ? err.name : "Error");

export async function runSignupPurge(): Promise<number> {
  const r = await sql<{ n: number }>`SELECT public.app_caregiver_signup_purge() AS n`.execute(db);
  return Number(r.rows[0]?.n ?? 0);
}

export function startSignupPurgeWorker(): () => void {
  if (env.CAREGIVER_SIGNUP_PURGE_JOB !== "on") return () => undefined;
  const tick = async () => {
    try {
      const n = await runSignupPurge();
      if (n > 0) console.log("Caregiver signup purge", { deleted: n });
    } catch (err) { console.error("Caregiver signup purge failed", { name: errName(err) }); }
  };
  void tick();
  const timer = setInterval(() => void tick(), 6 * 60 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
