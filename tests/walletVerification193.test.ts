import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { walletAnnulSchema, walletVerifySchema, WALLET_REJECTION_REASONS } from "../src/modules/caregiverWallet/caregiverWallet.validation.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m193 = read("migrations/193_caregiver_wallet_org_verification.sql");
const rollback = read("ops/193_caregiver_wallet_org_verification.rollback.sql");
const eligibility = read("src/modules/eligibility/eligibility.service.ts");
const WALLET_VERIFICATION_NOTICE = /WALLET_VERIFICATION_NOTICE\s*=\s*\n?\s*"([^"]+)"/.exec(eligibility)?.[1] ?? "";
const assignments = read("src/modules/assignments/assignments.service.ts");
const verification = read("src/modules/verification/verification.service.ts");
const routes = read("src/modules/caregiverWallet/walletSharing.routes.ts");
const features = read("src/modules/platformOrganizations/platformOrganizationFeatures.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { tables: Record<string, string[]>; functions: string[] };
const fnBody = (name: string) => {
  const start = m193.indexOf(`FUNCTION public.${name}(`);
  return m193.slice(start, m193.indexOf("$$;", m193.indexOf("AS $$", start)));
};
const earlierFunctions = new Set(
  readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => /^\d+_.*\.sql$/.test(f) && Number(f.slice(0, 3)) < 193)
    .flatMap((f) => [...read(`migrations/${f}`).matchAll(/CREATE OR REPLACE FUNCTION (?:public\.)?(\w+)\(/g)].map((x) => x[1])),
);

describe("193: aislado, apagado y sin tocar lo existente", () => {
  it("no redefine ninguna función de migraciones anteriores", () => {
    const defined = [...m193.matchAll(/CREATE OR REPLACE FUNCTION (?:public\.)?(\w+)\(/g)].map((x) => x[1]);
    expect(defined.length).toBeGreaterThanOrEqual(16);
    expect(defined.filter((d) => earlierFunctions.has(d))).toEqual([]);
  });
  it("crea el interruptor apagado y comprueba al final que todo sigue apagado", () => {
    expect(m193).toMatch(/'CAREGIVER_WALLET_VERIFICATION',\s*false/);
    expect(m193).toMatch(/platform_feature_switches s WHERE s\.enabled[\s\S]{0,600}RAISE EXCEPTION/);
    expect(m193).not.toMatch(/UPDATE\s+(?:public\.)?platform_feature_switches\s+SET\s+enabled\s*=\s*true/i);
  });
  it("las tablas nuevas no dan privilegios directos a app_runtime (ni en la migración ni en el manifiesto)", () => {
    expect(m193).not.toMatch(/GRANT[^;]*ON (?:TABLE )?(?:public\.)?(caregiver_wallet_org_verifications|assignment_wallet_basis)/i);
    expect(manifest.tables.caregiver_wallet_org_verifications).toBeUndefined();
    expect(manifest.tables.assignment_wallet_basis).toBeUndefined();
  });
  it("solo las 10 funciones públicas están concedidas a app_runtime; las internas no", () => {
    const loop = m193.slice(m193.indexOf("FOREACH f IN ARRAY ARRAY["), m193.indexOf("] LOOP", m193.indexOf("FOREACH f IN ARRAY ARRAY[")));
    const granted = [...loop.matchAll(/'public\.(\w+)\(/g)].map((x) => x[1]).sort();
    for (const g of granted) expect(manifest.functions.includes(g)).toBe(true);
    expect(granted).toEqual([
      "app_wallet_assignment_basis_honored", "app_wallet_eligibility_basis", "app_wallet_my_verifications", "app_wallet_org_affected_assignments",
      "app_wallet_org_annul_verification", "app_wallet_org_pending_verifications", "app_wallet_org_verifications", "app_wallet_org_verify",
      "app_wallet_record_assignment_basis", "app_wallet_shift_basis_blocked",
    ]);
    for (const internal of ["app_wallet_verification_is_current", "app_wallet_verification_enabled_for", "app_wallet_invalidate_verifications", "app_wallet_org_actor_is_admin"]) {
      expect(manifest.functions.includes(internal)).toBe(false);
    }
  });
  it("todas las funciones son SECURITY DEFINER con search_path fijo", () => {
    const defs = m193.split(/CREATE OR REPLACE FUNCTION/).slice(1);
    for (const d of defs) {
      const head = d.slice(0, d.indexOf("$$"));
      expect(head).toMatch(/SECURITY DEFINER/);
      expect(head).toMatch(/SET search_path = pg_catalog, public/);
    }
  });
  it("el reverso exige confirmación explícita y restaura las listas de 192", () => {
    expect(rollback).toMatch(/BORRAR_VERIFICACIONES_193/);
    expect(rollback).toMatch(/platform_feature_switches_code_check/);
    expect(rollback).toMatch(/DROP TABLE IF EXISTS (?:public\.)?assignment_wallet_basis/);
  });
});

describe("193: reglas de negocio aprobadas (D1–D5)", () => {
  it("D1: la revocación no cancela asignaciones; solo fraude o impedimento legal bloquean lo existente", () => {
    expect(m193).toMatch(/blocks_existing[\s\S]{0,200}FRAUD_CONFIRMED[\s\S]{0,60}LEGAL_IMPEDIMENT/);
    expect(m193).not.toMatch(/UPDATE\s+(?:public\.)?assignments\s+SET/i);
    expect(m193).not.toMatch(/UPDATE\s+(?:public\.)?shifts\s+SET/i);
    expect(fnBody("app_wallet_assignment_basis_honored")).toMatch(/blocks_existing/);
    expect(fnBody("app_wallet_assignment_basis_honored")).toMatch(/snap_expires_at/);
    expect(m193).toMatch(/WALLET_VERIFICATION_ASSIGNMENTS_AFFECTED/);
  });
  it("D2: verificar exige persona autorizada, concesión DOCUMENT vigente y haber abierto esa versión", () => {
    const body = fnBody("app_wallet_org_verify");
    expect(body).toMatch(/WALLET_ORG_VIEWER_REQUIRED|app_wallet_org_viewer/);
    expect(body).toMatch(/DOCUMENT/);
    expect(body).toMatch(/ORG_DOWNLOADED/);
    expect(body).toMatch(/WALLET_VERIFICATION_DOCUMENT_NOT_OPENED/);
    expect(body).toMatch(/WALLET_VERIFICATION_CREDENTIAL_EXPIRED/);
  });
  it("D3: doble interruptor (plataforma + organización)", () => {
    const body = fnBody("app_wallet_verification_enabled_for");
    expect(body).toMatch(/CAREGIVER_WALLET_VERIFICATION/);
    expect(body).toMatch(/CAREGIVER_WALLET'/);
    expect(body).toMatch(/CARTERA_VERIFICACION/);
  });
  it("D4: independientes excluidos en base de datos, motor y API de Central", () => {
    expect(fnBody("app_wallet_verification_enabled_for")).toMatch(/INDEPENDENT_PROVIDER|app_org_is_independent/);
    expect(m193).toMatch(/FEATURE_NOT_AVAILABLE_FOR_MODALITY/);
    expect(features).toMatch(/INDEPENDENT_PROVIDER[\s\S]{0,200}WALLET_FEATURE_CODES|WALLET_FEATURE_CODES[\s\S]{0,300}INDEPENDENT_PROVIDER/);
    expect(eligibility).toMatch(/isIndependent|INDEPENDENT_PROVIDER/);
  });
  it("D5: cambios de credencial o archivo invalidan; la vigencia compara la copia guardada", () => {
    expect(m193).toMatch(/CREDENTIAL_CHANGED/);
    expect(m193).toMatch(/FILE_REPLACED/);
    const cur = fnBody("app_wallet_verification_is_current");
    for (const f of ["snap_issuing_entity_name", "snap_issued_at", "snap_expires_at", "snap_file_id"]) expect(cur).toContain(f);
  });
});

describe("193: verificación documental ≠ acreditación oficial", () => {
  it("el aviso lo dice explícitamente y el tipo es ORGANIZATION_DOCUMENT_REVIEW", () => {
    expect(WALLET_VERIFICATION_NOTICE).toMatch(/No es una acreditación profesional oficial/);
    expect(WALLET_VERIFICATION_NOTICE).toMatch(/ETNARA/);
    expect(m193).toMatch(/verification_kind[^,]*'ORGANIZATION_DOCUMENT_REVIEW'/);
  });
  it("la API no usa la palabra «acreditado/certificado» como estado", () => {
    expect(routes).not.toMatch(/accredited|certified|ACREDITAD/i);
  });
});

describe("193: el motor de elegibilidad solo cambia cuando la cartera cumple un requisito", () => {
  it("la cartera se consulta únicamente si el requisito sigue sin cumplirse", () => {
    expect(eligibility).toMatch(/!satisfied[\s\S]{0,400}loadWallet/);
    expect(eligibility).toMatch(/OK_WALLET_VERIFIED/);
    expect(eligibility).toMatch(/OK_ASSIGNMENT_WALLET_BASIS/);
  });
  it("las asignaciones guardan la base y el inicio del turno la usa", () => {
    expect(assignments).toMatch(/app_wallet_record_assignment_basis/);
    expect(verification).toMatch(/assignmentId:/);
  });
});

describe("193: validación de entrada", () => {
  it("aprobar no admite motivo; rechazar lo exige; notas ≤ 1000; sin campos extra", () => {
    expect(walletVerifySchema.safeParse({ decision: "approved" }).success).toBe(true);
    expect(walletVerifySchema.safeParse({ decision: "approved", rejectionReason: "ILLEGIBLE" }).success).toBe(false);
    expect(walletVerifySchema.safeParse({ decision: "rejected" }).success).toBe(false);
    expect(walletVerifySchema.safeParse({ decision: "rejected", rejectionReason: "EXPIRED" }).success).toBe(true);
    expect(walletVerifySchema.safeParse({ decision: "approved", notes: "x".repeat(1001) }).success).toBe(false);
    expect(walletVerifySchema.safeParse({ decision: "approved", verifiedAt: "2020-01-01" }).success).toBe(false);
    expect(walletVerifySchema.safeParse({ decision: "accredited" }).success).toBe(false);
  });
  it("motivos de rechazo cerrados y alineados con la base", () => {
    for (const r of WALLET_REJECTION_REASONS) expect(m193).toContain(`'${r}'`);
  });
  it("anular solo por fraude confirmado o impedimento legal", () => {
    expect(walletAnnulSchema.safeParse({ reason: "FRAUD_CONFIRMED" }).success).toBe(true);
    expect(walletAnnulSchema.safeParse({ reason: "LEGAL_IMPEDIMENT" }).success).toBe(true);
    expect(walletAnnulSchema.safeParse({ reason: "GRANT_REVOKED" }).success).toBe(false);
    expect(walletAnnulSchema.safeParse({}).success).toBe(false);
  });
});

describe("193: revisión del 7-dic (rendimiento, suplentes, avisos)", () => {
  const attendance = read("src/modules/residential/attendance.service.ts");
  const substitutions = read("src/modules/residential/residentAssignments.service.ts");
  it("el motor lee los interruptores en la consulta que ya hacía y no toca la cartera si están apagados", () => {
    expect(eligibility).toMatch(/app_org_is_independent[\s\S]{0,300}app_platform_feature_enabled\('CAREGIVER_WALLET_VERIFICATION'\)/);
    expect(eligibility).toMatch(/!satisfied && walletOn\)/);
  });
  it("las sustituciones de hogares guardan la base de la nueva asignación (D1)", () => {
    // 9-dic-2026: el registro va por recordWalletBasis (traduce una revocación concurrente a 409); la ejecución real la
    // prueba K4b de verifyCaregiverWalletVerification193.
    expect(substitutions).toMatch(/app_residential_substitute_shift[\s\S]{0,1500}recordWalletBasis\(/);
  });
  it("el freno de los ponches solo actúa con base guardada, solo en la entrada y no depende de los interruptores", () => {
    expect(attendance).toMatch(/input\.type === "in"[\s\S]{0,300}app_wallet_shift_basis_blocked/);
    const body = fnBody("app_wallet_shift_basis_blocked");
    expect(body).toMatch(/blocks_existing/);
    expect(body).toMatch(/snap_expires_at/);
    expect(body).not.toMatch(/enabled_for|feature_enabled/);
  });
  it("avisos administrativos: tipo propio para el bloqueo de lo existente y sin duplicados", () => {
    expect(m193).toMatch(/WALLET_VERIFICATION_EXISTING_BLOCKED/);
    expect((m193.match(/WHERE NOT EXISTS \(SELECT 1 FROM public\.notifications x/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(rollback).toMatch(/WALLET_VERIFICATION_EXISTING_BLOCKED/);
  });
});
