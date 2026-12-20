import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApprovalParkRecord } from "../approval-park";

vi.mock("./loop", () => ({
  runAgentLoop: vi.fn(),
}));

import type { NativeAgentExecutorDeps } from "./executor";
import { createNativeAgentExecutor } from "./executor";
import { runAgentLoop } from "./loop";

function deps(overrides: Partial<NativeAgentExecutorDeps> = {}): NativeAgentExecutorDeps {
  return {
    secrets: {},
    authorization: {},
    documents: {},
    analytics: {},
    integrations: {},
    aiPipeline: {},
    layout: {},
    content: {},
    runtime: {},
    layoutCollabRooms: {},
    gateway: { generate: vi.fn() },
    modelSpec: "openai/gpt-test",
    ...overrides,
  } as unknown as NativeAgentExecutorDeps;
}

function approvalRequiredResult(toolCallId: string) {
  return {
    stopCause: "approval_required",
    reason: "Tool approval is required before this batch can run: generateLayoutDraft",
    finalText: "",
    messages: [],
    steps: [],
    usage: {
      input: 1,
      output: 1,
      total: 2,
      cacheRead: null,
      cacheWrite: null,
      reasoning: null,
      unknown: [],
      costMicros: null,
      costUnknown: true,
      raw: null,
    },
    chargedTokens: 0,
    attempts: [],
    iterations: 1,
    toolCalls: 0,
    truncated: false,
    approvalRequired: {
      toolCalls: [{ toolCallId, toolName: "generateLayoutDraft", args: {} }],
    },
    hookFailures: [],
  };
}

describe("AR-T1: loop approval park persistence", () => {
  beforeEach(() => {
    vi.mocked(runAgentLoop).mockReset();
  });

  it("persists the provider's real toolCallId on the task park record", async () => {
    vi.mocked(runAgentLoop).mockResolvedValue(approvalRequiredResult("call_provider_42") as never);
    const taskId = "99999999-9999-4999-8999-999999999999";
    const parkForApproval = vi.fn(async () => true);
    const executor = createNativeAgentExecutor(
      deps({
        approvals: {
          approvedTools: vi.fn(async () => ["generateLayoutDraft"]),
          rejectedTools: vi.fn(async () => []),
        },
        taskStatus: { parkForApproval },
      }),
    );

    await expect(
      executor.execute("org-1", "orchestrate", "build it", {
        taskId,
        registeredAgentId: "agent-1",
        agentType: "site_builder",
        allowedTools: ["generateLayoutDraft"],
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "approval" } });

    const park = (parkForApproval.mock.calls[0] as unknown[] | undefined)?.[3] as
      | ApprovalParkRecord
      | undefined;
    expect(park?.toolCalls).toEqual([
      expect.objectContaining({
        toolName: "generateLayoutDraft",
        toolCallId: "call_provider_42",
      }),
    ]);
    expect(park?.toolCalls[0]?.synthetic).toBeUndefined();
    expect(park?.toolCalls[0]?.spanRef?.kind).toBe("approval");
    expect(park?.toolCalls[0]?.spanRef?.attributes.toolCallId).toBe("call_provider_42");
    expect(park?.parkedAt).toBe(park?.toolCalls[0]?.spanRef?.startedAt);
    expect(park?.trace?.runId).toBe(taskId);
  });
});
