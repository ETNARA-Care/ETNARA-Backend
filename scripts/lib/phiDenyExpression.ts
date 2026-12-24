/**
 * Exact forms accepted for a `platform_phi_deny` RESTRICTIVE policy (USING and WITH CHECK), as Postgres prints them.
 *
 * - `(NOT app_is_superadmin())`: the original form (migrations 078/186).
 * - `(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))`: the same condition evaluated once per query
 *   (migration 220, shifts and assignments). app_is_superadmin() takes no arguments, is STABLE, returns one boolean and
 *   cannot raise: both forms give the same result for every row.
 *
 * Whole-expression match (whitespace normalised), not a substring search: any extra condition (an `OR`, another
 * function, a different function) is rejected. This is stricter than the former check, which accepted any expression
 * that merely CONTAINED `NOT app_is_superadmin()` (for example `NOT app_is_superadmin() OR true`).
 */
const ACCEPTED = new Set([
  "(NOT app_is_superadmin())",
  "(NOT ( SELECT app_is_superadmin() AS app_is_superadmin))",
]);

export function normalizeExpression(expression: string): string {
  return expression.replace(/\s+/g, " ").trim();
}

/** true only for one of the two exact deny forms. */
export function isPlatformPhiDenyExpression(expression: unknown): boolean {
  return typeof expression === "string" && ACCEPTED.has(normalizeExpression(expression));
}

/** WITH CHECK may be absent (SELECT-only policy) or, if present, must also be an exact deny form. */
export function isPlatformPhiDenyCheck(withCheck: unknown): boolean {
  return withCheck === null || withCheck === undefined || isPlatformPhiDenyExpression(withCheck);
}
