// @vitest-environment happy-dom
import type { AgentApprovalRequestDto, AgentTaskDto } from "@noname/contracts";
import { visualEditorShellSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentAssistantBubble } from "./AgentAssistantBubble";

/**
 * The visual editor's right-panel chat stays contextual editing, but a guarded live write now pauses for a
 * per-call effect decision (RFC §9.2). The same grouped card the run workspace uses appears in the bubble.
 */
const LABELS = (
  visualEditorShellSpec as { elements: { shell: { props: Record<string, unknown> } } }
).elements.shell.props;

const TASK: AgentTaskDto = {
  id: "task-1",
  orgId: "org-1",
  type: "orchestrate",
  status: "awaiting_approval",
  prompt: "Change the hero headline",
  input: {},
  output: null,
  error: null,
  model: null,
  providerId: null,
  credentialId: null,
  funding: null,
  tokens: null,
  heartbeatAt: null,
  usageBudgetState: null,
  killSwitch: null,
  registeredAgentId: "agent-1",
  createdBy: null,
  approvedBy: null,
  rejectedBy: null,
  createdAt: "2026-12-21T10:00:00.000Z",
  updatedAt: "2026-12-21T10:01:00.000Z",
};

const APPROVAL: AgentApprovalRequestDto = {
  id: "request-12345678",
  taskId: "task-1",
  runId: "task-1",
  status: "pending",
  createdAt: "2026-12-21T10:00:00.000Z",
  expiresAt: null,
  resolvedAt: null,
  items: [
    {
      id: "item-1",
      requestId: "request-12345678",
      tool: "patchLayoutDraft",
      toolCallId: "call_provider_1",
      argsHash: "sha256:abc",
      argsPreview: { layoutDocumentId: "doc-1" },
      effect: "live_write",
      decision: "pending",
      canDecide: true,
      reason: null,
      decidedBy: null,
      decidedAt: null,
    },
  ],
  canDecide: true,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("editor agent bubble effect approvals", () => {
  it("renders the grouped guarded effect and decides the group from the contextual chat", async () => {
    const onDecideApproval = vi.fn();
    await act(async () => {
      root.render(
        <AgentAssistantBubble
          task={TASK}
          agentLabel="Site builder"
          labels={LABELS as never}
          layoutDocumentId="doc-1"
          onApprove={() => {}}
          onReject={() => {}}
          onUndo={() => {}}
          reviewPending={false}
          approvals={[APPROVAL]}
          onDecideApproval={onDecideApproval}
        />,
      );
    });

    expect(container.textContent).toContain("Effect approval");
    expect(container.textContent).toContain("Live write");
    expect(container.textContent).toContain("doc-1");
    expect(container.textContent).toContain("Waiting for approval");
    const approveAll = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === "Approve all",
    );
    expect(approveAll?.disabled).toBe(false);
    await act(async () => {
      approveAll?.click();
      await Promise.resolve();
    });
    expect(onDecideApproval).toHaveBeenCalledWith(APPROVAL, { approveAll: true });
  });

  it("disables the decision when the viewer cannot decide", async () => {
    await act(async () => {
      root.render(
        <AgentAssistantBubble
          task={TASK}
          agentLabel="Site builder"
          labels={LABELS as never}
          layoutDocumentId="doc-1"
          onApprove={() => {}}
          onReject={() => {}}
          onUndo={() => {}}
          reviewPending={false}
          approvals={[
            {
              ...APPROVAL,
              canDecide: false,
              items: [{ ...APPROVAL.items[0]!, canDecide: false }],
            },
          ]}
        />,
      );
    });

    const approveAll = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === "Approve all",
    );
    expect(approveAll?.disabled).toBe(true);
    expect(container.textContent).toContain(
      "You cannot decide this effect. A reviewer with the effect permission must decide it.",
    );
  });
});
