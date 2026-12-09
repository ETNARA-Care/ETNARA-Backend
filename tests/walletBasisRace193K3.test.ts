// ESTAB-193-K3: la carrera asignación ↔ revocación de la cartera responde 409 WALLET_VERIFICATION_CHANGED, nunca 500.
// Determinista: el servicio lanza exactamente lo que lanza la base (WALLET_BASIS_INVALID, P0001/P0002) y se ejecuta la ruta real.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const state = vi.hoisted(() => ({ error: null as unknown }));
vi.mock("../src/config/db.js", () => ({ db: {}, pool: {} }));
vi.mock("../src/middleware/auth.js", () => ({
  requireAuth: (req: { auth?: unknown }, _res: unknown, next: () => void) => { req.auth = { userId: "11111111-1111-4111-8111-111111111111" }; next(); },
}));
vi.mock("../src/modules/assignments/assignments.service.js", async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return { ...orig, createAssignment: vi.fn(async () => { throw state.error; }) };
});

const { isWalletBasisChanged, WALLET_VERIFICATION_CHANGED_BODY } = await import("../src/modules/caregiverWallet/walletBasisRace.js");
const router = (await import("../src/modules/assignments/assignments.routes.js")).default as unknown as {
  stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...a: unknown[]) => unknown }> } }>;
};

const ORG = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const SHIFT = "7f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const MEMBER = "8f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const pg = (message: string, code: string) => Object.assign(new Error(message), { code });

async function postAssignment() {
  const layer = router.stack.find((l) => l.route?.path === "/organizations/:organizationId/shifts/:shiftId/assignments" && l.route.methods.post)!;
  const out = { status: 0, body: undefined as unknown };
  const res = { status(c: number) { out.status = c; return res; }, json(b: unknown) { out.body = b; return res; }, setHeader() { return res; } };
  const req = { params: { organizationId: ORG, shiftId: SHIFT }, body: { organizationWorkerMembershipId: MEMBER }, headers: {} };
  for (const h of layer.route!.stack) {
    let nextCalled = false;
    await h.handle(req, res, () => { nextCalled = true; });
    if (!nextCalled) break;
  }
  return out;
}

describe("ESTAB-193-K3: carrera asignación ↔ revocación", () => {
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });

  it("reconoce solo el código exacto que lanza la base", () => {
    expect(isWalletBasisChanged(pg("WALLET_BASIS_INVALID", "P0001"))).toBe(true);
    expect(isWalletBasisChanged(pg("WALLET_BASIS_INVALID", "P0002"))).toBe(true);
    expect(isWalletBasisChanged(pg("WALLET_BASIS_INVALID_X", "P0001"))).toBe(false);
    expect(isWalletBasisChanged(pg("WALLET_BASIS_INVALID", "23505"))).toBe(false);
    expect(isWalletBasisChanged(new Error("WALLET_BASIS_INVALID"))).toBe(false);
    expect(isWalletBasisChanged(null)).toBe(false);
  });

  it("POST asignación: la base rechaza la base de la cartera → 409 WALLET_VERIFICATION_CHANGED", async () => {
    state.error = pg("WALLET_BASIS_INVALID", "P0001");
    expect(await postAssignment()).toEqual({ status: 409, body: WALLET_VERIFICATION_CHANGED_BODY });
  });

  it("un fallo de verdad sigue siendo 500 y queda registrado con nombre y código, sin datos", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.error = pg("something else", "XX000");
    expect(await postAssignment()).toEqual({ status: 500, body: { error: "INTERNAL_ERROR" } });
    expect(spy).toHaveBeenCalledWith("Unexpected assignment operation failure", { operation: "createAssignment", name: "Error", databaseCode: "XX000" });
  });

  it("sustituciones de hogares usan la misma regla", () => {
    const src = readFileSync("src/modules/residential/residentAssignments.routes.ts", "utf8");
    expect(src).toMatch(/if \(isWalletBasisChanged\(error\)\) return void res\.status\(409\)\.json\(WALLET_VERIFICATION_CHANGED_BODY\);/);
  });
});
