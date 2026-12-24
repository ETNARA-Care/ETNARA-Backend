import { Router, type Response } from "express";
import { z } from "zod";
import { parseShiftPageQuery } from "./shiftPagination.js";
import {
  createShift,
  listShifts,
  listShiftsPage,
  listMyShifts,
  getShift,
  updateShift,
  cancelShift,
  getCoverageSummary,
  listFamilyShifts,
  createShiftSchema,
  updateShiftSchema,
  ShiftNotFoundError,
  InvalidShiftTimesError,
  ShiftCannotBeCancelledError,
  ShiftCancellationForbiddenError,
  ShiftUpdateForbiddenError,
  ShiftStateLockedError,
  RecipientNotInOrgError,
  RoomNotInOrgError,
  ResidentialShiftTargetError,
  EstablishmentNotInOrgError,
  EstablishmentShiftsNotEnabledError,
  ResidentialUseEstablishmentShiftError,
  WorkerNotLinkedError,
  FamilyMustUseFamilyEndpointError,
  correctShiftSchedule,
  listShiftScheduleCorrections,
  scheduleCorrectionSchema,
  ShiftCorrectionError,
} from "./scheduling.service.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import { LocationNotFoundError } from "../careRecipients/serviceLocations.service.js";
import {
  OrganizationAccessDeniedError,
  InvalidOrganizationIdError,
} from "../organizationContext/organizationContext.service.js";
import { MembershipNotActiveError, InvalidTenantContextError } from "../../context/errors.js";

const router = Router();
const uuidParam = z.string().uuid();

function logUnexpectedSchedulingError(operation: string, err: unknown): void {
  const errorName = err instanceof Error ? err.name : "UnknownError";
  const databaseCode =
    typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
      ? err.code
      : undefined;

  // Keep the client response intentionally generic while retaining the
  // minimum server-side detail required to diagnose production failures.
  // Never include request bodies, user IDs, organization IDs, or SQL text.
  console.error("Unexpected scheduling route error", {
    operation,
    name: errorName,
    ...(databaseCode ? { databaseCode } : {}),
  });
}

function handleError(err: unknown, res: Response): boolean {
  if (err instanceof MembershipNotActiveError || err instanceof OrganizationAccessDeniedError) {
    res.status(403).json({ error: "ORGANIZATION_ACCESS_DENIED" });
    return true;
  }
  if (err instanceof InvalidTenantContextError || err instanceof InvalidOrganizationIdError) {
    res.status(400).json({ error: "INVALID_ID" });
    return true;
  }
  if (err instanceof ShiftNotFoundError) {
    res.status(404).json({ error: "SHIFT_NOT_FOUND" });
    return true;
  }
  if (err instanceof InvalidShiftTimesError) {
    res.status(400).json({ error: "INVALID_SHIFT_TIMES" });
    return true;
  }
  if (err instanceof ShiftCannotBeCancelledError) {
    res.status(409).json({ error: "SHIFT_CANNOT_BE_CANCELLED" });
    return true;
  }
  if (err instanceof ShiftUpdateForbiddenError) {
    res.status(403).json({ error: "SHIFT_UPDATE_FORBIDDEN" });
    return true;
  }
  if (err instanceof ShiftCorrectionError) {
    res.status(err.status).json({ error: err.code });
    return true;
  }
  if (err instanceof ShiftStateLockedError) {
    res.status(409).json({ error: err.reason });
    return true;
  }
  if (err instanceof ShiftCancellationForbiddenError) {
    res.status(403).json({ error: "SHIFT_CANCELLATION_FORBIDDEN" });
    return true;
  }
  if (err instanceof LocationNotFoundError) {
    res.status(400).json({ error: "SERVICE_LOCATION_NOT_IN_RECIPIENT" });
    return true;
  }
  if (err instanceof EstablishmentNotInOrgError) {
    res.status(400).json({ error: "ESTABLISHMENT_NOT_IN_ORGANIZATION" });
    return true;
  }
  if (err instanceof ResidentialUseEstablishmentShiftError) {
    res.status(409).json({ error: "RESIDENTIAL_USE_ESTABLISHMENT_SHIFT" });
    return true;
  }
  if (err instanceof EstablishmentShiftsNotEnabledError) {
    res.status(404).json({ error: "FEATURE_NOT_ENABLED" });
    return true;
  }
  if (err instanceof ResidentialShiftTargetError) {
    res.status(409).json({ error: err.code });
    return true;
  }
  if (err instanceof RecipientNotInOrgError || err instanceof RoomNotInOrgError) {
    res.status(400).json({ error: err.message });
    return true;
  }
  if (err instanceof WorkerNotLinkedError) {
    res.status(403).json({ error: "USER_HAS_NO_WORKER_PROFILE" });
    return true;
  }
  if (err instanceof FamilyMustUseFamilyEndpointError) {
    res.status(403).json({ error: "FAMILY_MUST_USE_FAMILY_SAFE_ENDPOINT" });
    return true;
  }
  return false;
}

router.post(
  "/organizations/:organizationId/shifts",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    const bodyParsed = createShiftSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: "INVALID_PAYLOAD" });
      return;
    }
    try {
      const shift = await createShift(req.auth!.userId, orgIdParsed.data, bodyParsed.data);
      res.status(201).json({ shift });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

// Registrada explícitamente ANTES de "/shifts" y "/shifts/:shiftId": path
// literal distinto ("me" en la 3ra posición vs "shifts") -- Express no las
// confundiría en ningún orden, pero se coloca primero por claridad
// defensiva, igual que "/shifts/coverage" se registra antes que
// "/shifts/:shiftId" más abajo.
router.get(
  "/organizations/:organizationId/me/shifts",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      const shifts = await listMyShifts(req.auth!.userId, orgIdParsed.data);
      res.status(200).json({ shifts });
    } catch (err) {
      if (!handleError(err, res)) {
        logUnexpectedSchedulingError("listMyShifts", err);
        res.status(500).json({ error: "INTERNAL_ERROR" });
      }
    }
  }
);

router.get(
  "/organizations/:organizationId/shifts",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    // PR B: paginación opcional (limit / cursor / open). Sin esos parámetros, respuesta idéntica a la anterior.
    const page = parseShiftPageQuery(req.query as Record<string, unknown>);
    if (page === "invalid") {
      res.status(400).json({ error: "INVALID_PAGINATION" });
      return;
    }
    try {
      if (page) {
        const result = await listShiftsPage(req.auth!.userId, orgIdParsed.data, {
          status: req.query.status as string | undefined,
          careRecipientId: req.query.careRecipientId as string | undefined,
          coverage: req.query.assignmentStatus as "covered" | "uncovered" | undefined,
        }, page);
        res.status(200).json(result);
        return;
      }
      const shifts = await listShifts(req.auth!.userId, orgIdParsed.data, {
        dateFrom: req.query.dateFrom as string | undefined,
        dateTo: req.query.dateTo as string | undefined,
        status: req.query.status as string | undefined,
        careRecipientId: req.query.careRecipientId as string | undefined,
        coverage: req.query.assignmentStatus as "covered" | "uncovered" | undefined,
      });
      res.status(200).json({ shifts });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

router.get(
  "/organizations/:organizationId/shifts/coverage",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      const summary = await getCoverageSummary(req.auth!.userId, orgIdParsed.data);
      res.status(200).json(summary);
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

router.get(
  "/organizations/:organizationId/shifts/:shiftId",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      const shift = await getShift(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId));
      res.status(200).json({ shift });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

router.patch(
  "/organizations/:organizationId/shifts/:shiftId",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    const bodyParsed = updateShiftSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: "INVALID_PAYLOAD" });
      return;
    }
    try {
      const shift = await updateShift(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId), bodyParsed.data);
      res.status(200).json({ shift });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

// 135: exceptional schedule correction after the start (administrators, with a reason).
router.post(
  "/organizations/:organizationId/shifts/:shiftId/schedule-correction",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    const bodyParsed = scheduleCorrectionSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: "INVALID_PAYLOAD" });
      return;
    }
    try {
      const result = await correctShiftSchedule(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId), bodyParsed.data);
      res.status(201).json(result);
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

router.get(
  "/organizations/:organizationId/shifts/:shiftId/schedule-corrections",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      res.status(200).json({ corrections: await listShiftScheduleCorrections(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId)) });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

router.post(
  "/organizations/:organizationId/shifts/:shiftId/cancel",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      const shift = await cancelShift(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId));
      res.status(200).json({ shift });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

router.get(
  "/organizations/:organizationId/care-recipients/:careRecipientId/family-shifts",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      const shifts = await listFamilyShifts(req.auth!.userId, orgIdParsed.data, String(req.params.careRecipientId));
      res.status(200).json({ shifts });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

export default router;
