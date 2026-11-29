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
    const bootstrap = readFileSync(new URL("../../bootstrap.ts", import.meta.url), "utf8");

    expect(bootstrap).toContain("listDueRuns(new Date(), WORKFLOW_SWEEP_LIMIT)");
    expect(bootstrap).toContain("workflows.service.resumeDue()");
    expect(bootstrap).not.toMatch(/resumeDue\(\s*50\s*\)/);
    expect(bootstrap).not.toMatch(/listDueRuns\(new Date\(\),\s*50\s*\)/);
  });
});
