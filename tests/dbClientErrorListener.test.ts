import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.DATABASE_URL = "postgres://n001user:n001secret@127.0.0.1:1/none"; });

import { pool } from "../src/config/db.js";

/**
 * DUET-N-001: an 'error' event on a client in use, with no listener, ends the process. No database here: a new client
 * is simulated with the same event pg-pool emits. The real cut (PostgreSQL + HTTP) is in scripts/verifyDbConnectionLoss.ts.
 */
describe("DUET-N-001 — a PostgreSQL client in use loses its connection", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  function newClient(): EventEmitter {
    const client = new EventEmitter();
    (pool as unknown as EventEmitter).emit("connect", client);
    return client;
  }

  it("every new client has an 'error' listener, so the event never reaches Node as unhandled", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = newClient();
    expect(client.listenerCount("error")).toBe(1);
    expect(() => client.emit("error", new Error("Connection terminated unexpectedly"))).not.toThrow();
    // The listener stays: a second event on the same broken client is also handled.
    expect(() => client.emit("error", new Error("read ECONNRESET"))).not.toThrow();
  });

  it("logs only the name and the code, never the message or connection data", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = newClient();
    client.emit("error", Object.assign(new Error("terminating connection n001secret n001user 127.0.0.1"), { code: "57P01", detail: "ana@example.test" }));
    client.emit("error", new Error("Connection terminated unexpectedly"));
    expect(log.mock.calls).toEqual([
      ["PostgreSQL client error", { name: "Error", code: "57P01" }],
      ["PostgreSQL client error", { name: "Error", code: "UNKNOWN" }],
    ]);
  });
});
