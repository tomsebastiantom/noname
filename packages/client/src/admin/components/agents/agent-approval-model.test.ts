import { describe, expect, it } from "vitest";
import {
  AWAITING_APPROVAL_PREFIX,
  approvalRows,
  awaitingDecision,
  blockedToolsFromTask,
  isApprovalGuarded,
} from "./agent-approval-model";

/**
 * SRV-EX-08 on the client: the parked run records the guarded tools it is waiting for in its `error`, and one decision
 * row per `(task, tool)` is what unblocks it. These cases pin that the queue shows exactly the recorded tools (not every
 * guarded tool in the vocabulary), the decisions already made, and the fallback when a row carries no explanation.
 */

describe("blockedToolsFromTask", () => {
  it("reads the tools the run is parked on", () => {
    expect(
      blockedToolsFromTask({
        error: `${AWAITING_APPROVAL_PREFIX} generateLayoutDraft, generateContentDraft`,
      }),
    ).toEqual(["generateLayoutDraft", "generateContentDraft"]);
  });

  it("ignores a run that is not parked on a tool", () => {
    expect(blockedToolsFromTask({ error: null })).toEqual([]);
    expect(blockedToolsFromTask({ error: "Model timed out" })).toEqual([]);
    expect(blockedToolsFromTask({ error: AWAITING_APPROVAL_PREFIX })).toEqual([]);
  });
});

describe("approvalRows", () => {
  it("joins the recorded tools with the decisions already made", () => {
    const rows = approvalRows(
      { error: `${AWAITING_APPROVAL_PREFIX} generateLayoutDraft, generateContentDraft` },
      [{ tool: "generateLayoutDraft", decision: "approved" }],
    );
    expect(rows).toEqual([
      { tool: "generateLayoutDraft", decision: "approved" },
      { tool: "generateContentDraft", decision: null },
    ]);
  });

  it("does not repeat a tool the server named twice", () => {
    const rows = approvalRows(
      { error: `${AWAITING_APPROVAL_PREFIX} generateLayoutDraft, generateLayoutDraft` },
      [],
    );
    expect(rows).toEqual([{ tool: "generateLayoutDraft", decision: null }]);
  });

  it("falls back to the guarded tools in the run's ceiling when no parking sentence is recorded", () => {
    const rows = approvalRows(
      { error: null },
      [],
      ["readAnalytics", "patchLayoutDraft", "publish", "nango_trigger"],
    );
    // Reads need no decision and `publish` is denied, never approved — only the guarded effects are offered.
    expect(rows).toEqual([
      { tool: "patchLayoutDraft", decision: null },
      { tool: "nango_trigger", decision: null },
    ]);
  });

  it("offers nothing when there is neither a record nor a ceiling", () => {
    expect(approvalRows({ error: null }, [])).toEqual([]);
  });
});

describe("awaitingDecision", () => {
  it("tracks whether the run is still blocked on any tool", () => {
    expect(awaitingDecision([])).toBe(false);
    expect(
      awaitingDecision([
        { tool: "generateLayoutDraft", decision: "approved" },
        { tool: "generateContentDraft", decision: "rejected" },
      ]),
    ).toBe(false);
    expect(
      awaitingDecision([
        { tool: "generateLayoutDraft", decision: "approved" },
        { tool: "generateContentDraft", decision: null },
      ]),
    ).toBe(true);
  });
});

describe("isApprovalGuarded", () => {
  it("matches the shared guard table the executor enforces", () => {
    // AR-AA1: proposals are auto; only real effects are approval-guarded (AA2 removes this UI).
    expect(isApprovalGuarded("generateLayoutDraft")).toBe(false);
    expect(isApprovalGuarded("patchLayoutDraft")).toBe(true);
    expect(isApprovalGuarded("nango_trigger")).toBe(true);
    expect(isApprovalGuarded("readAnalytics")).toBe(false);
    expect(isApprovalGuarded("publish")).toBe(false);
  });
});
