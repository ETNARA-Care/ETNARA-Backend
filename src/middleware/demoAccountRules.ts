import { gatePathCandidates } from "./gatePath.js";

/**
 * 3B-P · A12 (controls 2–4 of the owner's approval, 16-dic-2026): what a DEMO-ONLY account may not do.
 *
 * A demo-only account (every active membership in an organization marked demo, not a platform administrator) is
 * already isolated from real organizations by RLS. On top of that it may not take part in anything that reaches
 * real people or real money, whatever its role inside the demo organization:
 * - SmartMatch and available shifts / coverage offers (cross-organization marketplace);
 * - ETNARA Network;
 * - contracts, billing, subscriptions and any other commercial operation;
 * - invitations, which send email to arbitrary addresses (outbound communication);
 * - platform administration.
 * Pure: requireAuth uses it. Recognizing too much can only close a request, never open one.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ORG = `^/organizations/${UUID}`;

export const DEMO_BLOCKED: ReadonlyArray<{ pattern: RegExp; methods: "ALL" | readonly string[]; why: string }> = [
  { pattern: new RegExp(`${ORG}/smartmatch(?:/|$)`, "i"), methods: "ALL", why: "SmartMatch" },
  { pattern: new RegExp(`${ORG}/(?:me/)?coverage-offers(?:/|$)`, "i"), methods: "ALL", why: "turnos disponibles" },
  { pattern: new RegExp(`${ORG}/shifts/${UUID}/coverage-offers(?:/|$)`, "i"), methods: "ALL", why: "turnos disponibles" },
  { pattern: new RegExp(`(?:${ORG})?/network(?:/|$)`, "i"), methods: "ALL", why: "ETNARA Network" },
  { pattern: new RegExp(`${ORG}/(?:contracts|billing|subscriptions?|invoices|payments)(?:/|$)`, "i"), methods: "ALL", why: "operaciones comerciales" },
  { pattern: /^\/platform(?:\/|$)/i, methods: "ALL", why: "administración de plataforma" },
  { pattern: /\/(?:[a-z]+-)*invitations(?:\/|$)/i, methods: ["POST", "PUT", "PATCH", "DELETE"], why: "invitaciones (correo a terceros)" },
];

/** true when a demo-only account must be refused this request. */
export function blockedForDemoAccount(path: string, method = "GET"): boolean {
  const m = method.toUpperCase();
  return gatePathCandidates(path).some((candidate) =>
    DEMO_BLOCKED.some((rule) => rule.pattern.test(candidate) && (rule.methods === "ALL" || rule.methods.includes(m))));
}
