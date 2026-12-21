import { describe, expect, it } from "vitest";
import { isPlatformPhiDenyCheck, isPlatformPhiDenyExpression } from "../scripts/lib/phiDenyExpression.js";

describe("platform_phi_deny: exact accepted forms (verifyPlatformPhiBoundary)", () => {
  it("accepts the original form and the once-per-query form of migration 220", () => {
    expect(isPlatformPhiDenyExpression("(NOT app_is_superadmin())")).toBe(true);
    expect(isPlatformPhiDenyExpression("(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))")).toBe(true);
    expect(isPlatformPhiDenyExpression("(NOT (  SELECT app_is_superadmin()   AS app_is_superadmin))\n")).toBe(true);
  });

  it("rejects anything that is not exactly the deny (stricter than the former substring check)", () => {
    for (const bad of [
      "(NOT app_is_superadmin()) OR true",                                  // passed the former check
      "((NOT app_is_superadmin()) OR (user_id = (NULLIF(current_setting('app.current_user_id'::text, true), ''::text))::uuid))",
      "(NOT ( SELECT app_is_superadmin() AS app_is_superadmin)) OR true",
      "(NOT ( SELECT app_is_org_manager() AS app_is_org_manager))",
      "(NOT ( SELECT app_is_superadmin() AS x))",
      "(NOT ( SELECT NOT app_is_superadmin() AS app_is_superadmin))",
      "app_is_superadmin()",
      "true",
      "",
      null,
      undefined,
      42,
    ]) expect(isPlatformPhiDenyExpression(bad)).toBe(false);
  });

  it("WITH CHECK may be absent; if present it must also be an exact deny form", () => {
    expect(isPlatformPhiDenyCheck(null)).toBe(true);
    expect(isPlatformPhiDenyCheck("(NOT app_is_superadmin())")).toBe(true);
    expect(isPlatformPhiDenyCheck("(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))")).toBe(true);
    expect(isPlatformPhiDenyCheck("true")).toBe(false);
    expect(isPlatformPhiDenyCheck("(NOT app_is_superadmin()) OR true")).toBe(false);
  });
});
