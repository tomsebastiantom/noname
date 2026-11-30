import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The register is a working document, and these are the rules it is held to.
 *
 * A PARTIAL row that says what was fixed but not what is left reads as "nearly done" and cannot be picked up. Thirteen
 * rows were in exactly that state — they described the fix and stopped — which is what this enforces.
 */
const status = JSON.parse(readFileSync("docs/2026-11-28/AUDIT-STATUS.json", "utf8")) as Record<
  string,
  [string, string]
>;

describe("audit register", () => {
  it("names a remainder on every partial", () => {
    const missing = Object.entries(status)
      .filter(([, [state]]) => state === "PARTIAL")
      .filter(([, [, evidence]]) => !/Remaining:/.test(evidence))
      .map(([id]) => id);

    expect(missing).toEqual([]);
  });

  it("records evidence for every row", () => {
    const empty = Object.entries(status)
      .filter(([, [, evidence]]) => evidence.trim().length < 40)
      .map(([id]) => id);

    expect(empty).toEqual([]);
  });

  it("uses only the four known states", () => {
    const states = new Set(Object.values(status).map(([state]) => state));
    const unknown = [...states].filter(
      (state) => !["FIXED", "PARTIAL", "OPEN", "UNVERIFIED"].includes(state),
    );

    expect(unknown).toEqual([]);
  });

  it("keeps the row count stable", () => {
    // The pack is frozen at 190; a new issue is recorded in the Discovered sections, not by renumbering this file.
    expect(Object.keys(status)).toHaveLength(190);
  });
});
