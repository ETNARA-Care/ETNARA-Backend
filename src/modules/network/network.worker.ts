import { env } from "../../config/env.js";
import { deliverDeferredNotices, isNetworkEnabled, overdueDeferredNotices, runNetworkTick } from "./network.service.js";

/**
 * 198 · ETNARA Network: cada 5 minutos vence ofertas y selecciones sin respuesta (libera plazas), pausa ofertas de
 * organizaciones con la identidad vencida y cierra aceptadas sin contratar una semana después del turno.
 * Apagada salvo NETWORK_JOB=on y, además, solo con SHIFT_BOARD encendido. Idempotente (FOR UPDATE SKIP LOCKED).
 * Los logs solo llevan conteos.
 */
const errName = (err: unknown) => (err instanceof Error ? err.name : "Error");
export const NETWORK_TICK_MINUTES = 5;

/**
 * N5E · indicador interno del funcionamiento EFECTIVO de la tarea (no solo de la variable): cuándo arrancó, cuándo corrió
 * por última vez, si terminó bien y cuántos avisos diferidos entregó. Vive en memoria del proceso (producción tiene una sola
 * réplica, RR4 de N1) y solo lo lee ETNARA Central por GET /platform/network/job-status, con sesión. Sin datos personales.
 */
export interface NetworkJobStatus {
  networkJob: "on" | "off";
  startedAt: string | null;
  lastTickAt: string | null;
  lastTickOk: boolean | null;
  lastTickDeliveredNotices: number | null;
  ticks: number;
  failedTicks: number;
}
let running = false; // N5E: nunca dos ejecuciones a la vez en este proceso (el temporizador no espera a la anterior)
const status: NetworkJobStatus = { networkJob: env.NETWORK_JOB === "on" ? "on" : "off", startedAt: null, lastTickAt: null, lastTickOk: null,
  lastTickDeliveredNotices: null, ticks: 0, failedTicks: 0 };
export const networkJobStatus = (): Readonly<NetworkJobStatus> => ({ ...status });

export async function networkTickOnce(): Promise<Record<string, number> | null> {
  // 216 (N5P): primero, y por separado, los avisos diferidos (aunque Network esté apagado o falle el resto de la tarea).
  let delivered: number | null = null; let deliveryFailed = false;
  try { delivered = await deliverDeferredNotices(); } catch (err) {
    deliveryFailed = true;
    console.error("Network deferred notices failed", { name: errName(err) });
  }
  // N5E: el fallo de la entrega viaja en el resultado (no en una marca compartida) para el indicador de esa ejecución.
  const extra: Record<string, number> = { ...(delivered === null ? {} : { deferredNoticesDelivered: delivered }), ...(deliveryFailed ? { deferredDeliveryFailed: 1 } : {}) };
  if (!(await isNetworkEnabled())) return Object.keys(extra).length ? extra : null;
  return { ...(await runNetworkTick()), ...extra };
}

/** Una ejecución de la tarea que actualiza el indicador interno (la usa el temporizador; los verificadores la llaman directamente). */
export async function networkTrackedTick(): Promise<void> {
    if (running) return; // la anterior sigue en curso: se omite esta y el indicador no se toca
    running = true;
    let ok = true; let delivered: number | null = null;
    try {
      const out = await networkTickOnce();
      if (out?.deferredDeliveryFailed) ok = false;
      delivered = out && typeof out.deferredNoticesDelivered === "number" ? out.deferredNoticesDelivered : null;
      if (out && Object.values(out).some((n) => Number(n) > 0)) console.log("NETWORK_TICK", out);
    } catch (err) { ok = false; console.error("Network job failed", { name: errName(err) }); }
    status.lastTickAt = new Date().toISOString(); status.lastTickOk = ok; status.lastTickDeliveredNotices = delivered;
    status.ticks += 1; if (!ok) status.failedTicks += 1;
    running = false;
}

export function startNetworkWorker(): () => void {
  if (env.NETWORK_JOB !== "on") {
    // 216 (N5P): sin la tarea, los avisos diferidos a las organizaciones no se entregan. Se avisa en el registro (solo el número).
    void overdueDeferredNotices().then((n) => { if (n) console.warn("NETWORK_DEFERRED_NOTICES_OVERDUE", { count: n, networkJob: "off" }); }).catch(() => undefined);
    return () => undefined;
  }
  status.startedAt = new Date().toISOString();
  console.log("NETWORK_JOB_STARTED", { intervalMinutes: NETWORK_TICK_MINUTES });
  const tick = networkTrackedTick;
  void tick();
  const timer = setInterval(() => void tick(), NETWORK_TICK_MINUTES * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
