import { describe, expect, it } from "vitest";
import { gateRunResultSchema } from "./api";

const run = {
  runId: "run-1",
  checksVersion: "abc123",
  passed: true,
  counts: { pass: 1, fail: 0, skip: 0, unverified: 0 },
  checks: [{ id: "R1.resolve", status: "pass", level: "error" }],
};

describe("gate run result schema", () => {
  it("accepts a run shape that matches the shared EvalGateResult", () => {
    expect(gateRunResultSchema.parse(run)).toEqual(run);
  });

  it("rejects a status outside the shared vocabulary", () => {
    const result = gateRunResultSchema.safeParse({
      ...run,
      checks: [{ id: "R1.resolve", status: "maybe", level: "error" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects a level outside the shared vocabulary", () => {
    const result = gateRunResultSchema.safeParse({
      ...run,
      checks: [{ id: "R1.resolve", status: "pass", level: "fatal" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects negative counts", () => {
    const result = gateRunResultSchema.safeParse({
      ...run,
      counts: { pass: -1, fail: 0, skip: 0, unverified: 0 },
    });
    expect(result.success).toBe(false);
  });
});
