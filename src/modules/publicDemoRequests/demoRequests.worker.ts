import { claimUnnotifiedDemoRequests, notifyDemoRequest } from "./demoRequests.service.js";
import type { DemoRequestInput } from "./demoRequests.schema.js";

/**
 * Reintento del aviso por correo de las solicitudes de demostración (228). Cada hora pide a la base las que siguen
 * sin avisar y hace UN intento por cada una. La base pone los límites: 10 por pasada, 12 intentos y 7 días por
 * solicitud. Solo arranca si PUBLIC_DEMO_REQUESTS está encendido. Los registros llevan cantidades, nunca datos.
 */
const CHECK_INTERVAL_MS = 60 * 60_000;

/** 42883: la función aún no existe en esta base (código desplegado antes que su migración). */
const isMissingFunction = (e: unknown) => (e as { code?: string })?.code === "42883";

export async function runDemoRequestNotifyRetry(
  recipient: string,
  deps: {
    claim?: () => Promise<Array<{ id: string; input: DemoRequestInput }>>;
    notify?: (id: string, input: DemoRequestInput, recipient: string) => Promise<boolean>;
  } = {},
): Promise<{ claimed: number; sent: number }> {
  const claim = deps.claim ?? claimUnnotifiedDemoRequests;
  const notify = deps.notify ?? ((id: string, input: DemoRequestInput, to: string) => notifyDemoRequest(id, input, to, { delays: [0] }));
  const pending = await claim();
  let sent = 0;
  for (const item of pending) {
    try { if (await notify(item.id, item.input, recipient)) sent++; }
    catch (error) { console.error("DEMO_REQUEST_NOTIFY_FAILED", { id: item.id, name: (error as { name?: unknown } | null)?.name }); }
  }
  if (pending.length > 0) console.log(`DEMO_REQUEST_NOTIFY_RETRY ${JSON.stringify({ claimed: pending.length, sent })}`);
  return { claimed: pending.length, sent };
}

export function startDemoRequestNotifyWorker(options: { enabled: boolean; notifyTo: string }): () => void {
  if (!options.enabled) return () => undefined;
  let warned = false;
  const tick = async () => {
    try { await runDemoRequestNotifyRetry(options.notifyTo); }
    catch (error) {
      if (isMissingFunction(error)) {
        if (!warned) { warned = true; console.error("DEMO_REQUEST_NOTIFY_RETRY_UNAVAILABLE", { reason: "migration not applied yet" }); }
        return;
      }
      const failure = error as { name?: string; code?: string };
      console.error("DEMO_REQUEST_NOTIFY_RETRY failed", { name: failure.name ?? "Error", code: failure.code ?? "UNKNOWN" });
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), CHECK_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
