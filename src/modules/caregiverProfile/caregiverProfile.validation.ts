import { z } from "zod";
import { PUERTO_RICO_MUNICIPALITIES } from "../smartmatch/smartmatch.municipalities.js";
import { SMARTMATCH_ROLE_OPTIONS, isPuertoRicoMunicipality, isSafeRoleLabel } from "../smartmatch/smartmatch.privacy.js";

/**
 * ETNARA Perfil Profesional · PR 1 (migración 190). Validación en el servidor; la base de datos repite los límites
 * (CHECK, disparadores y funciones), así que este archivo es la primera barrera, no la única.
 */

export const MAX_EXPERIENCE_ENTRIES = 20;
export const MAX_AVAILABILITY_SLOTS = 14;
export const MAX_PREFERRED_MUNICIPALITIES = 10;

export const EXPERIENCE_BANDS = ["MENOS_DE_1", "1_A_3", "3_A_5", "5_A_10", "MAS_DE_10"] as const;
export const LANGUAGES = ["es", "en", "fr", "ht", "pt"] as const;
export const SETTING_TYPES = ["HOGAR_ENVEJECIENTES", "AGENCIA", "FAMILIA_PRIVADA", "HOSPITAL", "OTRO"] as const;
/** 194 · P3: preferencias laborales (listas cerradas; la base repite la validación). Privadas, sin efecto en la elegibilidad. */
export const CARE_SETTINGS = ["DOMICILIO", "HOGAR_ENVEJECIENTES", "CENTRO_DIURNO"] as const;
export const EMPLOYMENT_TYPES = ["TIEMPO_COMPLETO", "TIEMPO_PARCIAL", "POR_TURNOS"] as const;
export const AVAILABILITY_PERIODS = ["DIURNA", "NOCTURNA", "FINES_DE_SEMANA"] as const;
export { PUERTO_RICO_MUNICIPALITIES, SMARTMATCH_ROLE_OPTIONS as HEADLINE_ROLES };

/** Contacto o datos personales que no deben ir en un perfil antes de una invitación (teléfono, correo, enlaces). */
const CONTACT_PATTERNS: RegExp[] = [
  /\d[\d\s().-]{5,}\d/,           // siete o más dígitos seguidos (teléfonos, seguro social)
  /@/,                            // correos y usuarios
  /\b(https?:\/\/|www\.)/i,       // enlaces
  /\.(com|net|org|pr|io|me)\b/i,  // dominios sueltos
  /[<>{}[\]\\|`]/,                // marcado
];
/** Términos de salud de terceros: un perfil habla de la persona que cuida, no de pacientes. */
const THIRD_PARTY_HEALTH = /\b(paciente|residente|participante|diagn[oó]stico|demencia|alzheimer|c[aá]ncer|di[aá]lisis|vih|sida)\b/i;

export function isSafeProfileText(value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  return !CONTACT_PATTERNS.some((p) => p.test(text)) && !THIRD_PARTY_HEALTH.test(text);
}

/** Nombre visible: letras, espacios y separadores de nombres; nada de números ni contacto. */
export function isSafeDisplayName(value: string): boolean {
  const name = value.trim();
  return name.length >= 2 && name.length <= 80 && /^[\p{L}][\p{L} .'-]*$/u.test(name);
}

/** Nombre de un lugar de trabajo anterior (opcional): sin contacto ni datos de pacientes. */
export function isSafePlaceName(value: string): boolean {
  const place = value.trim();
  return place.length >= 1 && place.length <= 80 && /^[\p{L}\p{N} .,'&()/-]+$/u.test(place) && isSafeProfileText(place);
}

const municipality = z.string().trim().refine(isPuertoRicoMunicipality, "INVALID_MUNICIPALITY");
const legalVersion = z.string().trim().regex(/^[A-Za-z0-9._-]{1,40}$/);
const currentYear = () => new Date().getUTCFullYear();

export const signupRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  turnstileToken: z.string().trim().min(1).max(2048).optional(),
  // Campo trampa: invisible para las personas. Si llega con contenido, la solicitud se descarta sin decirlo.
  website: z.string().max(500).optional(),
});

export const signupCompleteSchema = z.object({
  token: z.string().regex(/^[0-9a-f]{64}$/),
  password: z.string().min(12).max(128),
  displayName: z.string().refine(isSafeDisplayName, "INVALID_DISPLAY_NAME"),
  residenceMunicipality: municipality,
  termsVersion: legalVersion,
  privacyVersion: legalVersion,
});

/** 194 · P4: teléfono de contacto opcional, no único y privado (no es el identificador de acceso). */
export function normalizeContactPhone(value: string): string | null {
  const v = value.trim().replace(/\s+/g, " ");
  if (v === "") return null;
  const digits = v.replace(/[^0-9]/g, "");
  if (!/^\+?[0-9() .-]{7,24}$/.test(v) || digits.length < 7 || digits.length > 15) throw new Error("INVALID_PHONE");
  return v;
}
const contactPhone = z.string().max(40).transform((v, ctx) => {
  try { return normalizeContactPhone(v); } catch { ctx.addIssue({ code: "custom", message: "INVALID_PHONE" }); return z.NEVER; }
}).nullable();

export const profileUpdateSchema = z.object({
  displayName: z.string().refine(isSafeDisplayName, "INVALID_DISPLAY_NAME"),
  residenceMunicipality: municipality,
  headlineRole: z.enum(SMARTMATCH_ROLE_OPTIONS).nullable(),
  experienceBand: z.enum(EXPERIENCE_BANDS).nullable(),
  languages: z.array(z.enum(LANGUAGES)).max(LANGUAGES.length).refine((a) => new Set(a).size === a.length, "DUPLICATE_LANGUAGE"),
  bio: z.string().trim().max(280).refine((v) => v === "" || isSafeProfileText(v), "UNSAFE_BIO").nullable()
    .transform((v) => (v === "" ? null : v)),
  // 194: opcional para no romper clientes del PR 1; ausente = sin cambios.
  contactPhone: contactPhone.optional(),
}).strict();

/** 194 · P1: alta del perfil profesional desde una cuenta de cuidador existente. */
export const existingProfileCreateSchema = z.object({
  residenceMunicipality: municipality,
  termsVersion: legalVersion,
  privacyVersion: legalVersion,
}).strict();

export const experienceSchema = z.object({
  settingType: z.enum(SETTING_TYPES),
  roleLabel: z.string().trim().refine(isSafeRoleLabel, "UNSAFE_ROLE_LABEL"),
  placeName: z.string().trim().max(80).refine((v) => v === "" || isSafePlaceName(v), "UNSAFE_PLACE_NAME").nullable()
    .transform((v) => (v === "" ? null : v)),
  startYear: z.number().int().min(1960),
  endYear: z.number().int().min(1960).nullable(),
}).strict().superRefine((v, ctx) => {
  const now = currentYear();
  if (v.startYear > now) ctx.addIssue({ code: "custom", message: "START_YEAR_IN_FUTURE", path: ["startYear"] });
  if (v.endYear !== null && v.endYear > now) ctx.addIssue({ code: "custom", message: "END_YEAR_IN_FUTURE", path: ["endYear"] });
  if (v.endYear !== null && v.endYear < v.startYear) ctx.addIssue({ code: "custom", message: "END_BEFORE_START", path: ["endYear"] });
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const availabilitySlotSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  start: time,
  end: time,
}).strict().refine((s) => s.start !== s.end, "EMPTY_SLOT");

const distinct = (a: readonly string[]) => new Set(a).size === a.length;

export const preferencesUpdateSchema = z.object({
  preferredMunicipalities: z.array(municipality).max(MAX_PREFERRED_MUNICIPALITIES)
    .refine((a) => new Set(a).size === a.length, "DUPLICATE_MUNICIPALITY"),
  opportunityAlerts: z.boolean(),
  marketingOptIn: z.boolean(),
  marketingConsentVersion: legalVersion.nullable(),
  availability: z.array(availabilitySlotSchema).max(MAX_AVAILABILITY_SLOTS)
    .refine((a) => new Set(a.map((s) => `${s.weekday}|${s.start}`)).size === a.length, "DUPLICATE_SLOT"),
  // 194 · P3: opcionales para no romper clientes del PR 1; ausentes = sin cambios.
  careSettings: z.array(z.enum(CARE_SETTINGS)).max(CARE_SETTINGS.length).refine(distinct, "DUPLICATE_VALUE").optional(),
  employmentTypes: z.array(z.enum(EMPLOYMENT_TYPES)).max(EMPLOYMENT_TYPES.length).refine(distinct, "DUPLICATE_VALUE").optional(),
  availabilityPeriods: z.array(z.enum(AVAILABILITY_PERIODS)).max(AVAILABILITY_PERIODS.length).refine(distinct, "DUPLICATE_VALUE").optional(),
  emergencyShifts: z.boolean().optional(),
  openToOpportunities: z.boolean().optional(),
}).strict();

export const uuidParam = z.string().uuid();
