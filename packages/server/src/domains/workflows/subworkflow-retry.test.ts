import { describe, expect, it } from "vitest";
import type { WorkflowRunRow } from "./ports";
import { decideChildRun } from "./service";

function run(status: string): WorkflowRunRow {
  return { id: "child-1", status, facts: { result: 42 } } as WorkflowRunRow;
}

describe("decideChildRun", () => {
  it("reuses the child a retried step already finished", () => {
    // The parent can crash after the child completed; starting a second child would duplicate its effects.
    expect(decideChildRun(run("done"))).toMatchObject({ kind: "reuse" });
  });

  it("reuses a parked child instead of starting a second one", () => {
    // A parent that parked on a child re-enters the step on resume; "one child per step" means it settles that child.
    expect(decideChildRun(run("waiting"))).toMatchObject({ kind: "reuse" });
  });

  it("reuses a cancelled child so the cancellation reaches the parent", () => {
    expect(decideChildRun(run("cancelled"))).toMatchObject({ kind: "reuse" });
  });

  it("reuses a child that was created but never advanced", () => {
    // The caller advances it: parking the parent on a run nothing drives would strand both.
    expect(decideChildRun(run("pending"))).toMatchObject({ kind: "reuse" });
  });

  it("parks on a child that is still running instead of refusing it", () => {
    // A running child is one another tick is advancing (a crash-recovery re-entry). Parking on it is the child-driven
    // model's answer and cannot duplicate the call: the child's terminal transition settles this parent.
    expect(decideChildRun(run("running"))).toMatchObject({ kind: "reuse" });
  });

  it("creates a fresh child after a failed attempt", () => {
    expect(decideChildRun(run("failed"))).toEqual({ kind: "create" });
    expect(decideChildRun(null)).toEqual({ kind: "create" });
  });
});
