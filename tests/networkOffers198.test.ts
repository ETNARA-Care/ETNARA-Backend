// 198 · ETNARA Network N1: comprobaciones estáticas (el comportamiento lo prueba scripts/verifyNetworkOffers198.ts).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
process.env.DATABASE_URL ??= "postgres://unit:unit@127.0.0.1:1/none";
const { toNetworkError } = await import("../src/modules/network/network.service.js");

const mig = readFileSync("migrations/198_network_job_offers.sql", "utf8");
const rollback = readFileSync("ops/198_network_job_offers.rollback.sql", "utf8");
const routes = readFileSync("src/modules/network/network.routes.ts", "utf8");

describe("198: migración", () => {
  it("app_runtime sin acceso directo a las tablas; todo por funciones; Network empieza vacío y SHIFT_BOARD apagado", () => {
    expect(mig).toMatch(/REVOKE ALL ON public\.%I FROM app_runtime/);
    expect(mig).toMatch(/FORCE ROW LEVEL SECURITY/);
    expect(mig).toMatch(/198 final check: SHIFT_BOARD must stay off/);
    expect(mig).toMatch(/198 final check: Network starts empty/);
    expect(mig).not.toMatch(/UPDATE public\.platform_feature_switches/);
  });
  it("sin sobreasignación: seleccionar bloquea la oferta y cuenta plazas; una solicitud por persona y oferta", () => {
    expect(mig).toMatch(/SELECT \* INTO o FROM public\.network_offers WHERE id = a\.offer_id FOR UPDATE;/);
    expect(mig).toMatch(/IF public\.app_network_seats_taken\(o\.id\) >= o\.seats THEN RAISE EXCEPTION 'NETWORK_OFFER_FULL'/);
    expect(mig).toMatch(/UNIQUE \(offer_id, worker_id\)/);
    expect(mig).toMatch(/LEAST\(now\(\) \+ interval '48 hours', o\.starts_at\)/);
  });
  it("credenciales: consentimiento publicado, nunca Ley 300 ni antecedentes, sin archivos ni accesos 192", () => {
    expect(mig).toMatch(/app_caregiver_approved_legal_url\('NETWORK_APPLICATIONS'\) IS NULL/);
    expect((mig.match(/NOT IN \('LEY_300', 'BACKGROUND_CHECK'\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(mig).not.toMatch(/INSERT INTO public\.caregiver_wallet_grants/);
    expect(mig).not.toMatch(/smartmatch_/i);
  });
  it("la membresía se crea solo al confirmar la contratación y con el consentimiento expreso de la cuidadora", () => {
    const fn = (name: string) => mig.slice(mig.indexOf(`FUNCTION public.${name}(`), mig.indexOf("END $$;", mig.indexOf(`FUNCTION public.${name}(`)));
    expect(fn("app_network_cg_respond")).not.toMatch(/INSERT INTO public\.(organization_memberships|user_roles|organization_worker_memberships)/);
    expect(fn("app_network_cg_respond")).toMatch(/NETWORK_JOIN_REQUIRED/);
    const hire = fn("app_network_org_confirm_hire");
    expect(hire).toMatch(/IF NOT a\.join_consent THEN RAISE EXCEPTION 'NETWORK_JOIN_CONSENT_REQUIRED'/);
    expect(hire.indexOf("NETWORK_JOIN_CONSENT_REQUIRED")).toBeLessThan(hire.indexOf("INSERT INTO public.organization_memberships"));
    expect(mig).toMatch(/CHECK \(join_consent = \(join_consented_at IS NOT NULL\)\)/);
  });
  it("sin pagos ni Fase 2", () => {
    const code = mig.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/stripe|subscription|commission|comisi[oó]n|plus|payment|precio/i);
  });
  it("reversión con confirmación y vuelta del CHECK de documentos legales", () => {
    expect(rollback).toMatch(/etnara\.rollback_198_confirm/);
    expect(rollback).toMatch(/CHECK \(document_kind IN \('TERMS', 'PRIVACY', 'MARKETING', 'WALLET_SHARING'\)\)/);
    expect(rollback).toMatch(/DELETE FROM public\.schema_migrations WHERE filename = '198_network_job_offers\.sql';/);
  });
});

describe("198: rutas", () => {
  it("los reportes de ofertas usan «flags»: ninguna ruta de Network parece una exportación", () => {
    expect(routes).not.toMatch(/\/reports?\b/);
    expect(routes).toMatch(/"\/me\/network\/offers\/:offerId\/flags"/);
    expect(readFileSync("scripts/verifyExportReportSecurity.ts", "utf8")).toMatch(/ALLOWED_PLATFORM_EXPORT_FILES = new Set<string>\(\[\s*\/\/ Future aggregate-only platform exporters must be explicitly allowlisted\s*\/\/ here after security review\. Keep empty by default\.\s*\]\)/);
  });
  it("cuidadora y organización cortan con SHIFT_BOARD apagado; la organización entra con product NETWORK", () => {
    const enabledRoutes = routes.match(/requireAuth, enabled, route\(/g) ?? [];
    // 215 (N5C): + 3 rutas de la organización (pausar, liberar, historial), también tras SHIFT_BOARD.
    expect(enabledRoutes.length).toBe(10 + 16);
    expect(readFileSync("src/modules/network/network.service.ts", "utf8")).toMatch(/withTenantContext\(\{ userId, organizationId, product: "NETWORK" \}/);
  });
  it("traduce solo códigos conocidos; nunca el texto de PostgreSQL", () => {
    expect(toNetworkError(Object.assign(new Error("NETWORK_OFFER_FULL"), { code: "P0001" }))?.status).toBe(409);
    expect(toNetworkError(Object.assign(new Error("NETWORK_TEXT_NOT_ALLOWED"), { code: "P0001", detail: "PHONE" }))?.detail).toBe("PHONE");
    expect(toNetworkError(Object.assign(new Error("NETWORK_TEXT_NOT_ALLOWED"), { code: "P0001", detail: "x y z" }))?.detail).toBeUndefined();
    expect(toNetworkError(Object.assign(new Error("duplicate key"), { code: "23505" }))).toBeNull();
    expect(toNetworkError(Object.assign(new Error("bad"), { code: "23514" }))?.code).toBe("INVALID_PAYLOAD");
  });
});
