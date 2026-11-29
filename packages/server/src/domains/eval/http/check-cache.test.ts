import { describe, expect, it } from "vitest";
import { checkResultsCacheSchema, isValidCheckKey } from "./api";

describe("check cache key", () => {
  it("accepts check ids", () => {
    expect(isValidCheckKey("R1.resolve")).toBe(true);
    expect(isValidCheckKey("M4.machines")).toBe(true);
    expect(isValidCheckKey("B5.behaviour")).toBe(true);
    expect(isValidCheckKey("A11y")).toBe(true);
  });

  it("rejects arbitrary text, path-like keys and oversized ids", () => {
    expect(isValidCheckKey("../../etc/passwd")).toBe(false);
    expect(isValidCheckKey("has space")).toBe(false);
    expect(isValidCheckKey("x".repeat(101))).toBe(false);
    expect(isValidCheckKey("")).toBe(false);
  });
});

describe("check results cache body", () => {
  it("accepts a list of check results", () => {
    const parsed = checkResultsCacheSchema.safeParse([
      { id: "R1.resolve", status: "pass", level: "error" },
      { id: "M4.machines", status: "skip", level: "warn", detail: "machines dir unavailable" },
    ]);

    expect(parsed.success).toBe(true);
  });

  it("rejects an unknown status, an unknown level, or a non-list body", () => {
    expect(
      checkResultsCacheSchema.safeParse([{ id: "R1.resolve", status: "maybe", level: "error" }])
        .success,
    ).toBe(false);
    expect(
      checkResultsCacheSchema.safeParse([{ id: "R1.resolve", status: "pass", level: "fatal" }])
        .success,
    ).toBe(false);
    expect(checkResultsCacheSchema.safeParse({ id: "R1.resolve" }).success).toBe(false);
    expect(checkResultsCacheSchema.safeParse([]).success).toBe(false);
  });
});
