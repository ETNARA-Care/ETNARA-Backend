import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { clientIp, rateLimitIpKey } from "../../security/clientIp.js";

/**
 * Login and password-reset limits (Cloudflare remediation, Phase 0 · H13 / H19 / H20).
 *
 * The IP comes from clientIp() (never req.ip), so putting Cloudflare in front does not merge every
 * user into a few Cloudflare addresses.
 *
 * Login (window 15 min):
 *   - per IP: 50 failed attempts;
 *   - per account FROM ONE IP: 5 failed attempts. Someone typing wrong passwords for another person's
 *     account only locks themselves, not the owner (before: 5 failures from anywhere locked everyone,
 *     correct password included);
 *   - per account from ALL IPs: 10 failed attempts, a cap against guessing spread over many addresses.
 *     It is not enforced on an IP where this account logged in successfully in the last 30 days, so the
 *     owner can still sign in from their usual connection while someone else is hammering the account.
 * Password reset request: per IP 20, per address from one IP 3, per address from all IPs 10.
 * Password reset confirm: per IP 20 failed attempts, per token 5 attempts.
 *
 * Every attempt is reserved synchronously BEFORE the password check (and released if it succeeds),
 * so a burst of concurrent requests cannot get past the limit while the first ones are still running.
 *
 * Single-instance memory store. Move to Postgres or Redis before scaling to multiple instances.
 */

const WINDOW_MS = 15 * 60 * 1000;
const TRUSTED_PAIR_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_KEYS = 50_000;
const MAX_TRUSTED = 50_000;
const SEP = "\u001f";

export const LOGIN_LIMITS = { perIp: 50, perAccountAndIp: 5, perAccount: 10 } as const;
export const RESET_REQUEST_LIMITS = { perIp: 20, perAddressAndIp: 5, perAddress: 10 } as const;
export const RESET_CONFIRM_LIMITS = { perIp: 20, perToken: 5 } as const;

const buckets = new Map<string, number[]>();
const trustedPairs = new Map<string, number>(); // account+IP that logged in successfully → expiry

function recent(key: string, now: number): number[] {
  const values = (buckets.get(key) ?? []).filter((t) => t > now - WINDOW_MS);
  if (values.length) buckets.set(key, values);
  else { buckets.delete(key); keyLimits.delete(key); }
  return values;
}

// Map keeps insertion order, so the first keys are the oldest. O(1) per eviction (no sort).
function evictOverflow(map: Map<string, unknown>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** Limit of each counter, so that eviction never drops a counter that is currently blocking. */
const keyLimits = new Map<string, number>();

/**
 * Over the cap, drop the least recently active counters that are NOT at their limit: flooding the
 * store with junk keys cannot reset the counter of an account under attack. Only if every counter is
 * full (memory bound) is the oldest dropped anyway.
 */
function evictBuckets(now: number): void {
  if (buckets.size <= MAX_KEYS) return;
  for (const key of buckets.keys()) {
    if (buckets.size <= MAX_KEYS) return;
    const limit = keyLimits.get(key) ?? 0;
    if (recent(key, now).length < limit) { buckets.delete(key); keyLimits.delete(key); }
  }
  while (buckets.size > MAX_KEYS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
    keyLimits.delete(oldest);
  }
}

export function cleanupExpired(now = Date.now()): void {
  for (const key of buckets.keys()) recent(key, now);
  for (const [key, expiry] of trustedPairs) if (expiry <= now) trustedPairs.delete(key);
  evictBuckets(now);
}
setInterval(() => cleanupExpired(), 5 * 60 * 1000).unref();

function add(key: string, at: number, limit: number): void {
  const values = [...recent(key, at), at];
  buckets.delete(key); // re-insert so the most recently active keys stay at the end
  buckets.set(key, values);
  keyLimits.set(key, limit);
  evictBuckets(at);
}

function removeOne(key: string, at: number): void {
  const values = buckets.get(key);
  if (!values) return;
  const i = values.indexOf(at);
  if (i >= 0) values.splice(i, 1);
  if (!values.length) { buckets.delete(key); keyLimits.delete(key); }
}

const normalizeIdentifier = (identifier: string) => identifier.trim().toLowerCase();
const tokenKey = (token: string) => createHash("sha256").update(token, "utf8").digest("hex").slice(0, 32);

/** enforce=false: the attempt is counted on this rule but the rule never blocks. */
interface Rule { key: string; limit: number; enforce?: boolean }
export interface Attempt { keys: string[]; at: number; ip: string; account?: string }

/** Answers 429 and returns null when any enforced rule is full; otherwise reserves one attempt on every rule. */
function begin(res: Response, rules: Rule[], ip: string, account?: string): Attempt | null {
  const now = Date.now();
  let wait = 0;
  for (const { key, limit, enforce = true } of rules) {
    if (!enforce) continue;
    const values = recent(key, now);
    if (values.length >= limit) wait = Math.max(wait, Math.ceil((values[0] + WINDOW_MS - now) / 1000));
  }
  if (wait > 0) {
    res.setHeader("Retry-After", String(wait));
    res.status(429).json({ error: "TOO_MANY_ATTEMPTS" });
    return null;
  }
  for (const { key, limit } of rules) add(key, now, limit);
  return { keys: rules.map((r) => r.key), at: now, ip, account };
}

/** Takes the reserved attempt back off every counter (the attempt did not fail). */
function release(attempt: Attempt): void {
  for (const key of attempt.keys) removeOne(key, attempt.at);
}

/** The check could not run (server error): the attempt does not count, and nothing is remembered. */
export function attemptAborted(attempt: Attempt): void {
  release(attempt);
}

function isTrusted(account: string, ip: string, now: number): boolean {
  const expiry = trustedPairs.get(account + SEP + ip);
  return expiry !== undefined && expiry > now;
}

/**
 * 3B-P (A2): a RECOGNIZED device (token checked in PostgreSQL by the route before this call) skips only the
 * in-memory PER-ACCOUNT bucket, so the owner on that device is never locked out by an attack. Corrección M3
 * (auditoría A): a header that is merely present, or forged, no longer skips it.
 */
export function beginLogin(req: Request, res: Response, identifier: string, deviceRecognized = false): Attempt | null {
  return beginLoginAt(req, res, identifier, deviceRecognized);
}

/**
 * Corrección B-R2 (auditoría B): synchronous look at the login counters BEFORE any database work.
 *  - "blocked": the per-IP or per-account-and-IP counter is full; 429 already answered, nothing was queried.
 *  - "open": the per-account counter would not block; the device does not matter, so it is not looked up.
 *  - "lookup": only the per-account counter blocks and the request carries a device token, so the route may check
 *    the token in PostgreSQL. That lookup is charged as one attempt on the per-IP counter now, so lookups (and the
 *    timing of an existing account) stay bounded by the same 50-per-IP rule as passwords.
 */
export type LoginPrecheck = "blocked" | "open" | "lookup";
export function precheckLogin(req: Request, res: Response, identifier: string, hasDeviceToken: boolean): LoginPrecheck {
  const ip = rateLimitIpKey(clientIp(req));
  const account = normalizeIdentifier(identifier);
  const now = Date.now();
  let wait = 0;
  for (const [key, limit] of [[`login-ip${SEP}${ip}`, LOGIN_LIMITS.perIp], [`login-acct-ip${SEP}${account}${SEP}${ip}`, LOGIN_LIMITS.perAccountAndIp]] as const) {
    const values = recent(key, now);
    if (values.length >= limit) wait = Math.max(wait, Math.ceil((values[0] + WINDOW_MS - now) / 1000));
  }
  if (wait > 0) {
    res.setHeader("Retry-After", String(wait));
    res.status(429).json({ error: "TOO_MANY_ATTEMPTS" });
    return "blocked";
  }
  if (!hasDeviceToken || isTrusted(account, ip, now)) return "open";
  if (recent(`login-acct${SEP}${account}`, now).length < LOGIN_LIMITS.perAccount) return "open";
  add(`login-ip${SEP}${ip}`, now, LOGIN_LIMITS.perIp);
  return "lookup";
}

function beginLoginAt(req: Request, res: Response, identifier: string, deviceRecognized: boolean): Attempt | null {
  const ip = rateLimitIpKey(clientIp(req));
  const account = normalizeIdentifier(identifier);
  return begin(res, [
    { key: `login-ip${SEP}${ip}`, limit: LOGIN_LIMITS.perIp },
    { key: `login-acct-ip${SEP}${account}${SEP}${ip}`, limit: LOGIN_LIMITS.perAccountAndIp },
    { key: `login-acct${SEP}${account}`, limit: LOGIN_LIMITS.perAccount, enforce: !deviceRecognized && !isTrusted(account, ip, Date.now()) },
  ], ip, account);
}

/** Correct password: nothing counts as a failure, and this account+IP is remembered for 30 days. */
export function loginSucceeded(attempt: Attempt): void {
  release(attempt);
  if (!attempt.account) return;
  const pairKey = `login-acct-ip${SEP}${attempt.account}${SEP}${attempt.ip}`;
  buckets.delete(pairKey);
  keyLimits.delete(pairKey);
  const pair = attempt.account + SEP + attempt.ip;
  trustedPairs.delete(pair);
  trustedPairs.set(pair, Date.now() + TRUSTED_PAIR_MS);
  evictOverflow(trustedPairs, MAX_TRUSTED);
}

/** Every request counts (the answer is the same whether the address exists or not). */
export function beginPasswordResetRequest(req: Request, res: Response, email: string): Attempt | null {
  const ip = rateLimitIpKey(clientIp(req));
  const address = normalizeIdentifier(email);
  return begin(res, [
    { key: `reset-ip${SEP}${ip}`, limit: RESET_REQUEST_LIMITS.perIp },
    { key: `reset-addr-ip${SEP}${address}${SEP}${ip}`, limit: RESET_REQUEST_LIMITS.perAddressAndIp },
    { key: `reset-addr${SEP}${address}`, limit: RESET_REQUEST_LIMITS.perAddress },
  ], ip);
}

export function beginPasswordResetConfirm(req: Request, res: Response, token: string): Attempt | null {
  const ip = rateLimitIpKey(clientIp(req));
  return begin(res, [
    { key: `confirm-ip${SEP}${ip}`, limit: RESET_CONFIRM_LIMITS.perIp },
    { key: `confirm-token${SEP}${tokenKey(token)}`, limit: RESET_CONFIRM_LIMITS.perToken },
  ], ip);
}

/** A valid token does not count against the IP (the token itself is spent by then). */
export function passwordResetConfirmSucceeded(attempt: Attempt): void {
  release(attempt);
}

/**
 * Same rules as checkLimit/recordAttempt (50 per IP, 5 per identifier), but the attempt is reserved
 * before an async password check, so concurrent requests cannot all pass the check. Call
 * attemptAborted(attempt) when the password turned out right or the check could not run.
 */
export function beginGenericAttempt(req: Request, res: Response, identifier: string): Attempt | null {
  const ip = rateLimitIpKey(clientIp(req));
  return begin(res, [
    { key: `generic-ip${SEP}${ip}`, limit: 50 },
    { key: `generic-id${SEP}${normalizeIdentifier(identifier)}`, limit: 5 },
  ], ip);
}

/**
 * Generic limiter kept for the caregiver signup and wallet routes (same rules as before: 50 per IP and
 * 5 per identifier in 15 min, every call to recordAttempt counts). Only the IP source changed: clientIp().
 * checkLimit and recordAttempt are separate calls: a route that awaits between them can be raced, so
 * routes that check a password use beginGenericAttempt instead.
 */
export function checkLimit(req: Request, res: Response, identifier?: string): boolean {
  const now = Date.now();
  const rules: [string, number][] = [[`generic-ip${SEP}${rateLimitIpKey(clientIp(req))}`, 50]];
  if (identifier) rules.push([`generic-id${SEP}${normalizeIdentifier(identifier)}`, 5]);
  let wait = 0;
  for (const [key, limit] of rules) {
    const values = recent(key, now);
    if (values.length >= limit) wait = Math.max(wait, Math.ceil((values[0] + WINDOW_MS - now) / 1000));
  }
  if (wait > 0) {
    res.setHeader("Retry-After", String(wait));
    res.status(429).json({ error: "TOO_MANY_ATTEMPTS" });
    return false;
  }
  return true;
}

export function recordAttempt(req: Request, identifier?: string, failed = true): void {
  const now = Date.now();
  if (failed) {
    add(`generic-ip${SEP}${rateLimitIpKey(clientIp(req))}`, now, 50);
    if (identifier) add(`generic-id${SEP}${normalizeIdentifier(identifier)}`, now, 5);
  } else if (identifier) {
    buckets.delete(`generic-id${SEP}${normalizeIdentifier(identifier)}`);
    keyLimits.delete(`generic-id${SEP}${normalizeIdentifier(identifier)}`);
  }
}

export function resetLimitsForTests(): void { buckets.clear(); keyLimits.clear(); trustedPairs.clear(); }
export function rateLimitKeyCountForTests(): number { return buckets.size; }
