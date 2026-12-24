import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decodeShiftCursor, encodeShiftCursor, isValidCursorTimestamp, isValidIsoDateFilter, parseShiftPageQuery, SHIFT_PAGE_DEFAULT, SHIFT_PAGE_MAX,
} from "../src/modules/scheduling/shiftPagination.js";

const ID = "8f6f9a52-6b8e-4a6c-9a1e-2f4f3c2b1a00";

describe("PR B · shift list pagination (opt-in)", () => {
  it("does not paginate unless limit, cursor or open is present (legacy behaviour)", () => {
    expect(parseShiftPageQuery({})).toBeNull();
    expect(parseShiftPageQuery({ dateFrom: "2026-12-01", status: "unassigned" })).toBeNull();
  });

  it("defaults and caps the page size", () => {
    expect(parseShiftPageQuery({ open: "1" })).toMatchObject({ limit: SHIFT_PAGE_DEFAULT, open: true, cursor: null });
    expect(parseShiftPageQuery({ limit: String(SHIFT_PAGE_MAX) })).toMatchObject({ limit: SHIFT_PAGE_MAX });
    for (const bad of ["0", String(SHIFT_PAGE_MAX + 1), "-1", "abc", "1.5", "99999"]) expect(parseShiftPageQuery({ limit: bad })).toBe("invalid");
    expect(parseShiftPageQuery({ limit: ["5", "6"] })).toBe("invalid");
  });

  it("round-trips the cursor with the exact Postgres timestamp (microseconds kept)", () => {
    const c = { start: "2026-12-18 07:00:00.123456-04", id: ID };
    expect(decodeShiftCursor(encodeShiftCursor(c))).toEqual(c);
    expect(parseShiftPageQuery({ cursor: encodeShiftCursor(c) })).toMatchObject({ cursor: c });
  });

  it("rejects malformed or forged cursors", () => {
    const forged = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    for (const bad of ["", "!!", "x".repeat(201), forged(["2026-12-18", "not-a-uuid"]), forged(["yesterday", ID]), forged({ start: "2026-12-18 07:00:00", id: ID }), forged(["2026-12-18 07:00:00", ID, "extra"])]) {
      expect(decodeShiftCursor(bad)).toBeNull();
    }
    expect(parseShiftPageQuery({ cursor: "!!" })).toBe("invalid");
  });

  it("validates open and the date filters in paginated mode", () => {
    expect(parseShiftPageQuery({ open: "maybe" })).toBe("invalid");
    expect(parseShiftPageQuery({ open: "0" })).toMatchObject({ open: false });
    expect(parseShiftPageQuery({ limit: "5", dateFrom: "yesterday" })).toBe("invalid");
    expect(parseShiftPageQuery({ limit: "5", dateFrom: "2026-12-01T00:00:00Z", dateTo: "2026-12-31" })).toMatchObject({ dateFrom: "2026-12-01T00:00:00Z" });
  });

  it("keeps the legacy query untouched and the same authorization in the paginated one", () => {
    const service = readFileSync(join(process.cwd(), "src/modules/scheduling/scheduling.service.ts"), "utf8");
    const start = service.indexOf("export async function listShifts(");
    const legacy = service.slice(start, service.indexOf("\n}\n", start));
    expect(legacy).toContain("ORDER BY s.scheduled_start\n");
    expect(legacy).not.toContain("LIMIT");
    const paged = service.slice(service.indexOf("export async function listShiftsPage("));
    expect(paged).toContain("await assertStaffCaller(trx);");
    expect(paged).toContain("sql`(app_is_org_manager() OR app_worker_has_shift_assignment(s.id))`");
    expect(paged).toContain("CASE WHEN app_is_technical_room(s.room_id) THEN NULL ELSE s.room_id END AS room_id");
    expect(paged).toContain("ORDER BY s.scheduled_start, s.id");
    expect(paged).toContain("LIMIT ${limit + 1}");
    // Page first (can stop early), then per-shift details; the coverage filter keeps the grouped form.
    expect(paged).toContain("SELECT s.* FROM shifts s");
    expect(paged).toContain("(SELECT count(a.id)::int FROM assignments a WHERE a.shift_id = s.id AND a.response_status IN ('pending', 'accepted')");
    // 210 (DUET-A-006): the per-row count applies the same coverage rule as listShifts.
    expect(paged).toMatch(/AND \(s\.scheduled_start <= now\(\) OR EXISTS \([\s\S]{0,300}owm\.status = 'active'\)\)\) AS assignment_count/);
    const routes = readFileSync(join(process.cwd(), "src/modules/scheduling/scheduling.routes.ts"), "utf8");
    expect(routes).toContain('res.status(400).json({ error: "INVALID_PAGINATION" })');
    expect(routes).toContain("res.status(200).json({ shifts });");
  });

  // O-1 (dictamen DUET 18-dic): cursor con fecha inexistente → 400, no 500.
  it("O-1: rejects cursors whose date or offset does not exist", () => {
    const forged = (start: string) => Buffer.from(JSON.stringify([start, ID])).toString("base64url");
    for (const bad of [
      "2026-13-01 00:00:00+00", "2026-02-30 00:00:00+00", "2025-02-29 00:00:00+00", "2026-04-31 10:00:00",
      "2026-12-18 07:00:00+99", "2026-12-18 07:00:00-16", "2026-12-18 07:00:00+04:60", "2026-12-18 24:00:00+00",
      "2026-12-18 23:60:00+00", "2026-12-18 23:59:60+00", "0000-01-01 00:00:00+00", "2026-00-10 00:00:00+00", "2026-12-00 00:00:00+00",
    ]) {
      expect(isValidCursorTimestamp(bad)).toBe(false);
      expect(decodeShiftCursor(forged(bad))).toBeNull();
      expect(parseShiftPageQuery({ limit: "5", cursor: forged(bad) })).toBe("invalid");
    }
    for (const good of ["2024-02-29 00:00:00+00", "2026-12-18 07:00:00.123456-04", "2026-12-18 07:00:00-04:30", "2026-12-18T07:00:00Z", "2026-12-18 23:59:59.999999+15:59", "2026-12-18 07:00:00"]) {
      expect(isValidCursorTimestamp(good)).toBe(true);
    }
  });

  // O-2 (dictamen DUET 18-dic): dateFrom/dateTo en ISO estricto y con fecha existente.
  it("O-2: dateFrom/dateTo accept only strict ISO 8601 dates that exist", () => {
    for (const bad of [
      "2026-02-30", "2026-13-01", "2025-02-29", "2026-12-18 07:00", "2026-12-18T25:00", "2026-12-18T07:00+99:00", "2026-12-18T07:00:00+0400",
      "2026-12-18T07", "2026-12-18Z", "18/12/2026", "Dec 18 2026", "2026-12-18garbage", "2026-1-5", "+002026-12-18", " 2026-12-18",
    ]) {
      expect(isValidIsoDateFilter(bad)).toBe(false);
      expect(parseShiftPageQuery({ limit: "5", dateFrom: bad })).toBe("invalid");
      expect(parseShiftPageQuery({ limit: "5", dateTo: bad })).toBe("invalid");
    }
    for (const good of ["2024-02-29", "2026-12-18", "2026-12-18T07:00", "2026-12-18T07:00:00Z", "2026-12-18T07:00:00.123Z", "2026-12-18T07:00:00-04:00"]) {
      expect(isValidIsoDateFilter(good)).toBe(true);
      expect(parseShiftPageQuery({ limit: "5", dateFrom: good })).toMatchObject({ dateFrom: good });
    }
  });
});
