import { NoApplicableRequirementSetError } from "../eligibility/eligibility.service.js";
import { Router, type Response } from "express";
import { z } from "zod";
import {
  checkIn,
  checkOut,
  getVerification,
  supervisorOverrideCheckEvent,
  checkInSchema,
  checkOutSchema,
  supervisorOverrideSchema,
  WorkerNotLinkedError,
  ShiftNotFoundError,
  ShiftCancelledError,
  ShiftCompletedError,
  NoAssignmentError,
  AssignmentNotAcceptedError,
  WorkerNotEligibleError,
  InvalidVerificationMethodError,
  AlreadyCheckedInError,
  OccurredAtOutOfRangeError,
  CheckInOutsideWindowError,
  CheckOutBeforeShiftStartError,
  ResidentialUsePunchesError,
  NoActiveCheckInError,
  NotOrgManagerError,
  OverrideOwnVisitError,
} from "./verification.service.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import {
  AlreadyArrivedError, ArrivalAfterCheckInError, ArrivalOutsideWindowError, LocationConsentRequiredError, NoArrivalToReviewError, ArrivalReviewNotApplicableError,
  arrivalReviewSchema, arrivalSchema, consentSchema,
  getMyLocationConsent, grantLocationConsent, recordArrival, reviewArrival, revokeLocationConsent,
} from "./verification.arrival.js";
import {
  OrganizationAccessDeniedError,
  InvalidOrganizationIdError,
} from "../organizationContext/organizationContext.service.js";
import { MembershipNotActiveError, InvalidTenantContextError } from "../../context/errors.js";
import { respondInternalError } from "../../observability/internalError.js";

const router = Router();
const uuidParam = z.string().uuid();

function handleError(err: unknown, res: Response): boolean {
  // The agency has no credential policy for this role (new agency, nothing configured yet). Not a
  // server error: the agency must set its requirements in Cumplimiento → Políticas (30-oct-2026).
  if (err instanceof NoApplicableRequirementSetError) {
    res.status(409).json({ error: "NO_APPLICABLE_REQUIREMENT_SET" });
    return true;
  }
  if (err instanceof MembershipNotActiveError || err instanceof OrganizationAccessDeniedError) {
    res.status(403).json({ error: "ORGANIZATION_ACCESS_DENIED" });
    return true;
  }
  if (err instanceof InvalidTenantContextError || err instanceof InvalidOrganizationIdError) {
    res.status(400).json({ error: "INVALID_ID" });
    return true;
  }
  if (err instanceof WorkerNotLinkedError) {
    res.status(403).json({ error: "USER_HAS_NO_WORKER_PROFILE" });
    return true;
  }
  if (err instanceof ShiftNotFoundError || err instanceof NoAssignmentError) {
    // Same 404 for both -- no enumeration signal about whether the shift
    // exists elsewhere or this worker simply isn't assigned to it.
    res.status(404).json({ error: "NOT_FOUND" });
    return true;
  }
  if (err instanceof ShiftCancelledError) {
    res.status(409).json({ error: "SHIFT_CANCELLED" });
    return true;
  }
  if (err instanceof ShiftCompletedError) {
    res.status(409).json({ error: "SHIFT_COMPLETED" });
    return true;
  }
  if (err instanceof AssignmentNotAcceptedError) {
    res.status(409).json({ error: "ASSIGNMENT_NOT_ACCEPTED" });
    return true;
  }
  if (err instanceof WorkerNotEligibleError) {
    res.status(409).json({ error: err.message });
    return true;
  }
  if (err instanceof InvalidVerificationMethodError) {
    res.status(400).json({ error: "INVALID_VERIFICATION_METHOD" });
    return true;
  }
  if (err instanceof ResidentialUsePunchesError) {
    res.status(409).json({ error: "RESIDENTIAL_USE_PUNCHES" });
    return true;
  }
  if (err instanceof CheckOutBeforeShiftStartError) {
    res.status(409).json({ error: "CHECK_OUT_BEFORE_SHIFT_START" });
    return true;
  }
  if (err instanceof CheckInOutsideWindowError) {
    res.status(409).json({ error: "CHECK_IN_OUTSIDE_WINDOW" });
    return true;
  }
  if (err instanceof OccurredAtOutOfRangeError) {
    res.status(400).json({ error: "OCCURRED_AT_OUT_OF_RANGE" });
    return true;
  }
  if (err instanceof AlreadyCheckedInError) {
    res.status(409).json({ error: "ALREADY_CHECKED_IN" });
    return true;
  }
  if (err instanceof NoActiveCheckInError) {
    res.status(409).json({ error: "NO_ACTIVE_CHECK_IN" });
    return true;
  }
  if (err instanceof ArrivalOutsideWindowError) {
    res.status(409).json({ error: "ARRIVAL_OUTSIDE_WINDOW" });
    return true;
  }
  if (err instanceof AlreadyArrivedError || err instanceof ArrivalAfterCheckInError || err instanceof NoArrivalToReviewError || err instanceof ArrivalReviewNotApplicableError) {
    res.status(409).json({ error: err.message });
    return true;
  }
  if (err instanceof LocationConsentRequiredError) {
    res.status(400).json({ error: "LOCATION_CONSENT_REQUIRED" });
    return true;
  }
  if (err instanceof NotOrgManagerError) {
    res.status(403).json({ error: "SUPERVISOR_OVERRIDE_REQUIRES_ORG_MANAGER" });
    return true;
  }
  if (err instanceof OverrideOwnVisitError) {
    res.status(403).json({ error: "SUPERVISOR_OVERRIDE_OWN_VISIT_FORBIDDEN" });
    return true;
  }
  return false;
}

router.post(
  "/organizations/:organizationId/shifts/:shiftId/check-in",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    const bodyParsed = checkInSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: "INVALID_PAYLOAD" });
      return;
    }
    try {
      const { replayed, ...event } = await checkIn(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId), bodyParsed.data);
      res.status(replayed ? 200 : 201).json({ event, replayed: replayed === true });
    } catch (err) {
      if (!handleError(err, res)) respondInternalError(res, "verification", err, req);
    }
  }
);

router.post(
  "/organizations/:organizationId/shifts/:shiftId/check-out",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    const bodyParsed = checkOutSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: "INVALID_PAYLOAD" });
      return;
    }
    try {
      const { replayed, ...event } = await checkOut(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId), bodyParsed.data);
      res.status(replayed ? 200 : 201).json({ event, replayed: replayed === true });
    } catch (err) {
      if (!handleError(err, res)) respondInternalError(res, "verification", err, req);
    }
  }
);

router.get(
  "/organizations/:organizationId/shifts/:shiftId/visit-verification",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      const summary = await getVerification(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId));
      res.status(200).json(summary);
    } catch (err) {
      if (!handleError(err, res)) respondInternalError(res, "verification", err, req);
    }
  }
);

router.post(
  "/organizations/:organizationId/shifts/:shiftId/verification/supervisor-override",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    const bodyParsed = supervisorOverrideSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: "INVALID_PAYLOAD" });
      return;
    }
    try {
      const event = await supervisorOverrideCheckEvent(
        req.auth!.userId,
        orgIdParsed.data,
        String(req.params.shiftId),
        bodyParsed.data
      );
      res.status(201).json({ event });
    } catch (err) {
      if (!handleError(err, res)) respondInternalError(res, "verification", err, req);
    }
  }
);

// ---------------------------------------------------------------- Gate 6: arrival
// Request bodies here may carry one device reading: never log them.
function gate6(handler: (req: AuthenticatedRequest, res: Response, orgId: string) => Promise<void>) {
  return async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) { res.status(400).json({ error: "INVALID_ORGANIZATION_ID" }); return; }
    try { await handler(req, res, orgIdParsed.data); }
    catch (err) {
      if (handleError(err, res)) return;
      // Safe diagnostics (route template, SQLSTATE, sanitized message): never the body, which may carry a device reading.
      respondInternalError(res, "arrival", err, req);
    }
  };
}
router.get("/organizations/:organizationId/me/location-consent", requireAuth, gate6(async (req, res, orgId) => {
  res.status(200).json(await getMyLocationConsent(req.auth!.userId, orgId));
}));
router.post("/organizations/:organizationId/me/location-consent", requireAuth, gate6(async (req, res, orgId) => {
  if (!consentSchema.safeParse(req.body).success) { res.status(400).json({ error: "INVALID_PAYLOAD" }); return; }
  res.status(201).json(await grantLocationConsent(req.auth!.userId, orgId));
}));
router.delete("/organizations/:organizationId/me/location-consent", requireAuth, gate6(async (req, res, orgId) => {
  res.status(200).json(await revokeLocationConsent(req.auth!.userId, orgId));
}));
router.post("/organizations/:organizationId/shifts/:shiftId/arrival", requireAuth, gate6(async (req, res, orgId) => {
  const shiftId = uuidParam.safeParse(req.params.shiftId);
  const body = arrivalSchema.safeParse(req.body ?? {});
  if (!shiftId.success || !body.success) { res.status(400).json({ error: "INVALID_PAYLOAD" }); return; }
  const arrival = await recordArrival(req.auth!.userId, orgId, shiftId.data, body.data);
  res.status("replayed" in arrival ? 200 : 201).json({ arrival });
}));
router.post("/organizations/:organizationId/shifts/:shiftId/arrival/review", requireAuth, gate6(async (req, res, orgId) => {
  const shiftId = uuidParam.safeParse(req.params.shiftId);
  const body = arrivalReviewSchema.safeParse(req.body ?? {});
  if (!shiftId.success || !body.success) { res.status(400).json({ error: "INVALID_PAYLOAD" }); return; }
  res.status(200).json(await reviewArrival(req.auth!.userId, orgId, shiftId.data, body.data));
}));

export default router;
