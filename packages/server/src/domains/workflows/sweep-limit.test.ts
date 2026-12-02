import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WORKFLOW_SWEEP_LIMIT } from "./index";

/**
 * The resume tick is capped by `WORKFLOW_SWEEP_LIMIT`; the scheduler used to pass its own literal (50),
 * so a replica advanced half of the intended total and the 100-row claim batch was never reached.
 */
describe("workflow sweep limit", () => {
  it("is large enough to reach the claim batch more than once", () => {
    expect(WORKFLOW_SWEEP_LIMIT).toBeGreaterThan(100);
  });

  it("is the value the scheduler actually uses", () => {
    // The resume tick lives in the schedules route module since SRV-C-01 moved the handler map out of composition.
    const scheduler = readFileSync(new URL("../../routes/schedules.ts", import.meta.url), "utf8");
    const bootstrap = readFileSync(new URL("../../bootstrap.ts", import.meta.url), "utf8");

    // The module takes the limit as a dependency and composition passes the constant, so the property spans two files; either half drifting is caught.
    expect(scheduler).toContain("listDueRuns(new Date(), deps.workflowSweepLimit)");
    expect(scheduler).toContain("deps.workflows.service.resumeDue()");
    expect(scheduler).not.toMatch(/resumeDue\(\s*50\s*\)/);
    expect(scheduler).not.toMatch(/listDueRuns\(new Date\(\),\s*50\s*\)/);
    expect(bootstrap).toContain("workflowSweepLimit: WORKFLOW_SWEEP_LIMIT");
  });
});
