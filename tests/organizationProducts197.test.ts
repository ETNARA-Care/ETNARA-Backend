import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NETWORK_ONLY_ALLOWED, allowedWithoutCare, organizationIdFromPath } from "../src/middleware/productRules.js";

/**
 * 197 · ETNARA Network N0: permisos de producto independientes. Pruebas sin base de datos:
 *   · inventario de TODAS las rutas registradas en la app real (createApp): ninguna ruta de organización responde a
 *     una organización sin Care salvo la lista permitida, que tiene exactamente 3 entradas;
 *   · orden de las guardas, capas de defensa y textos de la migración y su reversión.
 * El verificador con PostgreSQL (scripts/verifyOrganizationProducts197.ts) prueba lo mismo por HTTP y en la base.
 */
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const mig = read("migrations/197_organization_products_care_network.sql");
const rollback = read("ops/197_organization_products_care_network.rollback.sql");
const app = read("src/app.ts");
const tenant = read("src/context/tenantContext.ts");
const ID = "11111111-2222-3333-4444-555555555555";
const ID2 = "66666666-7777-8888-9999-000000000000";

type Layer = { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } };
async function routeInventory(): Promise<string[]> {
  process.env.DATABASE_URL ??= "postgres://inventory:inventory@127.0.0.1:1/none";
  const { createApp } = await import("../src/app.js");
  const out: string[] = [];
  const walk = (stack: Layer[]) => { for (const l of stack) {
    if (l.route) for (const m of Object.keys(l.route.methods)) out.push(`${m.toUpperCase()} ${l.route.path}`);
    else if (l.handle?.stack) walk(l.handle.stack);
  } };
  walk((createApp() as unknown as { router: { stack: Layer[] } }).router.stack);
  return out;
}
const concrete = (path: string) => { let n = 0; return path.replace(/:[A-Za-z]+/g, () => (n++ === 0 ? ID : ID2)); };

describe("197: inventario de rutas para una organización sin Care", () => {
  it("toda ruta /organizations/:id/* está cerrada salvo equipo (3) y las de ETNARA Network (198)", async () => {
    const routes = await routeInventory();
    const org = routes.filter((r) => r.split(" ")[1].startsWith("/organizations/:"));
    expect(org.length).toBeGreaterThan(300);
    const open = org.filter((r) => { const [m, p] = r.split(" "); return allowedWithoutCare(concrete(p), m); });
    const network = open.filter((r) => r.split(" ")[1].startsWith("/organizations/:organizationId/network/"));
    expect(open.filter((r) => !network.includes(r)).sort()).toEqual([
      "GET /organizations/:organizationId/team",
      "POST /organizations/:organizationId/team/invitations",
      "POST /organizations/:organizationId/team/invitations/:invitationId/revoke",
    ]);
    // 198: TODAS las rutas registradas bajo /network quedan abiertas a Network sin Care (y ninguna más).
    const allNetwork = org.filter((r) => r.split(" ")[1].startsWith("/organizations/:organizationId/network/"));
    // 215 (N5C): + pausar, liberar e historial de decisiones (también sin Care).
    // 219: + la foto de perfil que la cuidadora autorizó en una solicitud activa (solo GET).
    expect(allNetwork.length).toBe(17);
    expect(network.sort()).toEqual(allNetwork.sort());
    for (const r of org) expect(organizationIdFromPath(concrete(r.split(" ")[1]))).toBe(ID);
  });
  it("las rutas fuera de /organizations no llevan organización en la ruta, salvo las de ETNARA Central", async () => {
    const routes = await routeInventory();
    const other = routes.filter((r) => !r.split(" ")[1].startsWith("/organizations/") && /:organizationId|:orgId/.test(r));
    for (const r of other) expect(r.split(" ")[1]).toMatch(/^\/platform\//);
  });
  it("la lista permitida no abre nada de Care: ni roles, ni mensajes, ni personal, ni variantes", () => {
    expect(NETWORK_ONLY_ALLOWED).toHaveLength(4);
    expect(allowedWithoutCare(`/organizations/${ID}/network/offers/../../workers`, "GET")).toBe(false);
    expect(allowedWithoutCare(`/organizations/${ID}/network/offers/${ID2}/applications/x`, "GET")).toBe(false);
    expect(allowedWithoutCare(`/organizations/${ID}/network/offers`, "DELETE")).toBe(false);
    const O = `/organizations/${ID}`;
    expect(allowedWithoutCare(`${O}/team`, "GET")).toBe(true);
    expect(allowedWithoutCare(`${O}/team/invitations`, "POST")).toBe(true);
    for (const [p, m] of [[`${O}/team/roles`, "POST"], [`${O}/team/message-handlers`, "POST"], [`${O}/team`, "POST"], [`${O}/team/invitations`, "GET"],
      [`${O}/workers`, "GET"], [`${O}/care-recipients`, "GET"], [`${O}/shifts`, "GET"], [`${O}/smartmatch/opportunities`, "GET"], [`${O}/team/../workers`, "GET"],
      [`${O}/team%2F..%2Fworkers`, "GET"], [`${O}/TEAM/ROLES`, "POST"], [`${O}/team/`, "DELETE"]] as const) {
      expect(allowedWithoutCare(p, m), `${m} ${p}`).toBe(false);
    }
    // Variantes que Express acepta (mayúsculas, barra final, segmentos codificados): se cierran. Reconocer de menos
    // solo puede cerrar una petición, nunca abrirla; la app usa siempre la forma exacta.
    expect(allowedWithoutCare(`/ORGANIZATIONS/${ID.toUpperCase()}/Team/`, "GET")).toBe(false);
    expect(allowedWithoutCare(`${O}/te%61m`, "GET")).toBe(false);
    expect(organizationIdFromPath("/me/notifications")).toBeNull();
    expect(organizationIdFromPath(`/platform/organizations/${ID}/products`)).toBeNull();
  });
});

describe("197: capas de defensa", () => {
  it("productGate corre antes que las demás guardas y que cualquier ruta", () => {
    const gates = ["productGate", "modalityGate", "residentialGate", "orgFeatureGate", "contractEnforcementGate", "authRoutes"];
    const pos = gates.map((g) => app.indexOf(`app.use(${g})`));
    expect(pos.every((p) => p > 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
  });
  it("withTenantContext exige Care por defecto en la misma consulta de la organización", () => {
    expect(tenant).toMatch(/const product = ctx\.product \?\? "CARE";/);
    expect(tenant).toMatch(/SELECT id, care_enabled, network_enabled FROM organizations/);
    expect(tenant).toMatch(/throw new ProductNotEnabledError\(/);
  });
  it("solo las comprobaciones de pertenencia comunes piden ANY (guardas, elegir organización, equipo)", () => {
    const files = ["src/middleware/modalityGate.ts", "src/middleware/orgFeatureGate.ts", "src/middleware/residentialGate.ts", "src/middleware/contractEnforcementGate.ts",
      "src/middleware/productGate.ts", "src/modules/organizationContext/organizationContext.service.ts", "src/modules/team/team.service.ts",
      "src/modules/network/network.service.ts", "src/modules/profilePhoto/profilePhoto.service.ts"];
    const all = (dir: string): string[] => {
      return readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? all(`${dir}/${e.name}`) : e.name.endsWith(".ts") ? [`${dir}/${e.name}`] : []);
    };
    const users = all("src").filter((f) => /product: "(ANY|NETWORK)"/.test(read(f)));
    expect(users.sort()).toEqual(files.sort());
    const team = read("src/modules/team/team.service.ts");
    expect((team.match(/product: "ANY"/g) ?? []).length).toBe(3); // listar, invitar y revocar; roles y mensajes exigen Care
    expect(team).toMatch(/if \(care\.rows\[0\]\?\.care !== true\) throw new TeamInvitationError\("ROLE_NOT_AVAILABLE"\)/);
  });
  it("ProductNotEnabledError hereda de MembershipNotActiveError: toda ruta existente responde 403 sin cambios", () => {
    expect(read("src/context/errors.ts")).toMatch(/class ProductNotEnabledError extends MembershipNotActiveError/);
  });
});

describe("197: migración y reversión", () => {
  it("las organizaciones actuales quedan igual: Care sí, Network no, sin tocar filas", () => {
    expect(mig).toMatch(/ADD COLUMN IF NOT EXISTS care_enabled boolean NOT NULL DEFAULT true;/);
    expect(mig).toMatch(/ADD COLUMN IF NOT EXISTS network_enabled boolean NOT NULL DEFAULT false;/);
    expect(mig).toMatch(/CHECK \(care_enabled OR network_enabled\)/);
    // Apagar Care con operaciones vivas se rechaza (turnos, cobertura, SmartMatch, hojas de horas, hogar, ponches).
    expect(mig).toMatch(/RAISE EXCEPTION 'CARE_HAS_ACTIVE_OPERATIONS'/);
    for (const t of ["public.shifts", "public.coverage_campaigns", "public.smartmatch_opportunities", "public.timesheets", "public.schedule_week_shifts", "'HOGAR_PONCHES'"]) expect(mig).toContain(t);
    expect(mig).not.toMatch(/UPDATE public\.organizations SET care_enabled = (true|false)/);
    expect(mig).toMatch(/existing organizations must keep Care and no Network/);
  });
  it("solo Central cambia productos, con motivo y auditoría que solo se añade", () => {
    expect(mig).toMatch(/IF NOT public\.app_is_superadmin\(\) OR v_actor IS NULL THEN/);
    expect(mig).toMatch(/RAISE EXCEPTION 'ORGANIZATION_PRODUCT_CHANGE_FORBIDDEN'/);
    expect(mig).toMatch(/ORGANIZATION_PRODUCT_EVENTS_APPEND_ONLY/);
    expect(mig).toMatch(/REVOKE ALL ON public\.organization_product_events FROM app_runtime;\nGRANT SELECT ON public\.organization_product_events TO app_runtime;/);
  });
  it("independiente siempre con Care y sin Network; sin Care solo administración", () => {
    expect(mig).toMatch(/NEW\.organization_type = 'INDEPENDENT_PROVIDER' AND \(NOT NEW\.care_enabled OR NEW\.network_enabled\)/);
    expect(mig).toMatch(/RAISE EXCEPTION 'NETWORK_ONLY_ADMIN_ROLE'/);
  });
  it("la reversión se niega si Central ya separó productos, salvo confirmación explícita", () => {
    expect(rollback).toMatch(/etnara\.rollback_197_confirm/);
    expect(rollback).toMatch(/DROP FUNCTION IF EXISTS public\.app_org_care_pending_operations\(uuid\);/);
    expect(rollback).toMatch(/DROP COLUMN IF EXISTS care_enabled;/);
    expect(rollback).toMatch(/DELETE FROM public\.schema_migrations WHERE filename = '197_organization_products_care_network\.sql';/);
  });
});
