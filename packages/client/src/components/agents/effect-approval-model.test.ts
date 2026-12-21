import type { AgentApprovalRequestDto } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  approvalItemArgsText,
  approvalItemTarget,
  guardedApprovalRequests,
  isOpenApprovalRequest,
  pendingApprovalItems,
  shortRequestId,
} from "./effect-approval-model";

function request(overrides: Partial<AgentApprovalRequestDto> = {}): AgentApprovalRequestDto {
  return {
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
        argsPreview: { layoutDocumentId: "doc-1", spec: { root: "root" } },
        effect: "live_write",
        decision: "pending",
        canDecide: true,
        reason: null,
        decidedBy: null,
        decidedAt: null,
      },
    ],
    canDecide: true,
    ...overrides,
  };
}

describe("effect approval projection", () => {
  it("filters legacy proposal rows out of the consent surface", () => {
    const legacy = request({
      id: "legacy-request",
      items: [
        {
          id: "legacy-item",
          requestId: "legacy-request",
          tool: "generateLayoutDraft",
          toolCallId: "legacy:item",
          argsHash: "legacy:unbound",
          argsPreview: {},
          effect: "legacy",
          decision: "pending",
          canDecide: true,
          reason: null,
          decidedBy: null,
          decidedAt: null,
        },
      ],
    });
    const mixed = request({
      id: "mixed",
      items: [
        ...request().items,
        {
          id: "legacy-item-2",
          requestId: "mixed",
          tool: "generateContentDraft",
          toolCallId: "legacy:item-2",
          argsHash: "legacy:unbound",
          argsPreview: {},
          effect: "legacy",
          decision: "pending",
          canDecide: true,
          reason: null,
          decidedBy: null,
          decidedAt: null,
        },
      ],
    });

    const guarded = guardedApprovalRequests([legacy, mixed]);
    expect(guarded.map((entry) => entry.id)).toEqual(["mixed"]);
    expect(guarded[0]?.items.map((item) => item.id)).toEqual(["item-1"]);
  });

  it("keeps a multi-call park as one grouped request", () => {
    const grouped = request({
      items: [
        ...request().items,
        {
          id: "item-2",
          requestId: "mixed",
          tool: "nango_trigger",
          toolCallId: "call_provider_2",
          argsHash: "sha256:def",
          argsPreview: { integrationId: "crm", action: "createLead" },
          effect: "external_effect",
          decision: "pending",
          canDecide: false,
          reason: null,
          decidedBy: null,
          decidedAt: null,
        },
      ],
    });
    expect(guardedApprovalRequests([grouped])).toHaveLength(1);
    expect(pendingApprovalItems(grouped)).toHaveLength(2);
    expect(isOpenApprovalRequest(grouped)).toBe(true);
    expect(isOpenApprovalRequest({ status: "resolved" })).toBe(false);
  });

  it("reads a human target from the bounded preview and serializes the full preview", () => {
    expect(approvalItemTarget({ templateName: "home", locale: "en-US" })).toBe("home");
    expect(approvalItemTarget({ target: 3 })).toBe("3");
    expect(approvalItemTarget({ unrelated: "x" })).toBeNull();
    expect(approvalItemArgsText({ a: 1 })).toBe('{\n  "a": 1\n}');
  });

  it("shortens request ids only for display", () => {
    expect(shortRequestId("request-12345678")).toBe("request-");
    expect(shortRequestId("short")).toBe("short");
  });
});
