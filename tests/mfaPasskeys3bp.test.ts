import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, beforeAll } from "vitest";
import { blockedForDemoAccount } from "../src/middleware/demoAccountRules.js";

/**
 * 3B-P · static checks over the real route table and the source (PK14, PK15, RE05, A12 route gate).
 * The database behaviour is covered end to end by scripts/verifyMfaPasskeys.ts.
 */
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> }; handle?: { stack?: Layer[] } };

// Routes that are reachable without a session, on purpose. A new one fails RE05 until it is reviewed here.
const PUBLIC = new Set([
  "GET /health", "GET /health/db",
  "POST /auth/login", "POST /auth/password-reset/request", "POST /auth/password-reset/confirm",
  "POST /auth/mfa/verify", "POST /auth/mfa/enroll/start", "POST /auth/mfa/enroll/confirm", "POST /auth/mfa/replace/start", "POST /auth/mfa/replace/confirm",
  "POST /auth/mfa/passkey/options", "POST /auth/mfa/passkey/verify", "POST /auth/mfa/enroll/passkey/options", "POST /auth/mfa/enroll/passkey/verify",
  "POST /access-invitations/inspect", "POST /access-invitations/activate", "POST /access-invitations/accept",
  "POST /family-invitations/accept",
  "GET /platform/admin-invitations/inspect", "POST /platform/admin-invitations/activate", "POST /platform/admin-invitations/accept",
  "GET /caregiver-signup/legal-versions", "POST /caregiver-signup/request", "POST /caregiver-signup/complete",
  // Formulario público del sitio (228, #382, ya en main): sin sesión por diseño, cuerpo de 8 KB, CORS y límites propios,
  // apagado por defecto (PUBLIC_DEMO_REQUESTS). No toca cuentas ni factores.
  "POST /public/demo-requests",
]);

let routes: Array<{ key: string; authed: boolean }> = [];
let requireAuth: unknown;

beforeAll(async () => {
  process.env.DATABASE_URL = "postgres://route-table:none@127.0.0.1:1/none";
  ({ requireAuth } = await import("../src/middleware/auth.js"));
  const { createApp } = await import("../src/app.js");
  const app = createApp() as unknown as { router: { stack: Layer[] } };
  const walk = (stack: Layer[]) => {
    for (const layer of stack) {
      if (layer.route) {
        const authed = layer.route.stack.some((s) => s.handle === requireAuth);
        for (const m of Object.keys(layer.route.methods)) routes.push({ key: `${m.toUpperCase()} ${layer.route.path}`, authed });
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk(app.router.stack);
  routes = routes.filter((r) => r.key.split(" ")[0] !== "_ALL");
});

describe("3B-P route table", () => {
  it("RE05/PK15: every route outside the reviewed public list passes through requireAuth (MFA step-up, demo gate)", () => {
    expect(routes.length).toBeGreaterThan(150);
    const unauthenticated = routes.filter((r) => !r.authed && !PUBLIC.has(r.key)).map((r) => r.key);
    expect(unauthenticated).toEqual([]);
  });

  it("PK14: no route removes factors, keys or codes of another account (every key route acts on the session's own account)", () => {
    const keyRoutes = routes.filter((r) => /mfa|passkey/i.test(r.key) && /^(POST|DELETE|PUT|PATCH) /.test(r.key));
    const own = /^(POST|DELETE) \/(me\/mfa|auth\/mfa)\//;
    const platform = /^(POST|DELETE) \/platform\/mfa\/(approvals\/:credentialId|bootstrap\/(options|vote)|demo-exemptions(\/:userId)?|organizations\/:id\/set-real)$/;
    for (const r of keyRoutes) expect(own.test(r.key) || platform.test(r.key), r.key).toBe(true);
    // The platform routes never revoke a key: they only approve/reject a PENDING request or manage demo exemptions.
    const service = readFileSync(new URL("../src/modules/auth/passkey.service.ts", import.meta.url), "utf8");
    const revokeCalls = service.match(/app_webauthn_revoke\(\$\{[a-zA-Z]+\}/g) ?? [];
    expect(revokeCalls).toEqual(["app_webauthn_revoke(${userId}"]);
    expect(service).toMatch(/export async function revokeKey\(userId: string, sessionId: string/);
  });
});

describe("3B-P sessions (PK15)", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
  const src = files(new URL("../src", import.meta.url).pathname);

  it("sessions are created in exactly six reviewed places; every one after a second factor records which factor (Hallazgo B)", () => {
    const calls = src.flatMap((f) => (readFileSync(f, "utf8").match(/await createSession\([^()]*\)/g) ?? []).map((c) => `${f.split("/src/")[1]}: ${c}`));
    expect(calls.sort()).toEqual([
      "modules/auth/auth.service.ts: await createSession(user.id, meta, { demoExempt: step.demoExempt })",
      'modules/auth/mfa.service.ts: await createSession(challenge.user_id, meta, { mfaVerified: "code" in proof ? "totp" : "recovery_code" })',
      'modules/auth/mfa.service.ts: await createSession(challenge.user_id, meta, { mfaVerified: "totp" })',
      'modules/auth/mfa.service.ts: await createSession(challenge.user_id, meta, { mfaVerified: "totp" })',
      'modules/auth/passkey.service.ts: await createSession(challenge.user_id, meta, { mfaVerified: "passkey" })',
      'modules/auth/passkey.service.ts: await createSession(challenge.user_id, meta, { mfaVerified: "passkey" })',
    ].sort());
    for (const f of src) if (!f.endsWith("session.ts")) expect(readFileSync(f, "utf8"), f).not.toMatch(/INSERT INTO sessions/);
  });

  it("the password step only opens a session when no second factor is due, and a demo-exempt session is never also verified", () => {
    const session = readFileSync(new URL("../src/modules/auth/session.ts", import.meta.url), "utf8");
    expect(session).toMatch(/kind\.demoExempt === true && !kind\.mfaVerified/);
    const mfa = readFileSync(new URL("../src/modules/auth/mfa.service.ts", import.meta.url), "utf8");
    expect(mfa).toMatch(/if \(policy\.demo_exempt_ok\) return \{ kind: "none", demoExempt: true \}/);
    expect(mfa).toMatch(/if \(policy\.has_pending_key\) throw new MfaStateError\("MFA_KEY_PENDING_APPROVAL"\)/);
  });

  it("passkey verification always requires user verification and checks one exact origin and RP ID", () => {
    const service = readFileSync(new URL("../src/modules/auth/passkey.service.ts", import.meta.url), "utf8");
    expect(service.match(/requireUserVerification: true/g)?.length).toBe(2);
    expect(service).not.toMatch(/requireUserVerification: false/);
    expect(service).toMatch(/expectedOrigin: origin, expectedRPID: rpID/);
    expect(service).not.toMatch(/expectedOrigin: \[/);
  });
});

describe("3B-P demo-only route gate (A12 controls 2–4)", () => {
  const org = "11111111-2222-4333-8444-555555555555";
  const shift = "66666666-7777-4888-8999-aaaaaaaaaaaa";
  it("blocks SmartMatch, available shifts, Network, commerce, platform and invitations", () => {
    for (const [path, method] of [
      [`/organizations/${org}/smartmatch/opportunities`, "GET"],
      [`/organizations/${org}/smartmatch/available-opportunities`, "GET"],
      [`/organizations/${org}/coverage-offers`, "GET"],
      [`/organizations/${org}/me/coverage-offers`, "GET"],
      [`/organizations/${org}/shifts/${shift}/coverage-offers`, "POST"],
      [`/network/organizations`, "GET"],
      [`/organizations/${org}/network/requests`, "GET"],
      [`/organizations/${org}/contracts`, "GET"],
      [`/organizations/${org}/billing/invoices`, "GET"],
      [`/platform/organizations`, "GET"],
      [`/organizations/${org}/team/invitations`, "POST"],
      [`/organizations/${org}/care-recipients/${shift}/family-invitations`, "POST"],
      [`/ORGANIZATIONS/${org.toUpperCase()}/SmartMatch/opportunities/`, "GET"],
      [`/organizations/%31${org.slice(1)}/smartmatch`, "GET"],
    ] as const) expect(blockedForDemoAccount(path, method), `${method} ${path}`).toBe(true);
  });
  it("leaves ordinary demo work open (care recipients, shifts, messages, own profile)", () => {
    for (const [path, method] of [
      [`/organizations/${org}/care-recipients`, "GET"],
      [`/organizations/${org}/shifts`, "POST"],
      [`/organizations/${org}/conversations`, "GET"],
      [`/me/mfa`, "GET"],
      [`/organizations/${org}/team/invitations`, "GET"],
    ] as const) expect(blockedForDemoAccount(path, method), `${method} ${path}`).toBe(false);
  });
});
