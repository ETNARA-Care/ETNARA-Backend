/**
 * 3B-P · negative controls (A11): each control weakens ONE protection in a throw-away copy of the repository and
 * runs scripts/verifyMfaPasskeys.ts against it; the named checks MUST fail. If a check still passes with its
 * protection removed, it is not testing anything, and this script fails.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://<superuser>@<local>/<db already bootstrapped> \
 *     npx tsx scripts/verifyMfaPasskeysNegative.ts
 * Code controls reuse that database (the verifier resets its own state). Database controls patch migration 217
 * and bootstrap a fresh database next to it (dropped afterwards). Never touches the working tree.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

interface Control { name: string; file: string; from: string; to: string; mustFail: string[]; database?: boolean; all?: boolean }
const CONTROLS: Control[] = [
  { name: "NC1 no user verification required", file: "src/modules/auth/passkey.service.ts", from: "requireUserVerification: true", to: "requireUserVerification: false", all: true, mustFail: ["PK07"] },
  { name: "NC2 challenge not consumed", file: "src/modules/auth/passkey.service.ts", from: "UPDATE webauthn_challenges SET consumed_at = now()\n    WHERE user_id = ${userId} AND purpose = ${purpose} AND challenge = ${challenge}\n      AND consumed_at IS NULL AND expires_at > now()",
    to: "UPDATE webauthn_challenges SET consumed_at = consumed_at\n    WHERE user_id = ${userId} AND purpose = ${purpose} AND challenge = ${challenge}\n      AND expires_at > now()", mustFail: ["PK08", "PK10"] },
  { name: "NC3 any origin accepted", file: "src/modules/auth/passkey.service.ts", from: "expectedOrigin: origin,", to: "expectedOrigin: [origin, \"https://app.etnaracare.com.evil.example\"],", all: true, mustFail: ["PK12"] },
  { name: "NC4 last key can be removed", file: "migrations/217_mfa_passkeys.sql", from: "c.status = 'active') <= 1 THEN", to: "c.status = 'active') <= 0 THEN", database: true, mustFail: ["PK19"] },
  { name: "NC5 pilot list skipped", file: "src/modules/auth/mfa.service.ts", from: "export function pilotEnrollmentAllowed(userId: string): boolean {\n", to: "export function pilotEnrollmentAllowed(userId: string): boolean {\n  return true;\n", mustFail: ["PK28"] },
  { name: "NC6 self-approval CHECK and function check removed", file: "migrations/217_mfa_passkeys.sql",
    from: "  CONSTRAINT webauthn_no_self_approval CHECK (approved_by_user_id IS NULL OR approved_by_user_id <> user_id),\n", to: "", database: true, mustFail: ["AP01"],
  },
  { name: "NC7 all-memberships-demo check weakened to any-membership-demo", file: "migrations/217_mfa_passkeys.sql",
    from: "     AND NOT EXISTS (SELECT 1 FROM public.organization_memberships om JOIN public.organizations o ON o.id = om.organization_id\n                     WHERE om.user_id = p_user AND om.status = 'active' AND om.revoked_at IS NULL AND NOT o.is_demo)\n    INTO v_demo_only;",
    // The realistic bug: "at least one membership is demo" instead of "all of them".
    to: "     AND EXISTS (SELECT 1 FROM public.organization_memberships om JOIN public.organizations o ON o.id = om.organization_id\n                 WHERE om.user_id = p_user AND om.status = 'active' AND om.revoked_at IS NULL AND o.is_demo)\n    INTO v_demo_only;",
    database: true, mustFail: ["DM04", "DM07b"] },
];
// NC6 also removes the function-level self-approval refusal.
const EXTRA: Record<string, Array<[string, string]>> = {
  // Two independent guards check the UV flag (the library option and an explicit check of the verified result): the
  // control removes both, otherwise PK07 would rightly still pass.
  "NC1 no user verification required": [
    [" || !result.authenticationInfo.userVerified) return badProof();", ") return badProof();"],
    [" || !verification.registrationInfo?.userVerified) return badProof();", ") return badProof();"],
  ],
  "NC6 self-approval CHECK and function check removed": [["  IF v_owner = p_approver THEN\n    PERFORM public.app_mfa_log(v_owner, p_approver, p_credential, 'SELF_APPROVAL_REFUSED');", "  IF false THEN\n    PERFORM public.app_mfa_log(v_owner, p_approver, p_credential, 'SELF_APPROVAL_REFUSED');"]],
};

const root = new URL("..", import.meta.url).pathname;
const rows: Array<{ control: string; expected: string; outcome: string; pass: boolean }> = [];

function replaceExactly(text: string, from: string, to: string, all: boolean, label: string): string {
  const count = text.split(from).length - 1;
  if (count === 0 || (!all && count !== 1)) throw new Error(`${label}: pattern found ${count} times`);
  return text.split(from).join(to);
}

for (const control of CONTROLS) {
  const dir = mkdtempSync(join(tmpdir(), "etnara-nc-"));
  let dbName = "";
  try {
    for (const part of ["src", "scripts", "migrations", "ops", "package.json", "tsconfig.json"]) cpSync(join(root, part), join(dir, part), { recursive: true });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    const target = join(dir, control.file);
    let text = replaceExactly(readFileSync(target, "utf8"), control.from, control.to, !!control.all, control.name);
    for (const [from, to] of EXTRA[control.name] ?? []) text = replaceExactly(text, from, to, false, control.name);
    writeFileSync(target, text);

    let url = adminUrl;
    if (control.database) {
      dbName = `etnara_nc_${randomBytes(4).toString("hex")}`;
      const admin = new pg.Client({ connectionString: adminUrl });
      await admin.connect();
      await admin.query(`CREATE DATABASE ${dbName}`);
      await admin.end();
      const u = new URL(adminUrl); u.pathname = `/${dbName}`; url = u.toString();
      const boot = spawnSync("npm", ["run", "-s", "bootstrap:staging"], {
        cwd: dir, encoding: "utf8", env: { ...process.env, MIGRATIONS_DATABASE_URL: url, APP_RUNTIME_PASSWORD: randomBytes(16).toString("hex"),
          DEMO_PASSWORD: `Demo-${randomBytes(8).toString("hex")}`, PLATFORM_ADMIN_PASSWORD: `Adm-${randomBytes(8).toString("hex")}` },
      });
      if (boot.status !== 0) throw new Error(`${control.name}: bootstrap failed`);
    }
    const run = spawnSync("npx", ["tsx", "scripts/verifyMfaPasskeys.ts", "--no-stress"], {
      cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, MIGRATIONS_DATABASE_URL: url, ETNARA_DISPOSABLE_DB: "true" },
    });
    const out = run.stdout ?? "";
    const failed = control.mustFail.filter((id) => new RegExp(`^\\| ${id} [^\\n]*\\| FAIL \\|`, "m").test(out));
    const crashed = /verifyMfaPasskeys crashed/.test(out + (run.stderr ?? ""));
    rows.push({ control: control.name, expected: control.mustFail.join(", "), outcome: crashed ? "crashed" : `failed: ${failed.join(", ") || "none"}`, pass: !crashed && failed.length === control.mustFail.length && run.status !== 0 });
  } catch (error) {
    rows.push({ control: control.name, expected: control.mustFail.join(", "), outcome: `error: ${(error as Error).message.split("\n")[0]}`, pass: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (dbName) {
      const admin = new pg.Client({ connectionString: adminUrl });
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end();
    }
  }
}

process.stdout.write("| Negative control | Must fail | Outcome | Result |\n|---|---|---|---|\n");
for (const r of rows) process.stdout.write(`| ${r.control} | ${r.expected} | ${r.outcome} | ${r.pass ? "PASS" : "FAIL"} |\n`);
const passed = rows.filter((r) => r.pass).length;
process.stdout.write(`\nMFA 3B-P negative controls: ${passed}/${rows.length} PASS\n`);
process.exit(passed === rows.length ? 0 : 1);
