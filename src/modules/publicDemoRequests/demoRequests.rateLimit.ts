import { createHmac, randomBytes } from "node:crypto";
import { rateLimitIpKey } from "../../security/clientIp.js";

/**
 * Límites del formulario público de demostración.
 *   - por dirección: 5 por hora y 20 por día;
 *   - global: 200 por día (la base de datos tiene además su propio tope de 300 en 24 h).
 * La dirección se convierte en una huella (HMAC con una sal aleatoria que nace con el proceso y nunca sale de él);
 * la huella vive en memoria 24 h como máximo. Ni la dirección ni la huella se guardan con la solicitud ni se registran.
 *
 * Memoria de una sola instancia, igual que auth.rateLimit.ts. Pasar a Postgres antes de escalar a varias.
 */
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_KEYS = 20_000;

export const DEMO_REQUEST_LIMITS = { perIpPerHour: 5, perIpPerDay: 20, globalPerDay: 200 } as const;

const SALT = randomBytes(32);
const fingerprint = (ip: string): string => createHmac("sha256", SALT).update(rateLimitIpKey(ip)).digest("base64url");

const perIp = new Map<string, number[]>();
let global: number[] = [];

function evictOverflow(): void {
  while (perIp.size > MAX_KEYS) {
    const oldest = perIp.keys().next().value;
    if (oldest === undefined) break;
    perIp.delete(oldest);
  }
}

/** Reserva un intento. Devuelve false si se superó algún límite (y entonces no cuenta). */
export function reserveDemoRequest(ip: string, now = Date.now()): boolean {
  const key = fingerprint(ip);
  const mine = (perIp.get(key) ?? []).filter((t) => t > now - DAY_MS);
  global = global.filter((t) => t > now - DAY_MS);
  const lastHour = mine.filter((t) => t > now - HOUR_MS).length;
  if (lastHour >= DEMO_REQUEST_LIMITS.perIpPerHour || mine.length >= DEMO_REQUEST_LIMITS.perIpPerDay || global.length >= DEMO_REQUEST_LIMITS.globalPerDay) {
    if (mine.length) perIp.set(key, mine); else perIp.delete(key);
    return false;
  }
  mine.push(now);
  perIp.delete(key); // se reinserta al final: las claves más antiguas son las primeras en salir
  perIp.set(key, mine);
  global.push(now);
  evictOverflow();
  return true;
}

/** Solo para pruebas. */
export function resetDemoRequestLimits(): void {
  perIp.clear();
  global = [];
}
