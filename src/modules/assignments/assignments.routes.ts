import { NoApplicableRequirementSetError } from "../eligibility/eligibility.service.js";
import { WALLET_VERIFICATION_CHANGED_BODY, isWalletBasisChanged } from "../caregiverWallet/walletBasisRace.js";
import { Router, type Response } from "express";
import { z } from "zod";
import {
  createAssignment,
  listAssignments,
  respondToMyAssignment,
  getAssignmentResponseFailureStage,
  createAssignmentSchema,
  respondAssignmentSchema,
  ShiftNotFoundError,
  MembershipNotInOrgError,
  WorkerNotEligibleError,
  ShiftCancelledError,
  DuplicateAssignmentError,
  ScheduleConflictError,
  AssignmentNotFoundError,
  AssignmentAlreadyRespondedError,
  MyScheduleConflictError,
  selfAssignMyShift,
  SelfAssignNotAvailableError,
  SelfDeclarationConfirmationRequiredError,
  SELF_DECLARATION_NOTICE,
  SELF_DECLARATION_STATEMENT,
} from "./assignments.service.js";
import {
  removeAssignmentAudited,
  AssignmentRemovalReasonRequiredError,
  AssignmentHasActiveVisitError,
} from "./auditableRemoval.service.js";
import { requireAuth, type AuthenticatedRequest } from "../../middleware/auth.js";
import {
  OrganizationAccessDeniedError,
  InvalidOrganizationIdError,
} from "../organizationContext/organizationContext.service.js";
import { MembershipNotActiveError, InvalidTenantContextError } from "../../context/errors.js";

const router = Router();
const uuidParam = z.string().uuid();

function logUnexpectedAssignmentError(operation: string, err: unknown): void {
  const errorName = err instanceof Error ? err.name : "UnknownError";
  const databaseCode =
    typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
      ? err.code
      : undefined;

  // Keep production diagnostics bounded. Never include request bodies, user IDs,
  // organization IDs, shift IDs, SQL text, or clinical information.
  console.error("Unexpected assignment operation failure", {
    operation,
    name: errorName,
    ...(databaseCode ? { databaseCode } : {}),
  });
}

function handleError(err: unknown, res: Response): boolean {
  // ESTAB-193-K3: la verificación de la cartera dejó de estar vigente entre la evaluación y la asignación.
  if (isWalletBasisChanged(err)) {
    res.status(409).json(WALLET_VERIFICATION_CHANGED_BODY);
    return true;
  }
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
  if (err instanceof ShiftNotFoundError || err instanceof MembershipNotInOrgError || err instanceof AssignmentNotFoundError) {
    res.status(404).json({ error: "NOT_FOUND" });
    return true;
  }
  if (err instanceof ShiftCancelledError) {
    res.status(409).json({ error: "SHIFT_CANCELLED" });
    return true;
  }
  if (err instanceof WorkerNotEligibleError) {
    res.status(409).json({ error: err.message });
    return true;
  }
  if (err instanceof DuplicateAssignmentError) {
    res.status(409).json({ error: "ASSIGNMENT_ALREADY_EXISTS" });
    return true;
  }
  if (err instanceof ScheduleConflictError) {
    res.status(409).json({ error: "SCHEDULE_CONFLICT" });
    return true;
  }
  if (err instanceof SelfDeclarationConfirmationRequiredError) {
    res.status(409).json({ error: "SELF_DECLARATION_CONFIRMATION_REQUIRED", missing: err.missing, statement: SELF_DECLARATION_STATEMENT, notice: SELF_DECLARATION_NOTICE });
    return true;
  }
  if (err instanceof SelfAssignNotAvailableError) {
    res.status(403).json({ error: "SELF_ASSIGN_INDEPENDENT_ONLY" });
    return true;
  }
  if (err instanceof MyScheduleConflictError) {
    res.status(409).json({ error: "MY_SCHEDULE_CONFLICT" });
    return true;
  }
  if (err instanceof AssignmentAlreadyRespondedError) {
    res.status(409).json({ error: "ASSIGNMENT_ALREADY_RESPONDED" });
    return true;
  }
  if (err instanceof AssignmentRemovalReasonRequiredError) {
    res.status(400).json({ error: "ASSIGNMENT_REMOVAL_REASON_REQUIRED" });
    return true;
  }
  if (err instanceof AssignmentHasActiveVisitError) {
    res.status(409).json({ error: "ASSIGNMENT_HAS_ACTIVE_VISIT" });
    return true;
  }
  return false;
}

// 160 (PR B): «Asignármelo» del cuidador independiente: asignar y aceptar en una sola transacción, con la
// elegibilidad de siempre. Agencias y hogares reciben 403 SELF_ASSIGN_INDEPENDENT_ONLY.
router.post(
  "/organizations/:organizationId/me/shifts/:shiftId/self-assign",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      const body = z.object({ confirmSelfDeclaration: z.boolean().optional() }).strict().safeParse(req.body ?? {});
      if (!body.success) {
        res.status(400).json({ error: "INVALID_PAYLOAD" });
        return;
      }
      const assignment = await selfAssignMyShift(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId), body.data);
      res.status(201).json({ assignment });
    } catch (err) {
      if (err instanceof NoApplicableRequirementSetError) {
        res.status(409).json({ error: "NO_APPLICABLE_REQUIREMENT_SET" });
        return;
      }
      if (!handleError(err, res)) {
        logUnexpectedAssignmentError("selfAssignMyShift", err);
        res.status(500).json({ error: "INTERNAL_ERROR" });
      }
    }
  }
);

router.post(
  "/organizations/:organizationId/me/shifts/:shiftId/respond",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    const bodyParsed = respondAssignmentSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: "INVALID_PAYLOAD" });
      return;
    }
    try {
      const assignment = await respondToMyAssignment(
        req.auth!.userId,
        orgIdParsed.data,
        String(req.params.shiftId),
        bodyParsed.data
      );
      res.status(200).json({ assignment });
    } catch (err) {
      if (!handleError(err, res)) {
        logUnexpectedAssignmentError("respondToMyAssignment", err);
        const stage = getAssignmentResponseFailureStage(err);
        if (stage) res.setHeader("X-ETNARA-Diagnostic-Stage", stage);
        res.status(500).json({ error: "INTERNAL_ERROR" });
      }
    }
  }
);

router.post(
  "/organizations/:organizationId/shifts/:shiftId/assignments",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    const bodyParsed = createAssignmentSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: "INVALID_PAYLOAD" });
      return;
    }
    try {
      const assignment = await createAssignment(
        req.auth!.userId,
        orgIdParsed.data,
        String(req.params.shiftId),
        bodyParsed.data
      );
      res.status(201).json({ assignment });
    } catch (err) {
      if (!handleError(err, res)) {
        logUnexpectedAssignmentError("createAssignment", err);
        res.status(500).json({ error: "INTERNAL_ERROR" });
      }
    }
  }
);

router.get(
  "/organizations/:organizationId/shifts/:shiftId/assignments",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      const assignments = await listAssignments(req.auth!.userId, orgIdParsed.data, String(req.params.shiftId));
      res.status(200).json({ assignments });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

router.patch(
  "/organizations/:organizationId/shifts/:shiftId/assignments/:assignmentId",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const orgIdParsed = uuidParam.safeParse(req.params.organizationId);
    if (!orgIdParsed.success) {
      res.status(400).json({ error: "INVALID_ORGANIZATION_ID" });
      return;
    }
    try {
      await removeAssignmentAudited(
        req.auth!.userId,
        orgIdParsed.data,
        String(req.params.shiftId),
        String(req.params.assignmentId),
        typeof req.body?.reason === "string" ? req.body.reason : undefined
      );
      res.status(200).json({ ok: true });
    } catch (err) {
      if (!handleError(err, res)) res.status(500).json({ error: "INTERNAL_ERROR" });
    }
  }
);

export default router;