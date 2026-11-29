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

  it("refuses to duplicate a child that is still running", () => {
    expect(decideChildRun(run("running"))).toEqual({ kind: "refuse" });
  });

  it("creates a fresh child after a failed attempt", () => {
    expect(decideChildRun(run("failed"))).toEqual({ kind: "create" });
    expect(decideChildRun(null)).toEqual({ kind: "create" });
  });
});
