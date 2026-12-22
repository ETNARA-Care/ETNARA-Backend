/**
 * verifyShiftsPagination — PR B. GET /organizations/:id/shifts with and without pagination, on a disposable database.
 *
 *   ETNARA_DISPOSABLE_DB=true MIGRATIONS_DATABASE_URL=postgres://postgres@localhost:5432/<fresh db> npx tsx scripts/verifyShiftsPagination.ts
 *
 * Checks (all through the real HTTP app, logged in as each role):
 *  P1  Without limit/cursor/open the response is the legacy one: { shifts } only, same rows and order as before.
 *  P2  Walking every page (limits 1, 2, 3, 7, 50, 200) returns exactly the legacy rows: same set, no duplicates, no
 *      omissions, ordered by (scheduled_start, id); including 7 shifts with the SAME start and microsecond starts.
 *  P3  Same with every filter combination: status, careRecipientId, assignmentStatus covered/uncovered, dateFrom/dateTo.
 *  P4  open=1 returns exactly the legacy rows that the agency list kept in the browser (isOperationalShift).
 *  P5  Caregiver: paginated rows == legacy rows (only shifts assigned to them); family: refused in both modes (same
 *      status); other agency's admin: refused in both modes; no row of another organization ever appears.
 *  P6  limit 0, 201, "abc", repeated params, bad cursor, bad dateFrom → 400 INVALID_PAGINATION; limit 200 allowed.
 *  P7  A shift inserted between two page reads, before the cursor, does not duplicate or hide any existing row.
 *  P8  Technical room never exposed (room_id null for establishment shifts) in both modes — same rows as legacy.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import pg from "pg";

const adminUrl = process.env.MIGRATIONS_DATABASE_URL;
if (!adminUrl || process.env.ETNARA_DISPOSABLE_DB !== "true") throw new Error("Requires MIGRATIONS_DATABASE_URL and ETNARA_DISPOSABLE_DB=true");
if (process.env.NODE_ENV === "production") throw new Error("Production prohibited");
if (/railway|rlwy|amazonaws|supabase|neon\.tech/i.test(adminUrl)) throw new Error("Hosted database refused");

type Json = Record<string, any>;
const results: { name: string; pass: boolean; detail: string }[] = [];
const check = (name: string, pass: boolean, detail = "") => results.push({ name, pass, detail });

async function main() {
  const db = new pg.Client({ connectionString: adminUrl }); await db.connect();
  const q = <T extends pg.QueryResultRow = pg.QueryResultRow>(s: string, p: unknown[] = []) => db.query<T>(s, p);
  const runtimePassword = randomBytes(24).toString("hex");
  await q(`ALTER ROLE app_runtime WITH LOGIN PASSWORD '${runtimePassword}'`);
  const u = new URL(adminUrl!); u.username = "app_runtime"; u.password = runtimePassword;
  process.env.DATABASE_URL = u.toString();
  const { hashPassword } = await import("../src/security/password.js");
  const { createApp } = await import("../src/app.js");
  const { pool } = await import("../src/config/db.js");
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const password = randomBytes(18).toString("hex");
  const hash = await hashPassword(password);
  const tag = randomUUID().slice(0, 8);

  const get = async (path: string, token: string) => {
    const res = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json };
  };
  const login = async (email: string) => (await (await fetch(base + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) })).json()).token as string;

  const org = async (n: string) => (await q<{ id: string }>(`INSERT INTO organizations (name, organization_type, status) VALUES ($1,'HOME_CARE_AGENCY','active') RETURNING id`, [`Pag ${n} ${tag}`])).rows[0].id;
  const A = await org("A"), B = await org("B");
  const user = async (k: string, o: string, role: string) => {
    const email = `${k}.${tag}@pag.invalid`;
    const id = (await q<{ id: string }>(`INSERT INTO users (email, password_hash, status) VALUES ($1,$2,'active') RETURNING id`, [email, hash])).rows[0].id;
    const m = (await q<{ id: string }>(`INSERT INTO organization_memberships (user_id, organization_id, status) VALUES ($1,$2,'active') RETURNING id`, [id, o])).rows[0].id;
    await q(`INSERT INTO user_roles (organization_membership_id, organization_id, role_id) SELECT $1,$2,id FROM roles WHERE code=$3`, [m, o, role]);
    return { id, email };
  };
  const adminA = await user("adminA", A, "ORGANIZATION_ADMIN"), adminB = await user("adminB", B, "ORGANIZATION_ADMIN");
  const workerA = await user("workerA", A, "WORKER"), familyA = await user("familyA", A, "FAMILY");
  const wid = (await q<{ id: string }>(`INSERT INTO workers (user_id, display_name) VALUES ($1,'Pag') RETURNING id`, [workerA.id])).rows[0].id;
  const owm = (await q<{ id: string }>(`INSERT INTO organization_worker_memberships (worker_id, organization_id, status, internal_role) VALUES ($1,$2,'active','HHA') RETURNING id`, [wid, A])).rows[0].id;
  const rcp = async (o: string, n: string) => (await q<{ id: string }>(`INSERT INTO care_recipients (organization_id, first_name, last_name) VALUES ($1,$2,'Pag') RETURNING id`, [o, n])).rows[0].id;
  const r1 = await rcp(A, "R1"), r2 = await rcp(A, "R2"), rb = await rcp(B, "RB");
  await q(`INSERT INTO family_relationships (user_id, organization_id, care_recipient_id, relationship_type, status) VALUES ($1,$2,$3,'son','active')`, [familyA.id, A, r1]);

  // 60 shifts in A: past/future, every status, 7 with the SAME start, several with microsecond starts; 10 in B.
  const statuses = ["unassigned", "confirmed", "in_progress", "completed", "cancelled"];
  const shiftIds: string[] = [];
  for (let i = 0; i < 53; i++) {
    const st = statuses[i % statuses.length];
    const id = (await q<{ id: string }>(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
      VALUES ($1,$2, now() + make_interval(hours => $3) + make_interval(secs => $4), now() + make_interval(hours => $3 + 8), $5) RETURNING id`,
      [A, i % 2 ? r1 : r2, (i - 26) * 7, i % 4 === 0 ? 0.123456 : 0, st])).rows[0].id;
    shiftIds.push(id);
  }
  for (let i = 0; i < 7; i++) shiftIds.push((await q<{ id: string }>(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status)
    VALUES ($1,$2, date_trunc('hour', now()) + interval '3 days 0.000001 seconds', date_trunc('hour', now()) + interval '3 days 8 hours', 'unassigned') RETURNING id`, [A, r1])).rows[0].id);
  for (let i = 0; i < 10; i++) await q(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status) VALUES ($1,$2, now() + make_interval(hours => $3), now() + make_interval(hours => $3 + 8), 'unassigned')`, [B, rb, i * 5]);
  // Assignments for the caregiver on 13 future shifts (covered/uncovered filters and caregiver view).
  for (const id of shiftIds.slice(27, 53).filter((_, i) => i % 2 === 0)) await q(`INSERT INTO assignments (organization_id, shift_id, organization_worker_membership_id, care_recipient_id, response_status) SELECT $1, s.id, $2, s.care_recipient_id, 'accepted' FROM shifts s WHERE s.id=$3`, [A, owm, id]);

  const tA = await login(adminA.email), tB = await login(adminB.email), tW = await login(workerA.email), tF = await login(familyA.email);
  const path = (o: string, qs = "") => `/organizations/${o}/shifts${qs ? "?" + qs : ""}`;
  const key = (s: Json) => `${s.scheduled_start}|${s.id}`;
  const byStartId = (a: Json, b: Json) => (a.scheduled_start < b.scheduled_start ? -1 : a.scheduled_start > b.scheduled_start ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  // Exact DB order for ties at microsecond level (the JSON dates are millisecond strings).
  const dbOrder = new Map((await q<{ id: string; n: number }>(`SELECT id, row_number() OVER (ORDER BY scheduled_start, id)::int n FROM shifts`)).rows.map((r) => [r.id, r.n]));
  const walk = async (token: string, qs: string, limit: number, org = A) => {
    const out: Json[] = []; let cursor: string | null = null; let pages = 0; let bodyKeysOk = true;
    do {
      const r = await get(path(org, `${qs}${qs ? "&" : ""}limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`), token);
      if (r.status !== 200) return { status: r.status, rows: out, pages, bodyKeysOk };
      bodyKeysOk &&= JSON.stringify(Object.keys(r.body).sort()) === JSON.stringify(["nextCursor", "shifts"]) && r.body.shifts.length <= limit;
      out.push(...r.body.shifts); cursor = r.body.nextCursor; pages++;
    } while (cursor && pages < 500);
    return { status: 200, rows: out, pages, bodyKeysOk };
  };
  const sameAsLegacy = async (label: string, token: string, qs: string, transform: (rows: Json[]) => Json[] = (r) => r) => {
    const legacy = await get(path(A, qs), token);
    const expected = transform(legacy.body.shifts ?? []);
    const expectedIds = [...expected].sort((a, b) => dbOrder.get(a.id)! - dbOrder.get(b.id)!).map((s) => s.id);
    for (const limit of [1, 2, 3, 7, 50, 200]) {
      const w = await walk(token, qs, limit);
      const ids = w.rows.map((s) => s.id);
      const dups = ids.length - new Set(ids).size;
      const ordered = ids.every((id, i) => i === 0 || dbOrder.get(ids[i - 1])! < dbOrder.get(id)!);
      const sameRows = JSON.stringify(ids) === JSON.stringify(expectedIds);
      const sameContent = w.rows.every((s) => JSON.stringify(s) === JSON.stringify(expected.find((e) => e.id === s.id)));
      check(`${label} limit=${limit}`, w.status === 200 && w.bodyKeysOk && dups === 0 && ordered && sameRows && sameContent,
        `status ${w.status}, ${ids.length}/${expectedIds.length} rows, ${w.pages} pages, dups ${dups}, ordered ${ordered}, same ${sameRows}, content ${sameContent}`);
    }
  };

  // P1 legacy shape.
  const legacy = await get(path(A), tA);
  check("P1 legacy body has only { shifts }", legacy.status === 200 && JSON.stringify(Object.keys(legacy.body)) === '["shifts"]', JSON.stringify(Object.keys(legacy.body)));
  check("P1 legacy returns all 60 shifts of A, none of B", legacy.body.shifts.length === 60 && legacy.body.shifts.every((s: Json) => s.organization_id === A), String(legacy.body.shifts.length));
  // P2/P3 completeness and order.
  await sameAsLegacy("P2 admin all", tA, "");
  for (const [n, qs] of [["status", "status=unassigned"], ["recipient", `careRecipientId=${r1}`], ["covered", "assignmentStatus=covered"], ["uncovered", "assignmentStatus=uncovered"],
    ["dates", `dateFrom=${encodeURIComponent(new Date(Date.now() - 86400e3 * 3).toISOString())}&dateTo=${encodeURIComponent(new Date(Date.now() + 86400e3 * 4).toISOString())}`],
    ["status+recipient", `status=completed&careRecipientId=${r2}`]] as const) await sameAsLegacy(`P3 ${n}`, tA, qs);
  // P4 open = isOperationalShift (browser rule of AgencyShiftsPage).
  const now = Date.now();
  const operational = (s: Json) => s.status !== "completed" && s.status !== "cancelled" && (s.status === "in_progress" || new Date(s.scheduled_end).getTime() > now);
  await sameAsLegacy("P4 open=1", tA, "open=1", (rows) => rows.filter(operational));
  // P5 roles.
  await sameAsLegacy("P5 caregiver (assigned only)", tW, "");
  const wl = await get(path(A), tW);
  // Caregiver: only current/future assigned shifts (app_worker_has_shift_assignment) — some, never all of A.
  check("P5 caregiver legacy sees some but not all shifts of A", wl.status === 200 && wl.body.shifts.length >= 1 && wl.body.shifts.length < 60, String(wl.body.shifts?.length));
  const fLegacy = await get(path(A), tF), fPaged = await get(path(A, "limit=5"), tF);
  check("P5 family refused in both modes, same status", fLegacy.status >= 400 && fLegacy.status === fPaged.status && !fPaged.body.shifts, `${fLegacy.status}/${fPaged.status}`);
  const bLegacy = await get(path(A), tB), bPaged = await get(path(A, "limit=5&open=1"), tB);
  check("P5 other agency admin refused in both modes", bLegacy.status >= 400 && bLegacy.status === bPaged.status && !bPaged.body.shifts, `${bLegacy.status}/${bPaged.status}`);
  const bOwn = await walk(tB, "", 3, B);
  check("P5 B's admin pages only B (all 10, none of A)", bOwn.status === 200 && bOwn.rows.length === 10 && bOwn.rows.every((s) => s.organization_id === B), `${bOwn.status} ${bOwn.rows.length}`);
  // P6 validation.
  for (const [n, qs] of [["limit=0", "limit=0"], ["limit=201", "limit=201"], ["limit=abc", "limit=abc"], ["limit twice", "limit=5&limit=6"], ["bad cursor", "limit=5&cursor=xyz!"],
    ["forged cursor", `limit=5&cursor=${Buffer.from(JSON.stringify(["2026-01-01", "not-a-uuid"])).toString("base64url")}`], ["bad dateFrom", "limit=5&dateFrom=yesterday"], ["open=maybe", "open=maybe"]] as const) {
    const r = await get(path(A, qs), tA);
    check(`P6 ${n} → 400`, r.status === 400 && r.body.error === "INVALID_PAGINATION", `${r.status} ${JSON.stringify(r.body).slice(0, 60)}`);
  }
  // O-1 / O-2 (dictamen DUET 18-dic): fechas que no existen → 400, nunca 500.
  const forgedCursor = (start: string) => Buffer.from(JSON.stringify([start, shiftIds[0]])).toString("base64url");
  for (const [n, qs] of [
    ["O-1 cursor month 13", `limit=5&cursor=${forgedCursor("2026-13-01 00:00:00+00")}`],
    ["O-1 cursor 30 February", `limit=5&cursor=${forgedCursor("2026-02-30 00:00:00+00")}`],
    ["O-1 cursor offset +99", `limit=5&cursor=${forgedCursor("2026-12-18 07:00:00+99")}`],
    ["O-1 cursor 24:00", `limit=5&cursor=${forgedCursor("2026-12-18 24:00:00+00")}`],
    ["O-2 dateFrom 30 February", "limit=5&dateFrom=2026-02-30"],
    ["O-2 dateTo month 13", "limit=5&dateTo=2026-13-01"],
    ["O-2 dateFrom not strict ISO", `limit=5&dateFrom=${encodeURIComponent("2026-12-18 07:00")}`],
    ["O-2 dateFrom offset +99", `limit=5&dateFrom=${encodeURIComponent("2026-12-18T07:00+99:00")}`],
  ] as const) {
    const r = await get(path(A, qs), tA);
    check(`P6 ${n} → 400`, r.status === 400 && r.body.error === "INVALID_PAGINATION", `${r.status} ${JSON.stringify(r.body).slice(0, 60)}`);
  }
  const leapOk = await get(path(A, `limit=5&dateFrom=2024-02-29&cursor=${forgedCursor("2024-02-29 00:00:00+00")}`), tA);
  check("P6 valid leap day (cursor and dateFrom) → 200", leapOk.status === 200, String(leapOk.status));
  // Every value the validators accept must also be accepted by Postgres (no 500 path left): 3 000 random candidates.
  const { isValidCursorTimestamp, isValidIsoDateFilter } = await import("../src/modules/scheduling/shiftPagination.js");
  const rnd = (n: number) => Math.floor(Math.random() * n);
  const p2 = (n: number) => String(n).padStart(2, "0");
  let accepted = 0, pgRejected: string[] = [];
  for (let i = 0; i < 3000; i++) {
    const y = String(rnd(3) === 0 ? rnd(10000) : 1990 + rnd(60)).padStart(4, "0");
    const date = `${y}-${p2(rnd(15))}-${p2(rnd(33))}`;
    const time = `${p2(rnd(26))}:${p2(rnd(62))}:${p2(rnd(62))}${rnd(2) ? "." + String(rnd(1e6)) : ""}`;
    const off = ["", "Z", `${rnd(2) ? "+" : "-"}${p2(rnd(20))}`, `${rnd(2) ? "+" : "-"}${p2(rnd(20))}:${p2(rnd(65))}`][rnd(4)];
    const candidates = [`${date} ${time}${off}`, `${date}T${time}${off}`, date];
    for (const c of candidates) {
      if (!(isValidCursorTimestamp(c) || isValidIsoDateFilter(c))) continue;
      accepted++;
      try { await q("SELECT $1::timestamptz", [c]); } catch { pgRejected.push(c); }
    }
  }
  check("P6 every accepted date is valid for Postgres (fuzz, 3 000 rounds)", pgRejected.length === 0 && accepted > 500, `${accepted} accepted, Postgres rejected ${pgRejected.length}${pgRejected.length ? ": " + pgRejected.slice(0, 3).join(", ") : ""}`);
  const big = await get(path(A, "limit=200"), tA);
  check("P6 limit=200 allowed, ≤ 200 rows", big.status === 200 && big.body.shifts.length <= 200, String(big.status));
  // P7 insertion between pages.
  const first = await get(path(A, "limit=10"), tA);
  await q(`INSERT INTO shifts (organization_id, care_recipient_id, scheduled_start, scheduled_end, status) VALUES ($1,$2, now() - interval '400 days', now() - interval '399 days', 'unassigned')`, [A, r1]);
  const rest: Json[] = []; let c = first.body.nextCursor;
  while (c) { const r = await get(path(A, `limit=10&cursor=${c}`), tA); rest.push(...r.body.shifts); c = r.body.nextCursor; }
  const seen = [...first.body.shifts, ...rest].map((s: Json) => s.id);
  check("P7 insert before cursor: 60 existing rows, no duplicate, none missing", seen.length === 60 && new Set(seen).size === 60 && shiftIds.every((id) => seen.includes(id)), String(seen.length));
  // P8 technical room: same room_id values as legacy (null for establishment shifts) — covered by sameContent above.
  check("P8 room_id identical to legacy in every page (covered by content comparison)", results.filter((r) => r.name.startsWith("P2") || r.name.startsWith("P4")).every((r) => r.pass));

  server.close(); await pool.end(); await db.end();
  for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
