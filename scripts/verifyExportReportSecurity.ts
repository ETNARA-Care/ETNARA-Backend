import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(process.cwd(), "src");
const ALLOWED_PLATFORM_EXPORT_FILES = new Set<string>([
  // Future aggregate-only platform exporters must be explicitly allowlisted
  // here after security review. Keep empty by default.
]);

// Self-scoped personal data exports (a person downloading their own data, no tenant). Each entry was security-reviewed
// (docs/security/caregiver-profile-194-security-audit.md §4) and must keep: requireAuth on the /export route, and a
// service that reads through withUserContext() and the named SECURITY DEFINER function, which derives the person from
// app.current_user_id and never from the request.
const ALLOWED_PERSONAL_EXPORT_FILES = new Map<string, { service: string; dbFunction: string }>([
  ["src/modules/caregiverProfile/caregiverProfile.routes.ts", { service: "src/modules/caregiverProfile/caregiverProfile.service.ts", dbFunction: "app_caregiver_export_my_data" }],
]);

const exportPattern = /(?:text\/csv|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|Content-Disposition|attachment;|\/export(?:s)?\b|\/reports?\b|csv-stringify|exceljs|xlsx|papaparse)/i;
const platformRoutePattern = /\/platform\//;
const tenantContextPattern = /withTenantContext\s*\(/;
const platformContextPattern = /withPlatformContext\s*\(/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const findings: string[] = [];

for (const file of walk(ROOT).filter((p) => /\.(ts|tsx)$/.test(p))) {
  const source = readFileSync(file, "utf8");
  if (!exportPattern.test(source)) continue;

  const rel = relative(process.cwd(), file).replace(/\\/g, "/");
  const isPlatform = platformRoutePattern.test(source) || /platform/i.test(rel);
  const hasTenantContext = tenantContextPattern.test(source);
  const hasPlatformContext = platformContextPattern.test(source);

  if (isPlatform) {
    if (!ALLOWED_PLATFORM_EXPORT_FILES.has(rel)) {
      findings.push(`${rel}: platform export/report surface requires explicit security allowlist review`);
    } else if (!hasPlatformContext) {
      findings.push(`${rel}: allowlisted platform export/report must use withPlatformContext()`);
    }
    continue;
  }

  const personal = ALLOWED_PERSONAL_EXPORT_FILES.get(rel);
  if (personal) {
    const service = readFileSync(join(process.cwd(), personal.service), "utf8");
    if (!/router\.get\("[^"]*\/export", requireAuth,/.test(source)) findings.push(`${rel}: personal export route must use requireAuth`);
    if (!/withUserContext\s*\(/.test(service) || !service.includes(personal.dbFunction)) {
      findings.push(`${rel}: personal export must read through withUserContext() and ${personal.dbFunction}`);
    }
    continue;
  }

  if (!hasTenantContext) {
    findings.push(`${rel}: tenant export/report surface must use withTenantContext()`);
  }
}

if (findings.length) {
  console.error("EXPORT_REPORT_SECURITY_GUARD_FAILED");
  for (const finding of findings) console.error(`- ${finding}`);
  process.exit(1);
}

console.log("Export/report security guard passed: no unreviewed export/report surfaces detected.");
