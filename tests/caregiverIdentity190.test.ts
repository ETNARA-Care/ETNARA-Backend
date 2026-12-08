import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  availabilitySlotSchema, experienceSchema, isSafeDisplayName, isSafePlaceName, isSafeProfileText, preferencesUpdateSchema,
  profileUpdateSchema, signupCompleteSchema, signupRequestSchema,
} from "../src/modules/caregiverProfile/caregiverProfile.validation.js";
import { PUERTO_RICO_MUNICIPALITIES } from "../src/modules/smartmatch/smartmatch.municipalities.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m190 = read("migrations/190_caregiver_professional_profile_identity.sql");
const rollback = read("ops/190_caregiver_professional_profile_identity.rollback.sql");
const routes = read("src/modules/caregiverProfile/caregiverProfile.routes.ts");
const profileService = read("src/modules/caregiverProfile/caregiverProfile.service.ts");
const signupService = read("src/modules/caregiverProfile/caregiverSignup.service.ts");
const app = read("src/app.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { tables: Record<string, string[]>; functions: string[] };

describe("190: la migración no toca nada existente", () => {
  it("solo crea objetos nuevos: ningún ALTER/DROP de tablas existentes ni políticas sobre tablas existentes", () => {
    expect(m190).not.toMatch(/ALTER TABLE (users|workers|organizations|organization_memberships|user_roles|credentials|documents|smartmatch_\w+|platform_modalities)\b/i);
    expect(m190).not.toMatch(/DROP TABLE/i);
    const policyTables = [...m190.matchAll(/CREATE POLICY \w+ ON (\w+)/g)].map((x) => x[1]);
    expect(new Set(policyTables)).toEqual(new Set(["worker_professional_profiles", "worker_experience_entries", "caregiver_preferences", "caregiver_availability_slots"]));
  });
  it("users y workers solo reciben INSERT, y solo dentro de app_caregiver_signup_complete; nunca organizaciones, membresías ni roles", () => {
    const inserts = [...m190.matchAll(/INSERT INTO (?:public\.)?(\w+)/g)].map((x) => x[1]);
    expect(inserts).not.toContain("organizations");
    expect(inserts).not.toContain("organization_memberships");
    expect(inserts).not.toContain("user_roles");
    expect(inserts).not.toContain("organization_worker_memberships");
    const complete = m190.slice(m190.indexOf("FUNCTION public.app_caregiver_signup_complete"), m190.indexOf("REVOKE ALL ON FUNCTION public.app_caregiver_signup_complete"));
    expect(complete).toMatch(/INSERT INTO public\.users \(email, password_hash, status\)/);
    expect(complete).toMatch(/INSERT INTO public\.workers \(user_id, display_name\)/);
    expect(m190.match(/INSERT INTO public\.users/g)?.length).toBe(1);
    expect(m190.match(/INSERT INTO public\.workers/g)?.length).toBe(1);
  });
  it("interruptores apagados por defecto y sin permisos de tabla para app_runtime", () => {
    expect(m190).toMatch(/\('CAREGIVER_PROFILE_SIGNUP', false,/);
    expect(m190).toMatch(/\('SHIFT_BOARD', false,/);
    for (const t of ["platform_feature_switches", "caregiver_signup_requests", "caregiver_legal_document_versions"]) {
      expect(m190).toContain(`REVOKE ALL ON ${t} FROM app_runtime;`);
      expect(m190).not.toMatch(new RegExp(`GRANT [A-Z, ()_a-z]+ ON ${t} TO app_runtime`));
    }
  });
  it("versiones legales sembradas SIN aprobación; el alta exige términos y privacidad vigentes y aprobados", () => {
    expect(m190).toMatch(/\('TERMS', '2026-12-borrador', true, false\)/);
    expect(m190).toMatch(/\('PRIVACY', '2026-12-borrador', true, false\)/);
    expect(m190).toMatch(/app_caregiver_approved_legal_version\('TERMS'\) IS NULL/);
    expect(m190).toMatch(/p_terms_version IS DISTINCT FROM public\.app_caregiver_approved_legal_version\('TERMS'\)/);
    expect(m190).toMatch(/p_privacy_version IS DISTINCT FROM public\.app_caregiver_approved_legal_version\('PRIVACY'\)/);
  });
  it("límites seguros ante concurrencia: bloqueo de la fila del perfil antes de contar, y CHECK atómico para municipios", () => {
    expect(m190).toMatch(/PERFORM 1 FROM public\.worker_professional_profiles AS p WHERE p\.worker_id = NEW\.worker_id FOR UPDATE;/);
    expect(m190).toMatch(/v_limit := 20;/);
    expect(m190).toMatch(/v_limit := 14;/);
    expect(m190).toMatch(/cardinality\(p_values\) <= 10/);
    expect(profileService).toMatch(/FOR UPDATE/);
  });
  it("no da acceso a metadatos de credenciales (decisión legal pendiente para el PR 3)", () => {
    expect(m190).not.toMatch(/\bcredentials\b|\bdocuments\b|\bcredential_types\b/);
  });
  it("la reversión se niega con perfiles creados salvo confirmación expresa y desregistra la 190", () => {
    expect(rollback).toMatch(/etnara\.rollback_190_confirm/);
    expect(rollback).toMatch(/RAISE EXCEPTION '190 rollback refused/);
    expect(rollback).toMatch(/DELETE FROM schema_migrations WHERE filename = '190_caregiver_professional_profile_identity\.sql'/);
    expect(rollback).not.toMatch(/DROP TABLE IF EXISTS (users|workers)\b|DELETE FROM (users|workers)\b/);
  });
  it("la lista de municipios de la base es la misma que la del código (78)", () => {
    const fn = m190.slice(m190.indexOf("FUNCTION public.app_pr_municipality_valid"), m190.indexOf("REVOKE ALL ON FUNCTION public.app_pr_municipality_valid"));
    const sqlList = [...fn.matchAll(/'([^']+)'/g)].map((x) => x[1]);
    expect(sqlList).toEqual([...PUERTO_RICO_MUNICIPALITIES]);
    expect(sqlList).toHaveLength(78);
  });
});

describe("190: rutas y servicios", () => {
  it("las rutas están registradas y /me/* usan withUserContext, nunca un contexto de organización o de plataforma", () => {
    expect(app).toContain("app.use(caregiverProfileRoutes);");
    expect(profileService).toContain("withUserContext(userId");
    expect(profileService).not.toMatch(/withTenantContext|withPlatformContext|withNewMembershipContext/);
    expect(signupService).not.toMatch(/withTenantContext|withPlatformContext|withNewMembershipContext/);
  });
  it("el interruptor gobierna solo las rutas de registro; /me/* no lo consultan (apagarlo no corta el acceso de quien ya se registró)", () => {
    const meSection = routes.slice(routes.indexOf('router.get("/me/professional-profile"'));
    expect(meSection).not.toMatch(/isSignupEnabled/);
    for (const r of ['"/caregiver-signup/legal-versions"', '"/caregiver-signup/request"', '"/caregiver-signup/complete"']) {
      const block = routes.slice(routes.indexOf(r), routes.indexOf("router.", routes.indexOf(r) + 10));
      expect(block).toMatch(/isSignupEnabled\(\)/);
    }
  });
  it("la solicitud responde antes de cualquier trabajo con la base, Turnstile o el correo", () => {
    const block = routes.slice(routes.indexOf('router.post("/caregiver-signup/request"'), routes.indexOf('router.post("/caregiver-signup/complete"'));
    const respond = block.indexOf('res.status(200).json({ ok: true })');
    expect(respond).toBeGreaterThan(0);
    expect(block.indexOf("processSignupRequest")).toBeGreaterThan(respond);
    expect(block).toMatch(/setImmediate/);
    expect(block).toMatch(/signupConfigured\(\)/);
  });
  it("Turnstile obligatorio: sin llave o sin respuesta válida, no hay solicitud", () => {
    expect(signupService).toMatch(/verifyTurnstile\(env\.TURNSTILE_SECRET_KEY, turnstileToken, ip\)/);
    expect(signupService).toMatch(/if \(!human\) \{/);
    expect(signupService).toMatch(/return Boolean\(env\.TURNSTILE_SECRET_KEY && env\.CAREGIVER_SIGNUP_HMAC_SECRET\);/);
  });
  it("ningún registro de errores incluye correo, token ni dirección de red", () => {
    for (const src of [routes, signupService, profileService]) {
      for (const m of src.matchAll(/console\.(?:log|warn|error|info)\(([^;]*)\);/g)) {
        const args = m[1].replace(/"[^"]*"|'[^']*'/g, '""'); // los textos fijos no son datos
        expect(args).not.toMatch(/\bemail\b|rawToken|tokenHash|\bip\b|req\.ip|password|\btoken\b/);
      }
    }
  });
  it("el manifiesto de privilegios incluye las tablas y funciones nuevas con los permisos exactos", () => {
    expect(manifest.tables.worker_professional_profiles).toEqual(["SELECT", "UPDATE"]);
    expect(manifest.tables.caregiver_preferences).toEqual(["SELECT", "UPDATE"]);
    expect(manifest.tables.caregiver_availability_slots).toEqual(["DELETE", "INSERT", "SELECT"]);
    expect(manifest.tables.worker_experience_entries).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    for (const f of ["app_caregiver_signup_request", "app_caregiver_signup_complete", "app_platform_feature_enabled", "app_caregiver_approved_legal_version", "app_profile_owner_worker_id"]) {
      expect(manifest.functions).toContain(f);
    }
    expect(manifest.tables.caregiver_signup_requests).toBeUndefined();
    expect(manifest.tables.platform_feature_switches).toBeUndefined();
  });
});

describe("190: validación en el servidor", () => {
  const V = "2026-12-borrador";
  it("solicitud: correo normalizado; campo trampa admitido para descartarlo en silencio", () => {
    expect(signupRequestSchema.parse({ email: "  Ana@Example.COM " }).email).toBe("ana@example.com");
    expect(signupRequestSchema.safeParse({ email: "no-es-correo" }).success).toBe(false);
  });
  it("alta: token de 64 hex, contraseña de 12+, nombre seguro, municipio válido y versiones con formato", () => {
    const ok = { token: "a".repeat(64), password: "x".repeat(12), displayName: "María Pérez-López", residenceMunicipality: "Bayamón", termsVersion: V, privacyVersion: V };
    expect(signupCompleteSchema.safeParse(ok).success).toBe(true);
    expect(signupCompleteSchema.safeParse({ ...ok, token: "z".repeat(64) }).success).toBe(false);
    expect(signupCompleteSchema.safeParse({ ...ok, password: "corta" }).success).toBe(false);
    expect(signupCompleteSchema.safeParse({ ...ok, residenceMunicipality: "Orlando" }).success).toBe(false);
    expect(signupCompleteSchema.safeParse({ ...ok, termsVersion: "v1; DROP TABLE users" }).success).toBe(false);
  });
  it("textos de perfil: sin teléfonos, correos, enlaces ni datos de salud de terceros", () => {
    expect(isSafeProfileText("Cuidadora con experiencia en turnos de noche.")).toBe(true);
    for (const bad of ["Llámame 787-555-1234", "ana@correo.com", "www.misitio.com", "Cuidé a un paciente con Alzheimer", "<script>"]) {
      expect(isSafeProfileText(bad)).toBe(false);
    }
    expect(isSafeDisplayName("Ana")).toBe(true);
    expect(isSafeDisplayName("Ana 2")).toBe(false);
    expect(isSafePlaceName("Hogar San José (Ponce)")).toBe(true);
    expect(isSafePlaceName("Tel 7875551234")).toBe(false);
  });
  it("perfil: cargo de lista cerrada, idiomas sin repetir, campos desconocidos rechazados", () => {
    const ok = { displayName: "Ana", residenceMunicipality: "Ponce", headlineRole: "Acompañante", experienceBand: "1_A_3", languages: ["es"], bio: "" };
    expect(profileUpdateSchema.parse(ok).bio).toBeNull();
    expect(profileUpdateSchema.safeParse({ ...ok, headlineRole: "Enfermera" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ ...ok, languages: ["es", "es"] }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ ...ok, origin: "OTRO" }).success).toBe(false);
  });
  it("experiencia: años no futuros y ordenados; siempre autodeclarada (no se acepta el campo)", () => {
    const ok = { settingType: "AGENCIA", roleLabel: "Cuidador/a", placeName: null, startYear: 2015, endYear: 2020 };
    expect(experienceSchema.safeParse(ok).success).toBe(true);
    expect(experienceSchema.safeParse({ ...ok, endYear: 2010 }).success).toBe(false);
    expect(experienceSchema.safeParse({ ...ok, startYear: new Date().getUTCFullYear() + 1, endYear: null }).success).toBe(false);
    expect(experienceSchema.safeParse({ ...ok, selfDeclared: false }).success).toBe(false);
  });
  it("preferencias: máximo 10 municipios distintos, 21 franjas (desde la 195) sin repetir inicio y franjas no vacías", () => {
    const ok = { preferredMunicipalities: ["Ponce"], opportunityAlerts: false, marketingOptIn: false, marketingConsentVersion: null, availability: [{ weekday: 1, start: "19:00", end: "07:00" }] };
    expect(preferencesUpdateSchema.safeParse(ok).success).toBe(true);
    expect(preferencesUpdateSchema.safeParse({ ...ok, preferredMunicipalities: PUERTO_RICO_MUNICIPALITIES.slice(0, 11) }).success).toBe(false);
    expect(preferencesUpdateSchema.safeParse({ ...ok, preferredMunicipalities: ["Ponce", "Ponce"] }).success).toBe(false);
    const slots = (n: number) => Array.from({ length: n }, (_, i) => ({ weekday: i % 7, start: `${String(i).padStart(2, "0")}:00`, end: "23:30" }));
    expect(preferencesUpdateSchema.safeParse({ ...ok, availability: slots(21) }).success).toBe(true);
    expect(preferencesUpdateSchema.safeParse({ ...ok, availability: slots(22) }).success).toBe(false);
    expect(preferencesUpdateSchema.safeParse({ ...ok, availability: [{ weekday: 1, start: "08:00", end: "09:00" }, { weekday: 1, start: "08:00", end: "10:00" }] }).success).toBe(false);
    expect(availabilitySlotSchema.safeParse({ weekday: 1, start: "08:00", end: "08:00" }).success).toBe(false);
  });
});
