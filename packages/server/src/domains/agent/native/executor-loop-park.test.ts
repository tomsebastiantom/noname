import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTraceStore, type TraceObservation } from "../../traces";
import type { ApprovalParkRecord } from "../ports";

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

  it("shares one top-level run trace context between the run span and the approval span", async () => {
    const taskId = "99999999-9999-4999-8999-999999999999";
    const approvalId = "77777777-7777-4777-8777-777777777777";
    const observations: TraceObservation[] = [];
    const store = createTraceStore({
      sink: {
        async append(batch) {
          observations.push(...batch);
        },
      },
      flushIntervalMs: 0,
    });
    vi.mocked(runAgentLoop).mockImplementation(async (options) => {
      const runSpan = options.tracer?.startRun?.({
        orgId: "org-1",
        runId: taskId,
        agentType: "site_builder",
        registeredAgentId: null,
      });
      await runSpan?.end({ status: "ok" });
      return approvalRequiredResult("call_provider_42") as never;
    });
    const parkForApproval = vi.fn(async () => true);
    const executor = createNativeAgentExecutor(
      deps({
        trace: store,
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
    await store.flush();

    const park = (parkForApproval.mock.calls[0] as unknown[] | undefined)?.[3] as
      | ApprovalParkRecord
      | undefined;
    const call = park?.toolCalls[0];
    const runSpan = observations.find((row) => row.kind === "run" && row.name === "agent");
    if (!runSpan || !park?.trace || !call?.spanRef)
      throw new Error("expected run span and park ref");
    // No __workflowTrace: the approval span is parented under the same execution's run span.
    expect(park.trace.traceId).toBe(runSpan.traceId);
    expect(park.trace.spanId).toBe(runSpan.spanId);
    expect(call.spanRef.context.traceId).toBe(runSpan.traceId);
    expect(call.spanRef.context.parentSpanId).toBe(runSpan.spanId);

    await store.resumeSpan(call.spanRef).end({
      status: "ok",
      approvalId,
      approvalDecision: "approved",
      toolCallId: "call_provider_42",
    });
    await store.flush();
    const approvalSpan = observations.find((row) => row.kind === "approval");
    expect(approvalSpan?.traceId).toBe(runSpan.traceId);
    expect(approvalSpan?.parentSpanId).toBe(runSpan.spanId);
    expect(approvalSpan?.approvalId).toBe(approvalId);
    expect(approvalSpan?.toolCallId).toBe("call_provider_42");
  });
});
