import { afterEach, describe, expect, it, vi } from "vitest";
import {
  idempotencyKeyFor,
  postResendEmail,
  RESEND_TIMEOUT_MS,
  sendOrganizationAdminInvitationEmail,
  sendPasswordResetEmail,
  type EmailConfig,
} from "../src/modules/email/email.service.js";

// 3B-1 (R-07): Resend answers are classified so callers know whether an email may have left.
// Regression for the emails touched by 3B-1: invitations, password reset and second-factor emails.

const config: EmailConfig = { apiKey: "test-key", senderEmail: "noreply@example.invalid", senderName: "ETNARA Care", activationBaseUrl: "https://app.example.invalid" };
const body = { from: "ETNARA Care <noreply@example.invalid>", to: "someone@example.invalid", subject: "s", html: "<p>h</p>" };
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

function answer(status: number, json?: unknown) {
  const calls: Array<{ headers: Record<string, string>; signal: AbortSignal | undefined; body: string }> = [];
  global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    calls.push({ headers: init?.headers as Record<string, string>, signal: init?.signal ?? undefined, body: String(init?.body) });
    return new Response(json === undefined ? "" : JSON.stringify(json), { status });
  }) as typeof fetch;
  return calls;
}

describe("3B-1 Resend outcome classification", () => {
  it("2xx with an id is sent; 2xx without an id is ambiguous", async () => {
    answer(200, { id: "msg_1" });
    expect(await postResendEmail(body, config)).toMatchObject({ status: "sent", messageId: "msg_1", outcome: "sent" });
    answer(200, {});
    expect(await postResendEmail(body, config)).toMatchObject({ status: "failed", outcome: "ambiguous" });
  });

  it.each([400, 401, 403, 404, 422, 429])("HTTP %i is a definitive rejection", async (status) => {
    answer(status, { name: "x" });
    expect(await postResendEmail(body, config)).toMatchObject({ status: "failed", error: `HTTP ${status}`, outcome: "rejected" });
  });

  it.each([500, 502, 503])("HTTP %i is ambiguous (it may have been sent)", async (status) => {
    answer(status, { name: "x" });
    expect((await postResendEmail(body, config)).outcome).toBe("ambiguous");
  });

  it("distinguishes the two kinds of 409", async () => {
    answer(409, { name: "concurrent_idempotent_requests" });
    expect((await postResendEmail(body, config, { idempotencyKey: "k/1" })).outcome).toBe("ambiguous");
    answer(409, { name: "invalid_idempotent_request" });
    expect(await postResendEmail(body, config, { idempotencyKey: "k/1" })).toMatchObject({ outcome: "mismatch", error: "IDEMPOTENCY_MISMATCH" });
  });

  it("a network error or a timeout is ambiguous; the request carries a 10 s time limit", async () => {
    const calls = answer(200, { id: "x" });
    await postResendEmail(body, config);
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(RESEND_TIMEOUT_MS).toBe(10_000);
    global.fetch = vi.fn(async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    expect((await postResendEmail(body, config)).outcome).toBe("ambiguous");
    global.fetch = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    })) as typeof fetch;
    const started = Date.now();
    const timedOut = await postResendEmail(body, config, { timeoutMs: 50 });
    expect(timedOut.outcome).toBe("ambiguous");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("without an API key nothing is sent and it is a rejection", async () => {
    const calls = answer(200, { id: "x" });
    expect(await postResendEmail(body, { ...config, apiKey: undefined })).toMatchObject({ error: "EMAIL_NOT_CONFIGURED", outcome: "rejected" });
    expect(calls).toHaveLength(0);
  });

  it("sends the Idempotency-Key header only when given", async () => {
    const calls = answer(200, { id: "x" });
    await postResendEmail(body, config);
    await postResendEmail(body, config, { idempotencyKey: "mfa-code/abc" });
    expect(calls[0].headers["Idempotency-Key"]).toBeUndefined();
    expect(calls[1].headers["Idempotency-Key"]).toBe("mfa-code/abc");
  });
});

describe("3B-1 idempotency keys of the existing emails (regression)", () => {
  it("keys are opaque, stable, within Resend's 1–256 characters and never contain the token", () => {
    const token = "a".repeat(64);
    const k = idempotencyKeyFor("password-reset", token);
    expect(k).toMatch(/^password-reset\/[0-9a-f]{40}$/);
    expect(k).toBe(idempotencyKeyFor("password-reset", token));
    expect(k).not.toBe(idempotencyKeyFor("invitation", token));
    expect(k).not.toContain(token.slice(0, 16));
    expect(k.length).toBeLessThanOrEqual(256);
  });

  it("password reset: same body and link as before, plus a key derived from the token", async () => {
    const calls = answer(200, { id: "msg_r" });
    const token = "b".repeat(64);
    const r = await sendPasswordResetEmail("person@example.invalid", token, config);
    expect(r).toMatchObject({ status: "sent", messageId: "msg_r" });
    const sent = JSON.parse(calls[0].body);
    expect(sent.to).toBe("person@example.invalid");
    expect(sent.html).toContain(`/reset-password?token=${token}`);
    expect(sent.subject).toContain("contraseña");
    expect(calls[0].headers["Idempotency-Key"]).toBe(idempotencyKeyFor("password-reset", token));
    expect(calls[0].headers["Idempotency-Key"]).not.toContain(token);
  });

  it("password reset keeps its old answers for a missing key and for HTTP errors", async () => {
    expect(await sendPasswordResetEmail("p@example.invalid", "t", { ...config, apiKey: undefined })).toMatchObject({ status: "failed", error: "EMAIL_NOT_CONFIGURED" });
    answer(500, {});
    expect(await sendPasswordResetEmail("p@example.invalid", "t", config)).toMatchObject({ status: "failed", error: "HTTP 500" });
  });

  it("invitation: key derived from the activation token, body unchanged", async () => {
    const calls = answer(200, { id: "msg_i" });
    const token = "c".repeat(64);
    const r = await sendOrganizationAdminInvitationEmail({ recipientEmail: "new@example.invalid", organizationName: "Org", activationToken: token, invitedByEmail: "a@example.invalid" }, config);
    expect(r).toMatchObject({ status: "sent", messageId: "msg_i" });
    expect(calls[0].headers["Idempotency-Key"]).toBe(idempotencyKeyFor("invitation", token));
    expect(JSON.parse(calls[0].body).subject).toContain("administrador");
  });
});
