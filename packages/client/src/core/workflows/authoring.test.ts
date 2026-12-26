import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import {
  workflowAuthoringGate,
  workflowEditorAffordances,
  workflowHistoryAffordances,
  workflowListAffordances,
} from "./authoring";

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

describe("workflowEditorAffordances", () => {
  const gateFor = (...permissions: string[]) => workflowAuthoringGate(permissions);

  it("hides Publish and AI from a draft-only session, while keeping edit, save and copy", () => {
    const affordances = workflowEditorAffordances(
      gateFor("workflows:draft", "runtime:read"),
      false,
    );
    expect(affordances).toMatchObject({
      canEditDraft: true,
      canSaveDraft: true,
      canPublish: false,
      canShowAi: false,
      canShowRunHistory: true,
      canShowStartRun: false,
      canCopyAsWorkflow: true,
    });
  });

  it("hides copy and editing from a runtime:define session that has no draft capability", () => {
    // The server's writer accepts runtime:define (human) for publish; the editor must keep Publish available but not
    // pretend the session can edit a draft (`workflows:draft` absent).
    const affordances = workflowEditorAffordances(gateFor("runtime:define", "runtime:read"), false);
    expect(affordances).toMatchObject({
      canEditDraft: false,
      canSaveDraft: false,
      canPublish: true,
      canShowAi: false,
      canShowRunHistory: true,
      canShowStartRun: true,
      canCopyAsWorkflow: false,
    });
  });

  it("hides Publish, copy and AI from a read-only runtime session", () => {
    const affordances = workflowEditorAffordances(gateFor("runtime:read"), false);
    expect(affordances).toMatchObject({
      canEditDraft: false,
      canSaveDraft: false,
      canPublish: false,
      canShowAi: false,
      canShowRunHistory: true,
      canShowStartRun: false,
      canCopyAsWorkflow: false,
    });
  });

  it("keeps a generated workflow read-only but lets a drafter copy it", () => {
    const affordances = workflowEditorAffordances(
      gateFor("workflows:draft", "runtime:define", "runtime:read"),
      true,
    );
    expect(affordances).toEqual({
      canEditDraft: false,
      canSaveDraft: false,
      canPublish: false,
      canShowAi: false,
      canShowRunHistory: false,
      canShowStartRun: false,
      canCopyAsWorkflow: true,
    });
  });

  it("shows AI and publish only when both capabilities are present", () => {
    const admin = workflowEditorAffordances(
      gateFor("workflows:draft", "runtime:define", "runtime:read"),
      false,
    );
    expect(admin).toMatchObject({
      canEditDraft: true,
      canSaveDraft: true,
      canPublish: true,
      canShowAi: true,
      canShowRunHistory: true,
      canShowStartRun: true,
      canCopyAsWorkflow: true,
    });
    // A publish-only session must not see AI: Apply mutates the local draft, which it cannot save or publish safely.
    expect(workflowEditorAffordances(gateFor("runtime:define"), false).canShowAi).toBe(false);
  });
});

describe("workflowHistoryAffordances", () => {
  const gateFor = (...permissions: string[]) => workflowAuthoringGate(permissions);
  const history = (...permissions: string[]) =>
    workflowHistoryAffordances(workflowEditorAffordances(gateFor(...permissions), false));

  it("gates Restore/Copy on workflows:draft and Retire on runtime:define", () => {
    expect(history("workflows:draft", "runtime:read")).toEqual({
      canRestore: true,
      canCopy: true,
      canRetire: false,
    });
    expect(history("runtime:read")).toEqual({
      canRestore: false,
      canCopy: false,
      canRetire: false,
    });
    expect(history("runtime:define")).toEqual({
      canRestore: false,
      canCopy: false,
      canRetire: true,
    });
    expect(history("workflows:draft", "runtime:define", "runtime:read")).toEqual({
      canRestore: true,
      canCopy: true,
      canRetire: true,
    });
  });
});

describe("workflowListAffordances", () => {
  it("gates New and copy on workflows:draft and run history on runtime:read", () => {
    expect(
      workflowListAffordances(workflowAuthoringGate(["workflows:draft", "runtime:read"])),
    ).toEqual({ canCreate: true, canCopy: true, canViewRuns: true });
    expect(workflowListAffordances(workflowAuthoringGate(["runtime:read"]))).toEqual({
      canCreate: false,
      canCopy: false,
      canViewRuns: true,
    });
    expect(workflowListAffordances(workflowAuthoringGate(["runtime:define"]))).toEqual({
      canCreate: false,
      canCopy: false,
      canViewRuns: false,
    });
  });
});
