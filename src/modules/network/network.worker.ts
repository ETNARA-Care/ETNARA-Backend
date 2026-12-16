import { env } from "../../config/env.js";
import { deliverDeferredNotices, isNetworkEnabled, overdueDeferredNotices, runNetworkTick } from "./network.service.js";

/**
 * 198 · ETNARA Network: cada 5 minutos vence ofertas y selecciones sin respuesta (libera plazas), pausa ofertas de
 * organizaciones con la identidad vencida y cierra aceptadas sin contratar una semana después del turno.
 * Apagada salvo NETWORK_JOB=on y, además, solo con SHIFT_BOARD encendido. Idempotente (FOR UPDATE SKIP LOCKED).
 * Los logs solo llevan conteos.
 */
const errName = (err: unknown) => (err instanceof Error ? err.name : "Error");

export async function networkTickOnce(): Promise<Record<string, number> | null> {
  // 216 (N5P): primero, y por separado, los avisos diferidos (aunque Network esté apagado o falle el resto de la tarea).
  let delivered: number | null = null;
  try { delivered = await deliverDeferredNotices(); } catch (err) { console.error("Network deferred notices failed", { name: errName(err) }); }
  const extra: Record<string, number> = delivered === null ? {} : { deferredNoticesDelivered: delivered };
  if (!(await isNetworkEnabled())) return delivered === null ? null : extra;
  return { ...(await runNetworkTick()), ...extra };
}

export function startNetworkWorker(): () => void {
  if (env.NETWORK_JOB !== "on") {
    // 216 (N5P): sin la tarea, los avisos diferidos a las organizaciones no se entregan. Se avisa en el registro (solo el número).
    void overdueDeferredNotices().then((n) => { if (n) console.warn("NETWORK_DEFERRED_NOTICES_OVERDUE", { count: n, networkJob: "off" }); }).catch(() => undefined);
    return () => undefined;
  }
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
