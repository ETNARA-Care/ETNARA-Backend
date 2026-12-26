import { sql } from "kysely";
import { db } from "../../config/db.js";
import { env } from "../../config/env.js";
import { idempotencyKeyFor, loadEmailConfig, sendCaregiverCredentialExpiryEmail, type WalletExpiryThreshold } from "../email/email.service.js";
import { StorageNotConfiguredError, deletePrivateObject } from "../storage/objectStorage.js";

/**
 * Cartera del cuidador (191): tarea periódica. Apagada salvo CAREGIVER_WALLET_JOB=on (encender la cartera exige
 * encender también esta tarea). Todo es idempotente en la base, así que dos instancias no duplican avisos.
 *   1. Vencimientos: marca vencidas y crea avisos (60, 30, 7 días y vencida) con notificación en la app; envía el
 *      correo genérico (sin tipo ni nombre de documento). Hasta 3 intentos por aviso.
 *   2. Subidas que no terminaron (más de 60 min): a la cola de borrado.
 *   3. Cola de borrado: borra los archivos del almacenamiento privado, con reintentos.
 *   4. Cierres de cuenta vencidos (30 días de gracia): borra los datos propios del cuidador y anonimiza el acceso.
 * Los logs solo llevan conteos: nunca correos, claves de almacenamiento, nombres de archivo ni identificadores.
 */

export interface WalletCycleResult {
  alertsEmailed: number; alertsFailed: number; alertsSkipped: number;
  staleUploads: number; filesDeleted: number; deleteFailures: number; closuresCompleted: number;
}

const errName = (err: unknown) => (err instanceof Error ? err.name : "Error");

async function drainDeletionQueue(result: WalletCycleResult): Promise<void> {
  const batch = await sql<{ id: string; storage_key: string }>`SELECT id, storage_key FROM public.app_wallet_job_deletion_batch(100)`.execute(db);
  for (const item of batch.rows) {
    try {
      await deletePrivateObject(item.storage_key);
      await sql`SELECT public.app_wallet_job_deletion_result(${item.id}::bigint, true, NULL)`.execute(db);
      result.filesDeleted++;
    } catch (err) {
      if (err instanceof StorageNotConfiguredError) return; // sin almacenamiento configurado: se reintenta luego
      await sql`SELECT public.app_wallet_job_deletion_result(${item.id}::bigint, false, ${errName(err)})`.execute(db);
      result.deleteFailures++;
    }
  }
}

export async function runWalletCycle(): Promise<WalletCycleResult> {
  const result: WalletCycleResult = { alertsEmailed: 0, alertsFailed: 0, alertsSkipped: 0, staleUploads: 0, filesDeleted: 0, deleteFailures: 0, closuresCompleted: 0 };

  const alerts = await sql<{ credential_id: string; threshold: WalletExpiryThreshold; email: string }>`
    SELECT credential_id, threshold, email FROM public.app_wallet_job_alerts()`.execute(db);
  const emailConfig = loadEmailConfig();
  for (const a of alerts.rows) {
    let status: "sent" | "failed" | "skipped";
    if (!emailConfig.apiKey) status = "skipped";
    else {
      // R07-RESTO: one key per alert (credential, threshold and the alert's creation time, 227). A retry in a later
      // cycle, or a second instance running the job at the same time, reuses it, so the provider never delivers the same
      // alert twice (24 h window); an alert recreated after a date change gets a new key. Each send has a time limit,
      // so a provider that hangs cannot stop the job.
      const created = (await sql<{ at: string | null }>`SELECT public.app_wallet_job_alert_created_at(${a.credential_id}::uuid, ${a.threshold})::text AS at`.execute(db)).rows[0]?.at ?? "";
      const key = idempotencyKeyFor("wallet-expiry", `${a.credential_id}:${a.threshold}:${created}`);
      status = (await sendCaregiverCredentialExpiryEmail(a.email, a.threshold, emailConfig, key)).status === "sent" ? "sent" : "failed";
    }
    await sql`SELECT public.app_wallet_job_alert_email_result(${a.credential_id}::uuid, ${a.threshold}, ${status})`.execute(db);
    if (status === "sent") result.alertsEmailed++; else if (status === "failed") result.alertsFailed++; else result.alertsSkipped++;
  }

  const stale = await sql<{ n: number }>`SELECT public.app_wallet_job_stale_uploads(60) AS n`.execute(db);
  result.staleUploads = Number(stale.rows[0]?.n ?? 0);

  await drainDeletionQueue(result);

  const due = await sql<{ worker_id: string }>`SELECT worker_id FROM public.app_wallet_job_due_closures()`.execute(db);
  for (const c of due.rows) {
    const done = await sql<{ detail: unknown }>`SELECT public.app_wallet_job_complete_closure(${c.worker_id}::uuid) AS detail`.execute(db);
    if (done.rows[0]?.detail) result.closuresCompleted++;
  }
  // Los archivos de los cierres recién completados ya están en la cola: se borran en esta misma pasada.
  if (result.closuresCompleted > 0) await drainDeletionQueue(result);
  return result;
}

export function startCaregiverWalletWorker(): () => void {
  if (env.CAREGIVER_WALLET_JOB !== "on") return () => undefined;
  // R07-RESTO: one cycle at a time in this process (a slow cycle never overlaps the next tick).
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await runWalletCycle();
      if (Object.values(r).some((n) => n > 0)) console.log("Caregiver wallet job", r);
    } catch (err) { console.error("Caregiver wallet job failed", { name: errName(err) }); }
    finally { running = false; }
  };
  void tick();
  const timer = setInterval(() => void tick(), env.CAREGIVER_WALLET_JOB_INTERVAL_MINUTES * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
