import { env } from "../../config/env.js";
import { isNetworkEnabled, runNetworkTick } from "./network.service.js";

/**
 * 198 · ETNARA Network: cada 5 minutos vence ofertas y selecciones sin respuesta (libera plazas), pausa ofertas de
 * organizaciones con la identidad vencida y cierra aceptadas sin contratar una semana después del turno.
 * Apagada salvo NETWORK_JOB=on y, además, solo con SHIFT_BOARD encendido. Idempotente (FOR UPDATE SKIP LOCKED).
 * Los logs solo llevan conteos.
 */
const errName = (err: unknown) => (err instanceof Error ? err.name : "Error");

export async function networkTickOnce(): Promise<Record<string, number> | null> {
  if (!(await isNetworkEnabled())) return null;
  return runNetworkTick();
}

export function startNetworkWorker(): () => void {
  if (env.NETWORK_JOB !== "on") return () => undefined;
  const tick = async () => {
    try {
      const out = await networkTickOnce();
      if (out && Object.values(out).some((n) => Number(n) > 0)) console.log("NETWORK_TICK", out);
    } catch (err) { console.error("Network job failed", { name: errName(err) }); }
  };
  void tick();
  const timer = setInterval(() => void tick(), 5 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
