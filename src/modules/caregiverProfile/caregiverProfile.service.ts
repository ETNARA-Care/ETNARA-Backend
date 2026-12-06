import { sql, type Transaction } from "kysely";
import type { Database } from "../../config/db.js";
import { withUserContext } from "../../context/tenantContext.js";
import type { z } from "zod";
import type { experienceSchema, preferencesUpdateSchema, profileUpdateSchema } from "./caregiverProfile.validation.js";

/**
 * ETNARA Perfil Profesional · PR 1 (migración 190): perfil, experiencia autodeclarada y preferencias del propio
 * cuidador. Siempre withUserContext (solo la persona, nunca una organización); la RLS de las tablas nuevas permite
 * únicamente al dueño. Disponible para quien tiene perfil profesional aunque el autorregistro esté apagado.
 */

export class ProfessionalProfileNotFoundError extends Error { constructor() { super("PROFESSIONAL_PROFILE_NOT_FOUND"); this.name = "ProfessionalProfileNotFoundError"; } }
export class ExperienceNotFoundError extends Error { constructor() { super("EXPERIENCE_NOT_FOUND"); this.name = "ExperienceNotFoundError"; } }
export class ProfileLimitReachedError extends Error { constructor() { super("PROFILE_LIMIT_REACHED"); this.name = "ProfileLimitReachedError"; } }
export class MarketingVersionMismatchError extends Error { constructor() { super("LEGAL_VERSION_MISMATCH"); this.name = "MarketingVersionMismatchError"; } }

type Trx = Transaction<Database>;

/** Bloquea y devuelve el perfil del cuidador autenticado; sin perfil profesional, 404. */
async function lockOwnProfile(trx: Trx): Promise<string> {
  const r = await sql<{ worker_id: string }>`
    SELECT worker_id FROM worker_professional_profiles
    WHERE worker_id = public.app_profile_owner_worker_id()
    FOR UPDATE`.execute(trx);
  const id = r.rows[0]?.worker_id;
  if (!id) throw new ProfessionalProfileNotFoundError();
  return id;
}

async function ownProfileId(trx: Trx): Promise<string> {
  const r = await sql<{ worker_id: string }>`
    SELECT worker_id FROM worker_professional_profiles WHERE worker_id = public.app_profile_owner_worker_id()`.execute(trx);
  const id = r.rows[0]?.worker_id;
  if (!id) throw new ProfessionalProfileNotFoundError();
  return id;
}

function mapDbError(error: unknown): never {
  const message = (error as { message?: string })?.message ?? "";
  if (message.includes("PROFILE_LIMIT_REACHED")) throw new ProfileLimitReachedError();
  if (message.includes("LEGAL_VERSION_MISMATCH")) throw new MarketingVersionMismatchError();
  if (message.includes("PROFESSIONAL_PROFILE_REQUIRED")) throw new ProfessionalProfileNotFoundError();
  throw error;
}

interface ProfileRow {
  display_name: string | null; residence_municipality: string; headline_role: string | null; experience_band: string | null;
  languages: string[]; bio: string | null; origin: string; terms_version: string; privacy_version: string;
  created_at: Date; updated_at: Date;
}

async function readProfile(trx: Trx) {
  const r = await sql<ProfileRow>`
    SELECT w.display_name, p.residence_municipality, p.headline_role, p.experience_band, p.languages, p.bio, p.origin,
           p.terms_version, p.privacy_version, p.created_at, p.updated_at
    FROM worker_professional_profiles p
    JOIN workers w ON w.id = p.worker_id
    WHERE p.worker_id = public.app_profile_owner_worker_id()`.execute(trx);
  const row = r.rows[0];
  if (!row) throw new ProfessionalProfileNotFoundError();
  return {
    displayName: row.display_name, residenceMunicipality: row.residence_municipality, headlineRole: row.headline_role,
    experienceBand: row.experience_band, languages: row.languages, bio: row.bio, origin: row.origin,
    termsVersion: row.terms_version, privacyVersion: row.privacy_version,
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function getOwnProfile(userId: string) {
  return withUserContext(userId, (trx) => readProfile(trx));
}

export async function updateOwnProfile(userId: string, input: z.infer<typeof profileUpdateSchema>) {
  return withUserContext(userId, async (trx) => {
    const workerId = await lockOwnProfile(trx);
    await sql`
      UPDATE worker_professional_profiles SET
        residence_municipality = ${input.residenceMunicipality}, headline_role = ${input.headlineRole},
        experience_band = ${input.experienceBand}, languages = ${input.languages}::text[], bio = ${input.bio}, updated_at = now()
      WHERE worker_id = ${workerId}`.execute(trx);
    // Nombre visible: política existente workers_self_or_manager_update (la persona sobre su propio perfil).
    await sql`UPDATE workers SET display_name = ${input.displayName.trim()}, updated_at = now() WHERE id = ${workerId}`.execute(trx);
    return readProfile(trx);
  });
}

interface ExperienceRow { id: string; setting_type: string; role_label: string; place_name: string | null; start_year: number; end_year: number | null; created_at: Date; updated_at: Date }
const mapExperience = (r: ExperienceRow) => ({
  id: r.id, settingType: r.setting_type, roleLabel: r.role_label, placeName: r.place_name, startYear: r.start_year,
  endYear: r.end_year, selfDeclared: true as const, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
});
const EXPERIENCE_COLUMNS = sql`id, setting_type, role_label, place_name, start_year, end_year, created_at, updated_at`;

export async function listOwnExperience(userId: string) {
  return withUserContext(userId, async (trx) => {
    const workerId = await ownProfileId(trx);
    const r = await sql<ExperienceRow>`
      SELECT ${EXPERIENCE_COLUMNS} FROM worker_experience_entries
      WHERE worker_id = ${workerId} ORDER BY start_year DESC, created_at DESC`.execute(trx);
    return r.rows.map(mapExperience);
  });
}

export async function createOwnExperience(userId: string, input: z.infer<typeof experienceSchema>) {
  return withUserContext(userId, async (trx) => {
    const workerId = await lockOwnProfile(trx);
    try {
      const r = await sql<ExperienceRow>`
        INSERT INTO worker_experience_entries (worker_id, setting_type, role_label, place_name, start_year, end_year)
        VALUES (${workerId}, ${input.settingType}, ${input.roleLabel}, ${input.placeName}, ${input.startYear}, ${input.endYear})
        RETURNING ${EXPERIENCE_COLUMNS}`.execute(trx);
      return mapExperience(r.rows[0]);
    } catch (error) { mapDbError(error); }
  });
}

export async function updateOwnExperience(userId: string, id: string, input: z.infer<typeof experienceSchema>) {
  return withUserContext(userId, async (trx) => {
    const workerId = await ownProfileId(trx);
    const r = await sql<ExperienceRow>`
      UPDATE worker_experience_entries SET setting_type = ${input.settingType}, role_label = ${input.roleLabel},
        place_name = ${input.placeName}, start_year = ${input.startYear}, end_year = ${input.endYear}, updated_at = now()
      WHERE id = ${id} AND worker_id = ${workerId}
      RETURNING ${EXPERIENCE_COLUMNS}`.execute(trx);
    if (!r.rows[0]) throw new ExperienceNotFoundError();
    return mapExperience(r.rows[0]);
  });
}

export async function deleteOwnExperience(userId: string, id: string) {
  return withUserContext(userId, async (trx) => {
    const workerId = await ownProfileId(trx);
    const r = await sql`DELETE FROM worker_experience_entries WHERE id = ${id} AND worker_id = ${workerId}`.execute(trx);
    if (Number(r.numAffectedRows ?? 0) !== 1) throw new ExperienceNotFoundError();
  });
}

interface PreferencesRow {
  preferred_municipalities: string[]; opportunity_alerts: boolean; marketing_opt_in: boolean;
  marketing_consent_version: string | null; marketing_consent_at: Date | null; marketing_withdrawn_at: Date | null;
}
interface SlotRow { weekday: number; start_time: string; end_time: string }

async function readPreferences(trx: Trx, workerId: string) {
  const p = (await sql<PreferencesRow>`
    SELECT preferred_municipalities, opportunity_alerts, marketing_opt_in, marketing_consent_version, marketing_consent_at, marketing_withdrawn_at
    FROM caregiver_preferences WHERE worker_id = ${workerId}`.execute(trx)).rows[0];
  if (!p) throw new ProfessionalProfileNotFoundError();
  const slots = (await sql<SlotRow>`
    SELECT weekday, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time
    FROM caregiver_availability_slots WHERE worker_id = ${workerId} ORDER BY weekday, start_time`.execute(trx)).rows;
  return {
    preferredMunicipalities: p.preferred_municipalities, opportunityAlerts: p.opportunity_alerts,
    marketingOptIn: p.marketing_opt_in, marketingConsentVersion: p.marketing_consent_version,
    marketingConsentAt: p.marketing_consent_at ? new Date(p.marketing_consent_at).toISOString() : null,
    marketingWithdrawnAt: p.marketing_withdrawn_at ? new Date(p.marketing_withdrawn_at).toISOString() : null,
    availability: slots.map((s) => ({ weekday: s.weekday, start: s.start_time, end: s.end_time })),
  };
}

export async function getOwnPreferences(userId: string) {
  return withUserContext(userId, async (trx) => readPreferences(trx, await ownProfileId(trx)));
}

/**
 * Reemplaza las preferencias y la disponibilidad en una transacción, con la fila del perfil bloqueada: dos envíos
 * simultáneos se aplican uno detrás del otro y nunca superan los límites (la base los repite en su disparador).
 */
export async function updateOwnPreferences(userId: string, input: z.infer<typeof preferencesUpdateSchema>) {
  return withUserContext(userId, async (trx) => {
    const workerId = await lockOwnProfile(trx);
    try {
      await sql`
        UPDATE caregiver_preferences SET
          preferred_municipalities = ${input.preferredMunicipalities}::text[], opportunity_alerts = ${input.opportunityAlerts},
          marketing_opt_in = ${input.marketingOptIn}, marketing_consent_version = ${input.marketingConsentVersion}, updated_at = now()
        WHERE worker_id = ${workerId}`.execute(trx);
      await sql`DELETE FROM caregiver_availability_slots WHERE worker_id = ${workerId}`.execute(trx);
      for (const s of input.availability) {
        await sql`
          INSERT INTO caregiver_availability_slots (worker_id, weekday, start_time, end_time)
          VALUES (${workerId}, ${s.weekday}, ${s.start}::time, ${s.end}::time)`.execute(trx);
      }
    } catch (error) { mapDbError(error); }
    return readPreferences(trx, workerId);
  });
}
