import { pool } from "../../config/db.js";
import { env } from "../../config/env.js";
import { headPrivateObject, listPrivateObjectsAfter } from "../storage/objectStorage.js";
import { boundForJob, deleteAndVerifyProfilePhoto, storageIdentityNow, verifyProfilePhotoStorageIdentity, type IdentityCheck } from "./storageIdentity.js";

/**
 * 229 (PROVISIONAL · PROPUESTA DE LABORATORIO, DUET-FOTO-219 cuarta entrega): limpieza de archivos de fotos de perfil.
 * Apagada por defecto (PROFILE_PHOTO_CLEANUP_JOB=off). En pausa de mantenimiento no toca nada (outcome PAUSED).
 *
 * Corre dentro del backend como app_runtime SIN contexto de petición (las funciones de la 229 lo rechazan). Apagada salvo
 * PROFILE_PHOTO_CLEANUP_JOB=simulate|on. Una pasada a la vez (candado de sesión: se libera si el proceso cae) y cada
 * llamada al almacenamiento con plazo, así que una pasada colgada termina sola.
 *  0. Identidad: bucket accesible, marcador del bucket = el de la base, mismo entorno y misma huella del bucket. Si algo
 *     no cuadra, la pasada se detiene SIN BORRAR NADA y deja alerta. Solo vincula en un despliegue nuevo.
 *  1. Subidas abandonadas: las reservas vencidas se consumen y encolan en la base (con el candado de la clave).
 *  2. Cola: reclama pendientes con plazo (un reclamo vencido se recupera y se cuenta). Antes de CADA DeleteObject vuelve a
 *     comprobar la identidad (si no cuadra no se envía); después VERIFICA (HeadObject 404 + identidad).
 *  2b. Vigilancia de claves retiradas: a los 5 min, 30 min, 2 h y 24 h de cerrar una subida abandonada (o un huérfano)
 *     se mira la clave; si un PUT tardío la hizo reaparecer, la fila se reabre y se vuelve a borrar. Solo el reclamo vigente puede cerrar o reprogramar la fila. 5 fallos seguidos detienen.
 *  3. Barrido (semanal o cuando se pide): paginado por clave y reanudable entre pasadas (cursor en la base); solo
 *     profile-photos/ con el formato de la 219, de fichas de esta base, sin referencia, sin reserva y con más de 1 h. Al
 *     terminar el ciclo, si hay más de max(20, 10 % de las fotos vivas) candidatas, se detiene sin encolar nada.
 *  simulate: cuenta y comprueba la identidad; no borra, no encola, no consume reservas.
 * Cada pasada queda en profile_photo_cleanup_runs (conteos y códigos) y las alertas vigentes se leen de la base.
 */
export type CleanupMode = "simulate" | "on";
export interface CleanupResult {
  mode: CleanupMode; outcome: string; skipped?: "LOCKED"; identity: IdentityCheck | null; rechecked: number; reopened: number;
  intentsExpired: number; claimed: number; reclaimed: number; deletedVerified: number; failed: number; gaveUp: number; staleClaims: number;
  swept: boolean; sweepPages: number; sweepCycleDone: boolean; sweepCandidates: number; sweepEnqueued: number; sweepHalted: string | null;
  pending: number; alerts: string[]; errorCodes: string[];
}
export const SWEEP_LIMITS = { min: 20, ratio: 0.10 };
const LOCK_KEY = 219_229;
const SWEEP_EVERY_MS = 7 * 86_400_000;
const ORPHAN_MIN_AGE_MS = 60 * 60_000;
const PREFIX = "profile-photos/";
const KEY_RE = /^profile-photos\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/;
let lastSweepCycleDone = 0;

type Q = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> };
const errName = (err: unknown) => {
  const name = (err as { code?: string })?.code ?? (err as Error)?.name ?? "Error";
  return /^[A-Za-z0-9_]{1,60}$/.test(name) ? name : "Error";
};

/** Solo para el laboratorio y sus pruebas. El worker nunca lo pasa; se rechaza en producción. */
export interface CleanupTestOverrides { orphanMinAgeMs?: number; storageTimeoutMs?: number; leaseSeconds?: number; pageSize?: number; maxPagesPerRun?: number; claimLimit?: number }

export async function runProfilePhotoCleanup(opts: { mode: CleanupMode; sweep?: boolean | "auto"; testOverrides?: CleanupTestOverrides }): Promise<CleanupResult> {
  if (opts.testOverrides && env.NODE_ENV === "production") throw new Error("CLEANUP_TEST_OVERRIDES_REFUSED");
  const t = opts.testOverrides ?? {};
  const timeoutMs = t.storageTimeoutMs ?? 30_000;
  const started = new Date();
  const out: CleanupResult = { mode: opts.mode, outcome: "OK", identity: null, rechecked: 0, reopened: 0, intentsExpired: 0, claimed: 0, reclaimed: 0, deletedVerified: 0,
    failed: 0, gaveUp: 0, staleClaims: 0, swept: false, sweepPages: 0, sweepCycleDone: false, sweepCandidates: 0, sweepEnqueued: 0, sweepHalted: null,
    pending: 0, alerts: [], errorCodes: [] };
  const errors = new Set<string>();
  const client = await pool.connect();
  const db = client as unknown as Q;
  try {
    const lock = await db.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_KEY]);
    if (!lock.rows[0]?.ok) { out.skipped = "LOCKED"; out.outcome = "LOCKED"; return out; }
    try {
      // Pausa de mantenimiento (la pone el operador antes de revertir): no se toca la base ni el almacenamiento.
      if ((await db.query<{ p: boolean }>(`SELECT app_profile_photo_cleanup_paused() AS p`)).rows[0].p) {
        out.outcome = "PAUSED";
        await db.query(`SELECT app_profile_photo_cleanup_log_run($1, $2, 'PAUSED', '{}'::jsonb, '{}'::text[])`, [started, opts.mode]);
        out.alerts = (await db.query<{ code: string }>(`SELECT code FROM app_profile_photo_cleanup_alerts()`)).rows.map((r) => r.code);
        return out;
      }
      // 0. Identidad del bucket y del entorno
      out.identity = await verifyProfilePhotoStorageIdentity(db, { allowBind: true, timeoutMs });
      if (out.identity !== "OK") { out.outcome = "HALTED_IDENTITY"; errors.add(out.identity); }
      const bound = boundForJob(db);
      if (out.identity === "OK" && opts.mode === "on") {
        // 1. Subidas abandonadas
        out.intentsExpired = (await db.query<{ n: number }>(`SELECT app_profile_photo_expire_intents(500) AS n`)).rows[0].n;
        // 2. Cola
        const batch = (await db.query<{ id: string; object_key: string; claim_token: string }>(
          `SELECT id, object_key, claim_token FROM app_profile_photo_deletions_claim($1, $2)`, [t.claimLimit ?? 200, t.leaseSeconds ?? 300])).rows;
        out.claimed = batch.length;
        let consecutive = 0;
        for (const item of batch) {
          if (consecutive >= 5) { errors.add("CLEANUP_HALTED"); out.outcome = "HALTED_FAILURES"; break; }
          if (!KEY_RE.test(item.object_key)) continue;
          let verdict: string;
          try { verdict = await deleteAndVerifyProfilePhoto(item.object_key, bound, timeoutMs); } catch (err) { verdict = errName(err); }
          const verified = verdict === "ABSENT";
          if (!verified) errors.add(verdict);
          const r = (await db.query<{ s: string }>(`SELECT app_profile_photo_deletion_result($1::uuid, $2::uuid, $3, $4) AS s`,
            [item.id, item.claim_token, verified, verified ? null : verdict])).rows[0].s;
          if (r === "STALE_CLAIM") { out.staleClaims++; continue; }
          if (verified) { out.deletedVerified++; consecutive = 0; } else { out.failed++; consecutive++; if (r === "GAVE_UP") out.gaveUp++; }
          if (!verified && verdict !== "PRESENT" && verdict !== "STORAGE_UNREACHABLE") { out.outcome = "HALTED_IDENTITY"; break; } // bucket equivocado o sin acceso: parar
        }
        // 2b. Vigilancia de claves retiradas (PUT tardío)
        if (out.outcome === "OK") {
          const due = (await db.query<{ id: string; object_key: string }>(`SELECT id, object_key FROM app_profile_photo_rechecks_due(200)`)).rows;
          for (const item of due) {
            if (!KEY_RE.test(item.object_key)) continue;
            const h = await headPrivateObject(item.object_key, timeoutMs);
            if (h !== "PRESENT" && h !== "ABSENT") { errors.add(h === "ACCESS_DENIED" ? "STORAGE_ACCESS_DENIED" : "STORAGE_UNREACHABLE"); break; }
            if (h === "ABSENT") { const id = await storageIdentityNow(bound, timeoutMs); if (id !== "OK") { errors.add(id); out.outcome = "HALTED_IDENTITY"; break; } }
            const r = (await db.query<{ s: string }>(`SELECT app_profile_photo_recheck_result($1::uuid, $2) AS s`, [item.id, h === "PRESENT"])).rows[0].s;
            out.rechecked++; if (r === "REOPENED") out.reopened++;
          }
          // Lo reaparecido se borra en esta misma pasada (vuelve a pasar por la identidad antes del DeleteObject).
          if (out.reopened > 0) {
            const again = (await db.query<{ id: string; object_key: string; claim_token: string }>(
              `SELECT id, object_key, claim_token FROM app_profile_photo_deletions_claim($1, $2)`, [t.claimLimit ?? 200, t.leaseSeconds ?? 300])).rows;
            for (const item of again) {
              let verdict: string;
              try { verdict = await deleteAndVerifyProfilePhoto(item.object_key, bound, timeoutMs); } catch (err) { verdict = errName(err); }
              const verified = verdict === "ABSENT";
              await db.query(`SELECT app_profile_photo_deletion_result($1::uuid, $2::uuid, $3, $4)`, [item.id, item.claim_token, verified, verified ? null : verdict]);
              if (verified) out.deletedVerified++; else { out.failed++; errors.add(verdict); }
            }
          }
        }
      }
      // 3. Barrido paginado y reanudable
      const inProgress = (await db.query<{ sweep_in_progress: boolean }>(`SELECT sweep_in_progress FROM app_profile_photo_cleanup_counts()`)).rows[0].sweep_in_progress;
      // Un ciclo empezado se continúa en la pasada siguiente (también tras reiniciar el proceso: el cursor está en la base).
      const wantSweep = out.identity === "OK" && (opts.sweep === true || (opts.sweep === "auto" && (inProgress || Date.now() - lastSweepCycleDone >= SWEEP_EVERY_MS)));
      if (wantSweep && out.outcome === "OK") {
        out.swept = true;
        const minAge = t.orphanMinAgeMs ?? ORPHAN_MIN_AGE_MS;
        const pageSize = t.pageSize ?? 1000, maxPages = t.maxPagesPerRun ?? 20;
        const st = (await db.query<{ cycle_id: string; start_after: string | null }>(`SELECT cycle_id, start_after FROM app_profile_photo_sweep_begin()`)).rows[0];
        let cursor = st.start_after; let more = true;
        try {
          while (more && out.sweepPages < maxPages) {
            const page = await listPrivateObjectsAfter(PREFIX, cursor, pageSize, timeoutMs);
            const old = page.items.filter((o) => KEY_RE.test(o.key) && o.lastModified && Date.now() - o.lastModified.getTime() >= minAge).map((o) => o.key);
            out.sweepCandidates = (await db.query<{ n: number }>(`SELECT app_profile_photo_sweep_page($1::uuid, $2::text[], $3) AS n`, [st.cycle_id, old, page.lastKey])).rows[0].n;
            out.sweepPages++; cursor = page.lastKey; more = page.truncated;
          }
          if (!more) {
            const live = (await db.query<{ live_photos: number }>(`SELECT live_photos FROM app_profile_photo_cleanup_counts()`)).rows[0].live_photos;
            const max = Math.max(SWEEP_LIMITS.min, Math.ceil(live * SWEEP_LIMITS.ratio));
            if (opts.mode === "on") {
              const fin = (await db.query<{ outcome: string; candidates: number; enqueued: number; reopened: number }>(`SELECT * FROM app_profile_photo_sweep_finish($1::uuid, $2)`, [st.cycle_id, max])).rows[0];
              out.sweepCandidates = fin.candidates; out.sweepEnqueued = fin.enqueued; out.reopened += fin.reopened;
              if (fin.outcome === "HALTED") { out.sweepHalted = "TOO_MANY_ORPHANS"; out.outcome = "HALTED_SWEEP"; errors.add("SWEEP_HALTED"); }
            } else {
              if (out.sweepCandidates > max) { out.sweepHalted = "TOO_MANY_ORPHANS"; out.outcome = "HALTED_SWEEP"; }
              await db.query(`SELECT app_profile_photo_sweep_abort($1::uuid)`, [st.cycle_id]);
            }
            out.sweepCycleDone = true; lastSweepCycleDone = Date.now();
          }
        } catch (err) {
          errors.add(errName(err)); out.sweepHalted = "STORAGE_ERROR"; out.outcome = "HALTED_SWEEP";
          await db.query(`SELECT app_profile_photo_sweep_abort($1::uuid)`, [st.cycle_id]).catch(() => undefined);
        }
      }
      out.pending = (await db.query<{ pending: number }>(`SELECT pending FROM app_profile_photo_cleanup_counts()`)).rows[0].pending;
      out.errorCodes = [...errors];
      await db.query(`SELECT app_profile_photo_cleanup_log_run($1, $2, $3, $4::jsonb, $5::text[])`, [started, opts.mode, out.outcome,
        JSON.stringify({ identity: out.identity, rechecked: out.rechecked, reopened: out.reopened, intentsExpired: out.intentsExpired, claimed: out.claimed, deleted: out.deletedVerified, failed: out.failed,
          gaveUp: out.gaveUp, staleClaims: out.staleClaims, sweepPages: out.sweepPages, sweepCandidates: out.sweepCandidates, sweepEnqueued: out.sweepEnqueued, pending: out.pending }),
        out.errorCodes.filter((c) => /^[A-Z_0-9]{1,40}$/.test(c))]);
      out.alerts = (await db.query<{ code: string }>(`SELECT code FROM app_profile_photo_cleanup_alerts()`)).rows.map((r) => r.code);
    } finally {
      await db.query(`SELECT pg_advisory_unlock($1)`, [LOCK_KEY]).catch(() => undefined);
    }
  } finally { client.release(); }
  const alert = out.outcome !== "OK" || out.alerts.length > 0;
  (alert ? console.error : console.info)(alert ? "[profile-photo-cleanup] ALERTA" : "[profile-photo-cleanup]", {
    mode: out.mode, outcome: out.outcome, identity: out.identity, intentsExpired: out.intentsExpired, claimed: out.claimed, deleted: out.deletedVerified,
    failed: out.failed, gaveUp: out.gaveUp, staleClaims: out.staleClaims, swept: out.swept, sweepPages: out.sweepPages, candidates: out.sweepCandidates,
    enqueued: out.sweepEnqueued, halted: out.sweepHalted, pending: out.pending, alerts: out.alerts, errors: out.errorCodes });
  return out;
}

export function startProfilePhotoCleanupWorker(): () => void {
  const mode = env.PROFILE_PHOTO_CLEANUP_JOB;
  if (mode === "off") return () => undefined;
  const tick = async () => {
    try { await runProfilePhotoCleanup({ mode, sweep: "auto" }); }
    catch (err) { console.error("[profile-photo-cleanup] ALERTA: la pasada falló", { name: errName(err) }); }
  };
  void tick();
  const timer = setInterval(() => void tick(), env.PROFILE_PHOTO_CLEANUP_INTERVAL_MINUTES * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
