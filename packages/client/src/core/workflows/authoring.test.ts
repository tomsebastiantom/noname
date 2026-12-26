import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { workflowAuthoringGate } from "./authoring";

describe("workflowAuthoringGate", () => {
  it("gives an admin both draft and publish authority", () => {
    expect(
      workflowAuthoringGate([PERMISSIONS.WORKFLOWS_DRAFT, PERMISSIONS.RUNTIME_DEFINE]),
    ).toEqual({
      canDraft: true,
      canPublish: true,
      canReadRuns: false,
    });
  });

  it("keeps a draft-only editor from seeing publish or start", () => {
    const gate = workflowAuthoringGate(["workflows:draft", "runtime:read"]);
    expect(gate.canDraft).toBe(true);
    expect(gate.canPublish).toBe(false);
    expect(gate.canReadRuns).toBe(true);
  });

  it("gives a runtime:define session publish without a draft capability", () => {
    const gate = workflowAuthoringGate(["runtime:define"]);
    expect(gate.canDraft).toBe(false);
    expect(gate.canPublish).toBe(true);
  });

  it("treats runtime:read alone as read-only", () => {
    const gate = workflowAuthoringGate(["runtime:read"]);
    expect(gate.canDraft).toBe(false);
    expect(gate.canPublish).toBe(false);
    expect(gate.canReadRuns).toBe(true);
  });
});
