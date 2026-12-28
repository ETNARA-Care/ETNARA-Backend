import { afterEach, describe, expect, it, vi } from "vitest";
import {
  postResendEmailConfirmed,
  sendCaregiverAlreadyRegisteredEmail,
  sendCaregiverCredentialExpiryEmail,
  sendCaregiverSignupVerificationEmail,
  sendContractSignatureCodeEmail,
  type EmailConfig,
} from "../src/modules/email/email.service.js";

// R07-RESTO (L4): the contract and caregiver emails follow R-07 (time limit, Idempotency-Key, classified answer) and
// retry an ambiguous answer once with the same key and body. Database behaviour: scripts/verifyR07Resto.ts.

const config: EmailConfig = { apiKey: "test-key", senderEmail: "noreply@example.invalid", senderName: "ETNARA Care", activationBaseUrl: "https://app.example.invalid" };
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

function provider(statuses: number[]) {
  const calls: Array<{ key: string | undefined; signal: AbortSignal | undefined; body: string }> = [];
  global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    calls.push({ key: (init?.headers as Record<string, string>)["Idempotency-Key"], signal: init?.signal ?? undefined, body: String(init?.body) });
    const status = statuses[Math.min(calls.length - 1, statuses.length - 1)];
    return new Response(JSON.stringify(status === 200 ? { id: "msg" } : { name: "x" }), { status });
  }) as typeof fetch;
  return calls;
}

const senders: Array<[string, (key: string) => Promise<unknown>]> = [
  ["contract code", (k) => sendContractSignatureCodeEmail({ recipientEmail: "a@example.invalid", code: "123456", organizationName: "Agencia", documentTitle: "Doc", versionLabel: "1" }, config, k)],
  ["caregiver signup", (k) => sendCaregiverSignupVerificationEmail("a@example.invalid", "tok", config, k)],
  ["caregiver already registered", (k) => sendCaregiverAlreadyRegisteredEmail("a@example.invalid", config, k)],
  ["wallet expiry", (k) => sendCaregiverCredentialExpiryEmail("a@example.invalid", "7", config, k)],
];

describe("R07-RESTO: contract and caregiver emails", () => {
  it.each(senders)("%s: time limit and the given Idempotency-Key on every request", async (_name, send) => {
    const calls = provider([200]);
    expect(await send("k/1")).toMatchObject({ status: "sent", outcome: "sent" });
    expect(calls).toHaveLength(1);
    expect(calls[0].key).toBe("k/1");
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
  });

  it.each(senders)("%s: an ambiguous answer is retried ONCE with the same key and body", async (_name, send) => {
    const calls = provider([500, 200]);
    expect(await send("k/2")).toMatchObject({ status: "sent" });
    expect(calls).toHaveLength(2);
    expect(calls[1].key).toBe(calls[0].key);
    expect(calls[1].body).toBe(calls[0].body);
  });

  it.each(senders)("%s: a definitive rejection is never retried", async (_name, send) => {
    const calls = provider([422]);
    expect(await send("k/3")).toMatchObject({ status: "failed", outcome: "rejected" });
    expect(calls).toHaveLength(1);
  });

  it("never more than two requests, even if the provider keeps failing", async () => {
    const calls = provider([503, 503, 503]);
    expect(await postResendEmailConfirmed({ from: "f", to: "t", subject: "s", html: "h" }, config, "k/4")).toMatchObject({ outcome: "ambiguous" });
    expect(calls).toHaveLength(2);
  });

  it("a provider that never answers is cut by the time limit (both attempts)", async () => {
    global.fetch = vi.fn((_u: unknown, init?: RequestInit) => new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    })) as typeof fetch;
    const started = Date.now();
    const r = await postResendEmailConfirmed({ from: "f", to: "t", subject: "s", html: "h" }, config, "k/5", { timeoutMs: 50 });
    expect(r.outcome).toBe("ambiguous");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("without an API key nothing is sent", async () => {
    const calls = provider([200]);
    expect(await sendContractSignatureCodeEmail({ recipientEmail: "a@example.invalid", code: "1", organizationName: "o", documentTitle: "d", versionLabel: "1" }, { ...config, apiKey: undefined }, "k"))
      .toMatchObject({ error: "EMAIL_NOT_CONFIGURED", outcome: "rejected" });
    expect(await sendCaregiverCredentialExpiryEmail("a@example.invalid", "7", { ...config, apiKey: undefined }, "k")).toMatchObject({ error: "EMAIL_NOT_CONFIGURED" });
    expect(calls).toHaveLength(0);
  });
});
