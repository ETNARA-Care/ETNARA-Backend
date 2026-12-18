/**
 * Paginación de GET /organizations/:organizationId/shifts (PR B, rendimiento 18-dic-2026).
 *
 * Opt-in: solo cuando la petición trae `limit`, `cursor` u `open`. Sin ellos la ruta responde exactamente como antes
 * (todos los turnos, mismo orden, mismo cuerpo `{ shifts }`). Con ellos responde `{ shifts, nextCursor }`.
 *
 * - limit: 1..SHIFT_PAGE_MAX (por defecto SHIFT_PAGE_DEFAULT). Nunca más de SHIFT_PAGE_MAX filas por respuesta.
 * - cursor: opaco (base64url). Codifica el último (scheduled_start, id) devuelto, con el texto exacto de Postgres para
 *   no perder microsegundos: la página siguiente empieza estrictamente después → orden estable (scheduled_start, id),
 *   sin duplicados ni omisiones aunque varios turnos empiecen a la misma hora.
 * - open=1: solo turnos operativos, la misma regla que la lista de la agencia aplicaba en el navegador
 *   (isOperationalShift): ni completados ni cancelados, y en curso o con fin posterior a ahora.
 * - dateFrom / dateTo: los filtros existentes; en modo paginado se exige fecha ISO válida (en el modo antiguo no
 *   cambia nada).
 * No cambia quién ve qué: la consulta mantiene las mismas condiciones de autorización y RLS que listShifts.
 */
import { z } from "zod";

export const SHIFT_PAGE_MAX = 200;
export const SHIFT_PAGE_DEFAULT = 50;

export interface ShiftCursor { start: string; id: string }

const uuid = z.string().uuid();
// O-1/O-2 (dictamen DUET 18-dic): la forma no basta; la fecha tiene que existir. Un mes 13, un 30 de febrero o un
// desfase +99 pasaban la expresión regular y llegaban a Postgres (500). Ahora se rechazan aquí (400 INVALID_PAGINATION).
const pad = "(\\d{2})";
// Cursor: texto de timestamptz que imprime Postgres ("2026-12-18 07:00:00.123456-04") o su forma ISO con «T»/«Z».
const cursorTimestamp = new RegExp(`^(\\d{4})-${pad}-${pad}[ T]${pad}:${pad}:${pad}(?:\\.\\d{1,6})?(?:Z|([+-])${pad}(?::?${pad})?)?$`);
// dateFrom / dateTo: ISO 8601 estricto — solo fecha, o fecha y hora con «T» (segundos y fracción opcionales) y zona
// opcional «Z» o «±HH:MM».
const isoDateOnly = new RegExp(`^(\\d{4})-${pad}-${pad}$`);
const isoDateTime = new RegExp(`^(\\d{4})-${pad}-${pad}T${pad}:${pad}(?::${pad}(?:\\.\\d{1,6})?)?(?:Z|([+-])${pad}:${pad})?$`);

function realDate(y: number, mo: number, d: number): boolean {
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return d <= days;
}
function realTime(h: number, mi: number, se: number): boolean {
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 && se >= 0 && se <= 59;
}
// Postgres admite desfases de hasta ±15:59.
function realOffset(sign: string | undefined, oh: string | undefined, om: string | undefined): boolean {
  if (sign === undefined) return true;
  return Number(oh) <= 15 && Number(om ?? "0") <= 59;
}

/** Cursor timestamp: Postgres/ISO form AND a date and time that exist. */
export function isValidCursorTimestamp(s: string): boolean {
  const m = cursorTimestamp.exec(s);
  if (!m) return false;
  const [, y, mo, d, h, mi, se, sign, oh, om] = m;
  return realDate(+y, +mo, +d) && realTime(+h, +mi, +se) && realOffset(sign, oh, om);
}

/** dateFrom / dateTo: strict ISO 8601 AND a date (and time) that exist. */
export function isValidIsoDateFilter(s: string): boolean {
  const dOnly = isoDateOnly.exec(s);
  if (dOnly) return realDate(+dOnly[1], +dOnly[2], +dOnly[3]);
  const m = isoDateTime.exec(s);
  if (!m) return false;
  const [, y, mo, d, h, mi, se, sign, oh, om] = m;
  return realDate(+y, +mo, +d) && realTime(+h, +mi, +(se ?? "0")) && realOffset(sign, oh, om);
}

export function encodeShiftCursor(c: ShiftCursor): string {
  return Buffer.from(JSON.stringify([c.start, c.id]), "utf8").toString("base64url");
}

export function decodeShiftCursor(raw: string): ShiftCursor | null {
  if (raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== "string" || typeof v[1] !== "string") return null;
    if (!isValidCursorTimestamp(v[0]) || !uuid.safeParse(v[1]).success) return null;
    return { start: v[0], id: v[1] };
  } catch {
    return null;
  }
}


export interface ShiftPageQuery { limit: number; cursor: ShiftCursor | null; open: boolean; dateFrom?: string; dateTo?: string }

/** null = the request does not ask for pagination (legacy behaviour). "invalid" = 400 INVALID_PAGINATION. */
export function parseShiftPageQuery(q: Record<string, unknown>): ShiftPageQuery | null | "invalid" {
  const asked = q.limit !== undefined || q.cursor !== undefined || q.open !== undefined;
  if (!asked) return null;
  const one = (v: unknown) => (Array.isArray(v) ? undefined : v);
  const limitRaw = one(q.limit);
  let limit = SHIFT_PAGE_DEFAULT;
  if (q.limit !== undefined) {
    if (typeof limitRaw !== "string" || !/^\d{1,4}$/.test(limitRaw)) return "invalid";
    limit = Number(limitRaw);
    if (limit < 1 || limit > SHIFT_PAGE_MAX) return "invalid";
  }
  let cursor: ShiftCursor | null = null;
  if (q.cursor !== undefined) {
    const c = one(q.cursor);
    if (typeof c !== "string") return "invalid";
    cursor = decodeShiftCursor(c);
    if (!cursor) return "invalid";
  }
  let open = false;
  if (q.open !== undefined) {
    const o = one(q.open);
    if (o !== "1" && o !== "true" && o !== "0" && o !== "false") return "invalid";
    open = o === "1" || o === "true";
  }
  for (const k of ["dateFrom", "dateTo"] as const) {
    if (q[k] !== undefined) {
      const v = one(q[k]);
      if (typeof v !== "string" || !isValidIsoDateFilter(v)) return "invalid";
    }
  }
  return { limit, cursor, open, dateFrom: q.dateFrom as string | undefined, dateTo: q.dateTo as string | undefined };
}
