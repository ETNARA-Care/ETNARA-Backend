import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const m184 = read("migrations/184_residential_activity_photos.sql");
const m116 = read("migrations/116_activity_photos_upload_view.sql");
const rollback = read("ops/184_residential_activity_photos.rollback.sql");
const routes = read("src/modules/activityPhotos/activityPhotos.routes.ts");
const manifest = JSON.parse(read("src/config/runtimePrivileges.generated.json")) as { functions: string[] };

describe("184: fotos de actividades en hogares con lo existente", () => {
  it("no cambia estructura ni datos", () => {
    expect(m184).not.toMatch(/ALTER TABLE|DROP TABLE|UPDATE\s+\w+\s+SET|DELETE FROM|INSERT INTO|CREATE POLICY/i);
  });
  it("hogares: residente asignado ahora a la autora y sesión abierta (182); el resto de la comprobación, idéntico a la 116", () => {
    expect(m184).toMatch(/IF NOT \(public\.app_residential_assignment_at_internal\(ev\.shift_id, ev\.owm, ev\.care_recipient_id, now\(\)\)\n\s+AND public\.app_residential_activity_gate_internal\(ev\.shift_id, ev\.owm, now\(\)\)\n\s+AND NOT public\.app_residential_session_closed_since_internal\(ev\.shift_id, ev\.owm, ev\.occurred_at\)\) THEN/);
    expect(m184).toMatch(/ELSIF public\.app_photo_shift_target\(ev\.shift_id, ev\.owm\) IS DISTINCT FROM ev\.care_recipient_id THEN/);
    for (const keep of ["NOT public.app_org_feature_enabled(v_org, 'ACTIVITY_PHOTOS')", "ce.created_at > now() - interval '12 hours'", "c.consent_type = 'PHOTO_CAPTURE' AND c.revoked_at IS NULL", "RAISE EXCEPTION 'PHOTO_ALREADY_ATTACHED'"]) {
      expect(m184).toContain(keep);
      expect(m116).toContain(keep);
    }
  });
  it("elegibilidad por residente: solo sí/no, con permiso para la aplicación; la de turno sigue igual", () => {
    expect(m184).toMatch(/RETURN EXISTS \(SELECT 1 FROM public\.consent_records c WHERE c\.organization_id = v_org AND c\.care_recipient_id = p_care_recipient_id/);
    expect(m184).toMatch(/GRANT EXECUTE ON FUNCTION public\.app_residential_photo_eligibility\(uuid, uuid\) TO app_runtime;/);
    expect(manifest.functions).toContain("app_residential_photo_eligibility");
    expect(routes).toMatch(/INVALID_CARE_RECIPIENT_ID/);
  });
  it("la reversión restaura exactamente la comprobación de la 116", () => {
    const st = m116.indexOf("CREATE OR REPLACE FUNCTION public.app_precheck_activity_photo");
    const en = m116.indexOf("GRANT EXECUTE ON FUNCTION public.app_precheck_activity_photo(uuid) TO app_runtime;");
    expect(rollback).toContain(m116.slice(st, en));
  });
});
