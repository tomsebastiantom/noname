import { describe, expect, it } from "vitest";
import {
  ACTIVE_RUN_STATUSES,
  isTerminalRunStatus,
  RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  WORKFLOW_ACTIVE_STATUSES,
  WORKFLOW_RUN_STATUS_MAP,
  WORKFLOW_TERMINAL_STATUSES,
} from "./status";

/**
 * SRV-EX-01: one vocabulary for run outcomes, with the terminal set derived rather than re-spelled. These cases pin the properties the queries depend on.
 */
describe("run status", () => {
  it("maps every workflow status onto the union, so nothing is unmapped", () => {
    // The workflows domain's own type is the key set; a new status there without a mapping fails this.
    const keys = Object.keys(WORKFLOW_RUN_STATUS_MAP);
    expect(keys.sort()).toEqual(["cancelled", "done", "failed", "pending", "running", "waiting"]);
    for (const status of Object.values(WORKFLOW_RUN_STATUS_MAP)) {
      expect(RUN_STATUSES).toContain(status);
    }
  });

  it("derives the workflow terminal set from the union instead of repeating it", () => {
    expect([...WORKFLOW_TERMINAL_STATUSES].sort()).toEqual(["cancelled", "done", "failed"]);
    expect([...WORKFLOW_ACTIVE_STATUSES].sort()).toEqual(["pending", "running", "waiting"]);
  });

  it("treats every status as exactly one of terminal or active", () => {
    for (const status of RUN_STATUSES) {
      const terminal = TERMINAL_RUN_STATUSES.includes(status);
      const active = ACTIVE_RUN_STATUSES.includes(status);
      expect(terminal !== active, `${status} must be terminal xor active`).toBe(true);
      expect(isTerminalRunStatus(status)).toBe(terminal);
    }
  });

  it("keeps waiting active: a waiting run is still going to be advanced", () => {
    expect(isTerminalRunStatus("waiting")).toBe(false);
    expect(WORKFLOW_RUN_STATUS_MAP.waiting).toBe("waiting");
  });
});
