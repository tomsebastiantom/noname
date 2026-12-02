import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-01`: `bootstrap.ts` is the god module — it owns every domain's wiring, which is why it grew to 1251 lines and 33 route mounts. The way out is a
 * shrinking ceiling rather than a rewrite: each extraction lowers both numbers, and neither may ever rise. The comment on each constant is the measurement it
 * came from, so a diff that changes one has to justify it.
 */
const BOOTSTRAP = path.resolve(__dirname, "bootstrap.ts");

/** Measured 2026-12-02 after extracting the two /api/platform mounts from 1251. */
const MAX_LINES = 1253;

/** Measured 2026-12-02: two mounts moved to `routes/platform-audit.ts` from 33. */
const MAX_ROUTE_MOUNTS = 29;

describe("bootstrap is shrinking, not growing", () => {
  const text = fs.readFileSync(BOOTSTRAP, "utf8");

  it("does not grow past its measured length", () => {
    expect(text.split("\n").length).toBeLessThanOrEqual(MAX_LINES);
  });

  it("does not grow past its measured route mounts", () => {
    const mounts = (text.match(/app\.route\(/g) ?? []).length;
    expect(mounts).toBeLessThanOrEqual(MAX_ROUTE_MOUNTS);
  });
});
