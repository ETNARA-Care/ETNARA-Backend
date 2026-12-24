// Auditoría integral Duet (DUET-B-007): pure rules of the caregiver's check-in, kept apart from the
// service so they can be unit-tested without a database.

/** DUET-B-007: «Comenzar turno» opens at most 2 h before the scheduled start (same as the portal). */
export const CHECK_IN_EARLY_MS = 2 * 3600 * 1000;
/** DUET-B-007: a device-dated check-in must reach the server within 12 h of the scheduled end. */
export const LATE_SYNC_GRACE_MS = 12 * 3600 * 1000;

/**
 * True when a check-in at `at` (device time already validated, or now) falls outside the
 * shift's window, or when a device-dated record arrives too long after the shift ended.
 */
export function checkInOutsideWindow(
  at: number,
  scheduledStart: string | Date,
  scheduledEnd: string | Date,
  receivedAt: number,
  deviceDated: boolean
): boolean {
  const start = new Date(scheduledStart).getTime();
  const end = new Date(scheduledEnd).getTime();
  if (at < start - CHECK_IN_EARLY_MS) return true;
  if (at > end) return true;
  if (deviceDated && receivedAt > end + LATE_SYNC_GRACE_MS) return true;
  return false;
}

/**
 * DUET-B-007 / B-010: the caregiver's own check-in can only declare the method the server
 * itself verifies (the signed-in caregiver session). «PIN» (family verification) and
 * «SUPERVISOR_OVERRIDE» are not something the caregiver's device may claim.
 */
export const CAREGIVER_CHECK_IN_METHODS: ReadonlySet<string> = new Set(["CAREGIVER_SESSION"]);
