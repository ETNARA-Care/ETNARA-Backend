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
// Texto de timestamptz de Postgres (p. ej. "2026-12-18 07:00:00.123456-04") o ISO 8601.
const pgTimestamp = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)?$/;

export function encodeShiftCursor(c: ShiftCursor): string {
  return Buffer.from(JSON.stringify([c.start, c.id]), "utf8").toString("base64url");
}

export function decodeShiftCursor(raw: string): ShiftCursor | null {
  if (raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== "string" || typeof v[1] !== "string") return null;
    if (!pgTimestamp.test(v[0]) || !uuid.safeParse(v[1]).success) return null;
    return { start: v[0], id: v[1] };
  } catch {
    return null;
  }
}

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)) && /^\d{4}-\d{2}-\d{2}/.test(s));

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
    if (q[k] !== undefined && (typeof one(q[k]) !== "string" || !isoDate.safeParse(q[k]).success)) return "invalid";
  }
  return { limit, cursor, open, dateFrom: q.dateFrom as string | undefined, dateTo: q.dateTo as string | undefined };
}
