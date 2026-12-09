import { describe, expect, it } from "vitest";
import { describePreviousRun } from "./run-ledger";

/**
 * SEED-02: a failed `full` run left nothing behind, so the next attempt re-executed every step and nobody could say
 * where the last one stopped. The ledger records it; this is the rule that reports it.
 */
describe("previous seed run reporting", () => {
  it("names what a successful run completed", () => {
    const report = describePreviousRun("full", {
      id: "full-2026-11-30T00:00:00.000Z",
      status: "succeeded",
      steps: [
        { id: "platform", status: "completed" },
        { id: "commerce", status: "completed" },
      ],
    });

    expect(report).toContain("succeeded");
    expect(report).toContain("platform, commerce");
  });

  it("names how far a failed run got and what failed", () => {
    const report = describePreviousRun("full", {
      id: "full-2026-11-30T00:00:00.000Z",
      status: "failed",
      steps: [
        { id: "platform", status: "completed" },
        { id: "commerce", status: "failed", error: "aggregate definitions rejected" },
      ],
    });

    // The step that succeeded is what a resume can skip; the step that failed is what it must retry.
    expect(report).toContain("after platform");
    expect(report).toContain("commerce: aggregate definitions rejected");
  });

  it("says so when a run recorded no steps", () => {
    const report = describePreviousRun("platform", {
      id: "platform-1",
      status: "failed",
      steps: [],
    });

    expect(report).toContain("no steps");
  });
});
