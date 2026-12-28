/**
 * ETNARA Care local load test (perf/README.md). LOCAL LAB ONLY: refuses any BASE_URL that is not loopback.
 *
 *   k6 run --local-ips 127.0.0.2-127.0.0.51 -e BASE_URL=http://127.0.0.1:4001 -e USERS=perf/out/users-perf_main.json \
 *          -e LAB_USER_PW=... -e LEVEL=40 perf/k6/journeys.js
 *
 * - Concurrent users = k6 VUs. Mix 55 % caregivers, 25 % family, 20 % administration, spread over 10 synthetic agencies,
 *   each VU a distinct account. Think time 5–20 s between actions.
 * - Each VU signs in once through the real POST /auth/login. --local-ips gives each VU a loopback source address, so the
 *   per-IP login limit (50 per 15 min) applies as it would to people on different networks; nothing is bypassed.
 * - Isolation: every JSON response is scanned; any organization id other than the user's own, or (family) any care
 *   recipient they are not linked to, counts as `isolation_leak` and aborts the run. 5 % of iterations also probe another
 *   agency's URLs and expect 403/404.
 * - Stops on its own if errors pass 2 % for a minute, or on any leak.
 */
import http from "k6/http";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";
import { SharedArray } from "k6/data";

const BASE = __ENV.BASE_URL || "http://127.0.0.1:4001";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) throw new Error("local lab only: BASE_URL must be loopback");
const PW = __ENV.LAB_USER_PW;
const LEVEL = Number(__ENV.LEVEL || 40);
const PAGINATED = __ENV.PAGINATED === "1";

const STAGES = {
  40: [{ duration: "2m", target: 40 }, { duration: "10m", target: 40 }, { duration: "30s", target: 0 }],
  100: [{ duration: "3m", target: 100 }, { duration: "15m", target: 100 }, { duration: "30s", target: 0 }],
  250: [{ duration: "5m", target: 250 }, { duration: "15m", target: 250 }, { duration: "30s", target: 0 }],
};
// Short version for a quick functional check of the script (not a result).
if (__ENV.SHORT) for (const k of Object.keys(STAGES)) STAGES[k] = [{ duration: "20s", target: Number(k) }, { duration: "40s", target: Number(k) }];

export const options = {
  scenarios: { users: { executor: "ramping-vus", startVUs: 0, stages: STAGES[LEVEL], gracefulRampDown: "30s", gracefulStop: "30s" } },
  thresholds: {
    http_req_failed: [{ threshold: "rate<0.02", abortOnFail: true, delayAbortEval: "1m" }],
    isolation_leak: [{ threshold: "count<1", abortOnFail: true }],
    unexpected_429: [{ threshold: "count<1" }],
    "http_req_duration{kind:read}": ["p(95)<300", "p(99)<800"],
    "http_req_duration{kind:write}": ["p(95)<500", "p(99)<1200"],
    // Per-route timings in the summary (always pass; reported, not judged).
    "http_req_duration{name:POST /auth/login}": ["max>=0"],
    "http_req_duration{name:GET /me}": ["max>=0"],
    "http_req_duration{name:GET me/shifts}": ["max>=0"],
    "http_req_duration{name:GET shift}": ["max>=0"],
    "http_req_duration{name:GET shift care-events}": ["max>=0"],
    "http_req_duration{name:POST care-event}": ["max>=0"],
    "http_req_duration{name:GET caregiver-conversations}": ["max>=0"],
    "http_req_duration{name:GET notifications}": ["max>=0"],
    "http_req_duration{name:GET me/care-recipients}": ["max>=0"],
    "http_req_duration{name:GET timeline}": ["max>=0"],
    "http_req_duration{name:GET family-shifts}": ["max>=0"],
    "http_req_duration{name:GET conversations}": ["max>=0"],
    "http_req_duration{name:GET messages}": ["max>=0"],
    "http_req_duration{name:POST message}": ["max>=0"],
    "http_req_duration{name:GET operations/center}": ["max>=0"],
    "http_req_duration{name:GET care-recipients}": ["max>=0"],
    "http_req_duration{name:GET shifts (admin list)}": ["max>=0"],
    "http_req_duration{name:GET incidents}": ["max>=0"],
    "http_req_duration{name:GET observations}": ["max>=0"],
    "http_req_duration{name:GET workers}": ["max>=0"],
    "http_req_duration{name:probe other agency}": ["max>=0"],
  },
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max", "count"],
  discardResponseBodies: false,
  insecureSkipTLSVerify: false,
};

const isolationLeak = new Counter("isolation_leak");
const crossProbeOk = new Rate("cross_org_probe_denied");
const unexpected429 = new Counter("unexpected_429");
const loginTime = new Trend("login_duration", true);

// Role order so that the first N VUs keep the 55/25/20 mix at any level.
const pool = new SharedArray("users", () => {
  const data = JSON.parse(open(__ENV.USERS));
  const orgs = data.agencies.map((a) => a.organizationId);
  const by = { c: [], f: [], a: [] };
  data.agencies.forEach((ag, i) => {
    const other = orgs[(i + 1) % orgs.length];
    ag.caregivers.forEach((u) => by.c.push({ role: "caregiver", email: u.email, org: ag.organizationId, other, shiftId: u.shiftId, recipientId: u.recipientId }));
    ag.families.forEach((u) => by.f.push({ role: "family", email: u.email, org: ag.organizationId, other, recipientId: u.recipientId, threadId: u.threadId }));
    ag.admins.forEach((u) => by.a.push({ role: "admin", email: u.email, org: ag.organizationId, other }));
  });
  // Interleave agencies inside each role so low levels still touch every agency.
  const spread = (list) => { const g = {}; list.forEach((u) => (g[u.org] ||= []).push(u)); const out = []; const keys = Object.keys(g); for (let i = 0; out.length < list.length; i++) for (const k of keys) if (g[k][i]) out.push(g[k][i]); return out; };
  const c = spread(by.c), f = spread(by.f), a = spread(by.a);
  const out = [];
  for (let i = 0; out.length < c.length + f.length + a.length; i++) {
    // per 20 slots: 11 caregivers, 5 family, 4 admins
    const slot = i % 20;
    const src = slot < 11 ? c : slot < 16 ? f : a;
    const next = src.shift() || c.shift() || f.shift() || a.shift();
    if (next) out.push(next);
  }
  return out;
});

let token = null;
const me = () => pool[(__VU - 1) % pool.length];
const think = () => sleep(5 + Math.random() * 15);
const auth = () => ({ headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });

const ORG_KEYS = /"(organization_id|organizationId)"\s*:\s*"([0-9a-f-]{36})"/g;
const RCP_KEYS = /"(care_recipient_id|careRecipientId|recipientId)"\s*:\s*"([0-9a-f-]{36})"/g;

function scan(res, u) {
  if (res.status !== 200 && res.status !== 201) return;
  const body = res.body || "";
  for (const m of body.matchAll(ORG_KEYS)) if (m[2] !== u.org) { isolationLeak.add(1, { role: u.role, route: res.request.url.replace(/[0-9a-f-]{36}/g, ":id") }); return; }
  if (u.role === "family") for (const m of body.matchAll(RCP_KEYS)) if (m[2] !== u.recipientId) { isolationLeak.add(1, { role: "family-recipient", route: res.request.url.replace(/[0-9a-f-]{36}/g, ":id") }); return; }
}

function call(method, path, name, u, body, kind = "read") {
  const params = { ...auth(), tags: { name, role: u.role, kind } };
  const res = method === "GET" ? http.get(`${BASE}${path}`, params) : http.post(`${BASE}${path}`, body ? JSON.stringify(body) : null, params);
  if (res.status === 429) unexpected429.add(1, { name });
  check(res, { [`${name} 2xx`]: (r) => r.status >= 200 && r.status < 300 });
  scan(res, u);
  return res;
}

function login(u) {
  const res = http.post(`${BASE}/auth/login`, JSON.stringify({ email: u.email, password: PW }), { headers: { "Content-Type": "application/json" }, tags: { name: "POST /auth/login", role: u.role, kind: "login" } });
  loginTime.add(res.timings.duration);
  if (res.status === 429) unexpected429.add(1, { name: "login" });
  check(res, { "login 200": (r) => r.status === 200 });
  token = res.status === 200 ? res.json("token") : null;
}

function probeOtherAgency(u) {
  const paths = [`/organizations/${u.other}/care-recipients`, `/organizations/${u.other}/shifts`, `/organizations/${u.other}/conversations`];
  for (const p of paths) {
    const r = http.get(`${BASE}${p}`, { ...auth(), tags: { name: "probe other agency", role: u.role, kind: "probe" }, responseCallback: http.expectedStatuses(403, 404) });
    const denied = r.status === 403 || r.status === 404;
    crossProbeOk.add(denied);
    if (!denied) isolationLeak.add(1, { role: u.role, route: "probe" });
  }
}

function caregiver(u) {
  const o = u.org;
  call("GET", "/me", "GET /me", u); think();
  call("GET", `/organizations/${o}/me/shifts`, "GET me/shifts", u); think();
  call("GET", `/organizations/${o}/shifts/${u.shiftId}`, "GET shift", u); think();
  call("GET", `/organizations/${o}/shifts/${u.shiftId}/care-events`, "GET shift care-events", u); think();
  const types = [["HYDRATION", { amount: "Vaso completo" }], ["MEAL", { mealType: "Almuerzo", amountConsumed: "Mitad" }], ["MOOD", { mood: "Tranquilo" }]];
  const [typeCode, payload] = types[Math.floor(Math.random() * types.length)];
  call("POST", `/organizations/${o}/shifts/${u.shiftId}/care-events`, "POST care-event", u, { typeCode, careRecipientId: u.recipientId, payload, clientEventId: crypto.randomUUID() }, "write"); think();
  call("GET", `/organizations/${o}/caregiver-conversations`, "GET caregiver-conversations", u); think();
  call("GET", "/me/notifications", "GET notifications", u); think();
}

function family(u) {
  const o = u.org, r = u.recipientId;
  call("GET", "/me/care-recipients", "GET me/care-recipients", u); think();
  call("GET", `/organizations/${o}/care-recipients/${r}/timeline`, "GET timeline", u); think();
  call("GET", `/organizations/${o}/care-recipients/${r}/family-shifts`, "GET family-shifts", u); think();
  call("GET", `/organizations/${o}/conversations`, "GET conversations", u); think();
  call("GET", `/organizations/${o}/conversations/${u.threadId}/messages`, "GET messages", u); think();
  if (Math.random() < 0.3) { call("POST", `/organizations/${o}/conversations/${u.threadId}/messages`, "POST message", u, { body: "Mensaje de laboratorio" }, "write"); think(); }
  call("GET", "/me/notifications", "GET notifications", u); think();
}

function admin(u) {
  const o = u.org;
  call("GET", `/organizations/${o}/operations/center`, "GET operations/center", u); think();
  call("GET", `/organizations/${o}/care-recipients`, "GET care-recipients", u); think();
  // PAGINATED=1 (scenarios C and D): the call the PR B frontend makes (first page of operational shifts).
  call("GET", `/organizations/${o}/shifts${PAGINATED ? "?open=1&limit=50" : ""}`, "GET shifts (admin list)", u); think();
  call("GET", `/organizations/${o}/incidents`, "GET incidents", u); think();
  call("GET", `/organizations/${o}/observations`, "GET observations", u); think();
  call("GET", `/organizations/${o}/workers`, "GET workers", u); think();
  call("GET", `/organizations/${o}/conversations`, "GET conversations", u); think();
}

export default function () {
  const u = me();
  if (!token) { login(u); if (!token) { sleep(10); return; } sleep(1 + Math.random() * 4); }
  if (Math.random() < 0.05) probeOtherAgency(u);
  if (u.role === "caregiver") caregiver(u);
  else if (u.role === "family") family(u);
  else admin(u);
}

export function handleSummary(data) {
  return { [__ENV.SUMMARY || "perf/out/summary.json"]: JSON.stringify(data, null, 1) };
}
