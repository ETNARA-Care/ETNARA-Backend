import { isIP } from "node:net";
import type { Request } from "express";
import { isOriginVerified } from "./originVerification.js";

/**
 * Cloudflare remediation, Phase 0 · H13 / H19: one explicit, tested way to know the client's IP.
 * Every rate limit and audit record uses this function, never `req.ip`.
 *
 *  1. Request that carried a valid origin secret (it came through Cloudflare) → CF-Connecting-IP.
 *     Cloudflare sets that header itself; a client cannot choose it when going through Cloudflare.
 *  2. Anything else → the right-most PUBLIC address in X-Forwarded-For, i.e. the address Railway's
 *     edge saw. Whatever a client writes in X-Forwarded-For ends up to the LEFT of that entry, so it is
 *     never chosen. Private/internal entries on the right (an extra internal hop) are skipped, so the
 *     result does not depend on how many proxies Railway puts in front of the container (no hop count).
 *     A CF-Connecting-IP or X-Real-IP sent directly to Railway is ignored.
 *  3. No usable header → the socket address.
 *
 * Express's `trust proxy` setting is not used here on purpose.
 */

export function normalizeIp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let v = value.trim();
  if (v.startsWith("[") && v.includes("]")) v = v.slice(1, v.indexOf("]")); // [2001:db8::1]:443
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(v)) v = v.slice(0, v.lastIndexOf(":")); // 203.0.113.7:443
  if (/^::ffff:\d{1,3}(\.\d{1,3}){3}$/i.test(v)) v = v.slice(7); // IPv4-mapped IPv6
  const family = isIP(v);
  if (family === 0) return null;
  return family === 6 ? v.toLowerCase() : v;
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const PRIVATE_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.168.0.0", 16],
];

/** Loopback, private, link-local and carrier-grade NAT ranges: never a client on the internet. */
export function isPrivateOrInternal(ip: string): boolean {
  if (isIP(ip) === 4) {
    const n = ipv4ToInt(ip);
    return PRIVATE_V4.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (n & mask) === (ipv4ToInt(base) & mask);
    });
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || /^f[cd][0-9a-f]{2}:/.test(v) || /^fe[89ab][0-9a-f]:/.test(v);
}

function headerValue(req: Request, name: string): string | undefined {
  const raw = req.headers[name];
  if (Array.isArray(raw)) return raw.join(",");
  return typeof raw === "string" ? raw : undefined;
}

export function clientIp(req: Request): string {
  if (isOriginVerified(req)) {
    const cf = headerValue(req, "cf-connecting-ip");
    // A single address only: Cloudflare never sends a list here.
    const ip = cf && !cf.includes(",") ? normalizeIp(cf) : null;
    if (ip) return ip;
  }
  const forwarded = (headerValue(req, "x-forwarded-for") ?? "").split(",").map(normalizeIp);
  let rightmostValid: string | null = null;
  for (let i = forwarded.length - 1; i >= 0; i--) {
    const ip = forwarded[i];
    if (!ip) continue;
    rightmostValid ??= ip;
    if (!isPrivateOrInternal(ip)) return ip;
  }
  return rightmostValid ?? normalizeIp(req.socket?.remoteAddress) ?? "unknown";
}
