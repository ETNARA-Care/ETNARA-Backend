import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { startupDatabaseCheck } from "./config/dbRuntimeRole.js";
import { photoStorageSelfCheck, photoStorageSelfCheckPassed } from "./modules/activityPhotos/photoStorage.js";
import { startPhotoRetentionWorker } from "./modules/activityPhotos/retentionJob.js";
import { startProfilePhotoCleanupWorker } from "./modules/profilePhoto/storageCleanupJob.js";
import { startSignupPurgeWorker } from "./modules/caregiverProfile/signupPurgeJob.js";
import { startDemoRequestNotifyWorker } from "./modules/publicDemoRequests/demoRequests.worker.js";
import { startCaregiverWalletWorker } from "./modules/caregiverWallet/walletJob.js";
import { startLegalReviewNoticeWorker } from "./modules/activityPhotos/legalReviewNotice.js";
import { photoStorageIdentityCached } from "./modules/activityPhotos/storageIdentity.js";
import { startCoverageEscalationWorker } from "./modules/coverageOffers/coverageEscalation.worker.js";
import { startLateArrivalWorker } from "./modules/verification/verification.arrival.js";
import { startShiftReportWorker } from "./modules/shiftReports/shiftReportsCaregiver.service.js";
import { startPushWorker } from "./modules/push/push.worker.js";
import { startAttendanceWorker } from "./modules/residential/attendance.worker.js";
import { startNetworkWorker } from "./modules/network/network.worker.js";

const app = createApp();

// Security audit 26-oct: the database role is checked before accepting traffic (see dbRuntimeRole.ts).
// Non-blocking by default; DB_STARTUP_FAIL_CLOSED / REQUIRE_RESTRICTED_DB_ROLE are only for the switch to app_runtime.
await startupDatabaseCheck({
  connectionString: env.DATABASE_URL,
  requireRestricted: process.env.REQUIRE_RESTRICTED_DB_ROLE === "true",
  failClosed: process.env.DB_STARTUP_FAIL_CLOSED === "true",
});

app.listen(env.PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`ETNARA Care backend listening on port ${env.PORT} (${env.NODE_ENV})`);
  startCoverageEscalationWorker();
  startLateArrivalWorker();
  // Informe de Turno F2 (128): drafts appear when a visit ends; counts only in logs.
  startShiftReportWorker();
  // Activity photos v2 (142): expiry/purge job. Off unless PHOTO_RETENTION_JOB=simulate|on;
  // deleting expired photos also needs the retention policy APPROVED (database).
  startPhotoRetentionWorker();
  // 220 (laboratorio): limpieza de archivos de fotos de perfil. Apagada salvo PROFILE_PHOTO_CLEANUP_JOB=simulate|on.
  startProfilePhotoCleanupWorker();
  // Activity photos v2 (144): daily notice of overdue legal-hold reviews to each agency's
  // administration (count only). Runs even with the expiry job off.
  startLegalReviewNoticeWorker();
  // Web Push (146): off unless PUSH_ENABLED=on with VAPID keys; per agency PUSH_NOTIFICATIONS.
  // Counts only in logs (never an endpoint, key or notice).
  startPushWorker();
  startAttendanceWorker();
  // Cartera del cuidador (191): avisos, borrado y cierres. Apagada salvo CAREGIVER_WALLET_JOB=on. Solo conteos en logs.
  startCaregiverWalletWorker();
  // Perfil profesional (194): purga de solicitudes de alta vencidas. Apagada salvo CAREGIVER_SIGNUP_PURGE_JOB=on.
  startSignupPurgeWorker();
  // ETNARA Network (198): vencimientos. Apagada salvo NETWORK_JOB=on y SHIFT_BOARD encendido. Solo conteos en logs.
  startNetworkWorker();
  // Formulario público (228): reintento por hora del aviso de solicitudes sin avisar. Apagado salvo PUBLIC_DEMO_REQUESTS=true.
  startDemoRequestNotifyWorker({ enabled: env.PUBLIC_DEMO_REQUESTS, notifyTo: env.DEMO_REQUESTS_NOTIFY_TO });
  // Activity photos: once per start, only if the private photo bucket is configured.
  // Logs yes/no values only (no keys, names or URLs); never blocks the server.
  void photoStorageSelfCheck().then((r) => {
    if (!r.configured) return;
    // eslint-disable-next-line no-console
    console.log(`PHOTO_STORAGE_SELF_CHECK ${photoStorageSelfCheckPassed(r) ? "PASS" : "FAIL"} ${JSON.stringify(r)}`);
    // 145 (H1): bind / verify the bucket's identity marker (a fixed code only).
    if (photoStorageSelfCheckPassed(r)) {
      // eslint-disable-next-line no-console
      void photoStorageIdentityCached().then((c) => console.log(`PHOTO_STORAGE_IDENTITY ${c}`)).catch(() => undefined);
    }
  }).catch(() => undefined);
});
