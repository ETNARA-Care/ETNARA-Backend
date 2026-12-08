import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AVAILABILITY_PERIODS, CARE_SETTINGS, EMPLOYMENT_TYPES, existingProfileCreateSchema, normalizeContactPhone,
  preferencesUpdateSchema, profileUpdateSchema,
} from "../src/modules/caregiverProfile/caregiverProfile.validation.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m194 = read("migrations/194_caregiver_profile_existing_preferences.sql");
const rollback = read("ops/194_caregiver_profile_existing_preferences.rollback.sql");
const routes = read("src/modules/caregiverProfile/caregiverProfile.routes.ts");
const service = read("src/modules/caregiverProfile/caregiverProfile.service.ts");
const fnBody = (name: string) => {
  const start = m194.indexOf(`FUNCTION public.${name}(`);
  return m194.slice(start, m194.indexOf("$$;", m194.indexOf("AS $$", start)));
};

const pr1Preferences = {
  preferredMunicipalities: ["Caguas"], opportunityAlerts: false, marketingOptIn: false, marketingConsentVersion: null,
  availability: [{ weekday: 1, start: "08:00", end: "16:00" }],
};

describe("194: interruptores y alcance", () => {
  it("P1: crea CAREGIVER_PROFILE_EXISTING apagado y exige que todo siga apagado al terminar", () => {
    expect(m194).toMatch(/'CAREGIVER_PROFILE_EXISTING', false/);
    expect(m194).toMatch(/platform_feature_switches s WHERE s\.enabled\) THEN\s+RAISE EXCEPTION/);
    expect(m194).not.toMatch(/UPDATE\s+(?:public\.)?platform_feature_switches\s+SET\s+enabled\s*=\s*true/i);
  });
  it("el alta desde una cuenta existente depende de SU interruptor, no del de registro público", () => {
    const body = fnBody("app_caregiver_profile_create_existing");
    expect(body).toMatch(/app_platform_feature_enabled\('CAREGIVER_PROFILE_EXISTING'\)/);
    expect(body).not.toMatch(/CAREGIVER_PROFILE_SIGNUP/);
  });
  it("nunca crea organizaciones, membresías, roles, usuarios ni cuidadores", () => {
    const body = fnBody("app_caregiver_profile_create_existing");
    for (const table of ["organizations", "organization_memberships", "user_roles", "organization_worker_memberships", "users", "workers"]) {
      expect(body).not.toMatch(new RegExp(`INSERT INTO public\\.${table}\\b`));
    }
    expect(body).toMatch(/NOT_A_CAREGIVER/);
    expect(body).toMatch(/ACCOUNT_CLOSURE_PENDING/);
    expect(body).toMatch(/PROFILE_EXISTS/);
  });
  it("no redefine funciones de migraciones anteriores", () => {
    const defined = [...m194.matchAll(/CREATE OR REPLACE FUNCTION (?:public\.)?(\w+)\(/g)].map((x) => x[1]).sort();
    expect(defined).toEqual(["app_caregiver_export_my_data", "app_caregiver_profile_create_existing", "app_caregiver_signup_purge", "app_text_set_valid"]);
  });
  it("el reverso exige confirmación y devuelve el catálogo de interruptores de la 193", () => {
    expect(rollback).toMatch(/BORRAR_PERFIL_194/);
    expect(rollback).toMatch(/'CAREGIVER_WALLET_VERIFICATION'\)\);/);
    expect(rollback).toMatch(/CHECK \(origin IN \('SELF_SIGNUP'\)\)/);
  });
});

describe("194: preferencias laborales (P3)", () => {
  it("listas cerradas aprobadas por Rafa", () => {
    expect([...CARE_SETTINGS]).toEqual(["DOMICILIO", "HOGAR_ENVEJECIENTES", "CENTRO_DIURNO"]);
    expect([...EMPLOYMENT_TYPES]).toEqual(["TIEMPO_COMPLETO", "TIEMPO_PARCIAL", "POR_TURNOS"]);
    expect([...AVAILABILITY_PERIODS]).toEqual(["DIURNA", "NOCTURNA", "FINES_DE_SEMANA"]);
    for (const v of [...CARE_SETTINGS, ...EMPLOYMENT_TYPES, ...AVAILABILITY_PERIODS]) expect(m194).toContain(`'${v}'`);
  });
  it("compatibles con el PR 1 (campos nuevos opcionales) y validadas", () => {
    expect(preferencesUpdateSchema.safeParse(pr1Preferences).success).toBe(true);
    expect(preferencesUpdateSchema.safeParse({ ...pr1Preferences, careSettings: ["DOMICILIO"], emergencyShifts: true, openToOpportunities: false }).success).toBe(true);
    expect(preferencesUpdateSchema.safeParse({ ...pr1Preferences, careSettings: ["HOSPITAL"] }).success).toBe(false);
    expect(preferencesUpdateSchema.safeParse({ ...pr1Preferences, availabilityPeriods: ["DIURNA", "DIURNA"] }).success).toBe(false);
    expect(preferencesUpdateSchema.safeParse({ ...pr1Preferences, eligibility: "eligible" }).success).toBe(false);
  });
  it("la base rechaza repetidos y valores fuera de lista", () => {
    expect(fnBody("app_text_set_valid")).toMatch(/count\(DISTINCT v\)/);
    expect(m194).toMatch(/caregiver_preferences_care_settings_check/);
  });
  it("ninguna función de elegibilidad las lee (comprobación final de la migración)", () => {
    expect(m194).toMatch(/a database function reads the new caregiver preferences/);
  });
});

describe("194: teléfono privado (P4)", () => {
  it("opcional, con formato y sin tocar users.phone", () => {
    expect(normalizeContactPhone("")).toBeNull();
    expect(normalizeContactPhone(" (787) 555-0101 ")).toBe("(787) 555-0101");
    expect(() => normalizeContactPhone("llámame")).toThrow();
    expect(() => normalizeContactPhone("123")).toThrow();
    expect(m194).not.toMatch(/ALTER TABLE (?:public\.)?users/);
    expect(m194).not.toMatch(/UNIQUE[^;]*contact_phone/);
  });
  it("el perfil acepta teléfono opcional y nulo", () => {
    const base = { displayName: "Ana Ficticia", residenceMunicipality: "Caguas", headlineRole: null, experienceBand: null, languages: [], bio: null };
    expect(profileUpdateSchema.safeParse(base).success).toBe(true);
    expect(profileUpdateSchema.safeParse({ ...base, contactPhone: null }).success).toBe(true);
    expect(profileUpdateSchema.safeParse({ ...base, contactPhone: "787-555-0101" }).success).toBe(true);
    expect(profileUpdateSchema.safeParse({ ...base, contactPhone: "correo@x.com" }).success).toBe(false);
  });
});

describe("194: exportación (P5)", () => {
  const body = fnBody("app_caregiver_export_my_data");
  it("excluye notas internas, personal de organizaciones, claves, hashes y contraseñas", () => {
    for (const excluded of ["org_notes", "verified_by_name", "verified_by_user_id", "actor_name", "storage_key", "sha256", "password_hash", "token_hash", "granted_by_user_id"]) {
      expect(body).not.toMatch(new RegExp(`\\b${excluded}\\b`));
    }
  });
  it("solo datos de la persona autenticada y auditada", () => {
    expect(body).toMatch(/app\.current_user_id/);
    expect(body).toMatch(/CAREGIVER_DATA_EXPORTED/);
  });
  it("la ruta descarga sin caché y con límite propio", () => {
    expect(routes).toMatch(/Content-Disposition", 'attachment/);
    expect(routes).toMatch(/TOO_MANY_EXPORTS/);
    expect(routes).toMatch(/\/me\/professional-profile\/export/);
  });
});

describe("194: alta desde cuenta existente", () => {
  it("solo municipio y versiones legales; nada de organización", () => {
    expect(existingProfileCreateSchema.safeParse({ residenceMunicipality: "Caguas", termsVersion: "v1", privacyVersion: "v1" }).success).toBe(true);
    expect(existingProfileCreateSchema.safeParse({ residenceMunicipality: "Caguas", termsVersion: "v1", privacyVersion: "v1", organizationId: "x" }).success).toBe(false);
  });
  it("interruptor apagado responde como ruta inexistente", () => {
    expect(routes).toMatch(/ExistingProfileDisabledError\) return void res\.status\(404\)\.json\(\{ error: "NOT_AVAILABLE" \}\)/);
    expect(service).toMatch(/withUserContext/);
  });
});
