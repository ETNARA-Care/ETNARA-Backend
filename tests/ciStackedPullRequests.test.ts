import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// 8-dic-2026: el CI corre en PR apilados sin debilitar main.
const ci = readFileSync(new URL("../.github/workflows/etnara-ci.yml", import.meta.url), "utf8");

describe("CI on stacked pull requests", () => {
  it("runs on every pull request with a read-only token and no secrets", () => {
    expect(ci).toMatch(/\n  pull_request:\n/);
    expect(ci).not.toMatch(/pull_request:\n\s+branches:/);
    expect(ci).not.toMatch(/pull_request_target/);
    expect(ci).not.toMatch(/secrets\./);
    expect(ci).toMatch(/\npermissions:\n  contents: read\n/);
  });
});
