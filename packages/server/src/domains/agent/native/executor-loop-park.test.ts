import { PERMISSIONS } from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTraceStore, type TraceObservation } from "../../traces";
import { argsHashOf } from "../approval-call";
import { emitApprovalDecisionSpans } from "../approval-park";
import type { AgentApprovalRequestDTO, ApprovalParkInput } from "../ports";

vi.mock("./loop", () => ({
  runAgentLoop: vi.fn(),
}));

import type { NativeAgentExecutorDeps } from "./executor";
import { createNativeAgentExecutor } from "./executor";
import { runAgentLoop } from "./loop";

function deps(overrides: Partial<NativeAgentExecutorDeps> = {}): NativeAgentExecutorDeps {
  return {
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
    model: { providerId: "prov-openai", modelId: "gpt-test" },
    ...overrides,
  } as unknown as NativeAgentExecutorDeps;
}

function approvalRequiredResult(input: {
  toolName: string;
  toolCallId: string;
  args: Record<string, unknown>;
  effect: "external_effect" | "live_write";
}) {
  return {
    stopCause: "approval_required",
    reason: `Tool approval is required before this batch can run: ${input.toolName}`,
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
      toolCalls: [
        {
          toolName: input.toolName,
          toolCallId: input.toolCallId,
          argsHash: argsHashOf(input.args),
          args: input.args,
          argsPreview: input.args,
          effect: input.effect,
        },
      ],
    },
    hookFailures: [],
  };
}

const ARGS = { layoutDocumentId: "doc-1", spec: { root: "root" } };

function guardedInput(taskId: string) {
  return {
    taskId,
    registeredAgentId: "agent-1",
    agentType: null,
    allowedTools: ["patchLayoutDraft"],
    actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
  };
}

describe("AR-AA1: park one request with the concrete guarded call", () => {
  beforeEach(() => {
    vi.mocked(runAgentLoop).mockReset();
  });

  it("stores the provider toolCallId, canonical argsHash, preview and effect", async () => {
    vi.mocked(runAgentLoop).mockResolvedValue(
      approvalRequiredResult({
        toolName: "patchLayoutDraft",
        toolCallId: "call_provider_42",
        args: ARGS,
        effect: "live_write",
      }) as never,
    );
    const taskId = "99999999-9999-4999-8999-999999999999";
    const parkForApproval = vi.fn(async () => true);
    const executor = createNativeAgentExecutor(
      deps({
        approvals: { claimApprovalResume: vi.fn(async () => null) },
        taskStatus: { parkForApproval },
      }),
    );

    await expect(
      executor.execute("org-1", "orchestrate", "build it", guardedInput(taskId)),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "approval" } });

    const park = (parkForApproval.mock.calls[0] as unknown[] | undefined)?.[2] as
      | ApprovalParkInput
      | undefined;
    expect(park?.items).toEqual([
      {
        tool: "patchLayoutDraft",
        toolCallId: "call_provider_42",
        argsHash: argsHashOf(ARGS),
        args: ARGS,
        argsPreview: ARGS,
        effect: "live_write",
      },
    ]);
    expect(park?.transcript).toEqual(expect.any(Array));
    expect(park?.traceContext?.runId).toBe(taskId);
    expect(park?.traceContext?.traceId).toMatch(/^[0-9a-f]{32}$/);
    // No synthetic pre-model marker exists any more.
    expect(JSON.stringify(park)).not.toContain("synthetic");
  });

  it("shares one run trace context and emits one approval span per decided item with real ids", async () => {
    const taskId = "99999999-9999-4999-8999-999999999999";
    const itemId = "77777777-7777-4777-8777-777777777777";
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
      return approvalRequiredResult({
        toolName: "patchLayoutDraft",
        toolCallId: "call_provider_42",
        args: ARGS,
        effect: "live_write",
      }) as never;
    });
    const parkForApproval = vi.fn(async () => true);
    const executor = createNativeAgentExecutor(
      deps({
        trace: store,
        approvals: { claimApprovalResume: vi.fn(async () => null) },
        taskStatus: { parkForApproval },
      }),
    );

    await expect(
      executor.execute("org-1", "orchestrate", "build it", guardedInput(taskId)),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "approval" } });
    await store.flush();

    const park = (parkForApproval.mock.calls[0] as unknown[] | undefined)?.[2] as
      | ApprovalParkInput
      | undefined;
    const runSpan = observations.find((row) => row.kind === "run" && row.name === "agent");
    if (!runSpan || !park?.traceContext) throw new Error("expected run span and trace carrier");
    // No __workflowTrace: the decision span is parented under the same execution's run span.
    expect(park.traceContext.traceId).toBe(runSpan.traceId);
    expect(park.traceContext.spanId).toBe(runSpan.spanId);

    const item = park.items[0];
    if (!item) throw new Error("expected one parked item");
    const parkedAt = new Date(Date.now() - 5_000);
    const decidedAt = new Date();
    const request: AgentApprovalRequestDTO = {
      id: "88888888-8888-4888-8888-888888888888",
      orgId: "org-1",
      taskId,
      runId: taskId,
      status: "resolved",
      createdAt: parkedAt,
      resolvedAt: decidedAt,
      expiresAt: null,
      traceId: park.traceContext.traceId,
      spanId: park.traceContext.spanId,
      traceRootRunId: park.traceContext.rootRunId,
      traceParentRunId: park.traceContext.parentRunId ?? null,
      createdBy: null,
      transcript: null,
      consumedAt: null,
      items: [
        {
          id: itemId,
          requestId: "88888888-8888-4888-8888-888888888888",
          orgId: "org-1",
          taskId,
          tool: item.tool,
          toolCallId: item.toolCallId,
          argsHash: item.argsHash,
          args: item.args,
          argsPreview: item.argsPreview,
          effect: item.effect,
          decision: "approved",
          decidedBy: "user-reviewer",
          decidedAt,
          reason: null,
          createdAt: parkedAt,
        },
      ],
    };
    await emitApprovalDecisionSpans({
      traces: store,
      orgId: "org-1",
      request,
      decidedItemIds: [itemId],
    });
    await store.flush();
    const approvalSpan = observations.find((row) => row.kind === "approval");
    expect(approvalSpan?.traceId).toBe(runSpan.traceId);
    expect(approvalSpan?.parentSpanId).toBe(runSpan.spanId);
    expect(approvalSpan?.approvalId).toBe(itemId);
    expect(approvalSpan?.toolCallId).toBe("call_provider_42");
    expect(approvalSpan?.toolName).toBe("patchLayoutDraft");
    expect(approvalSpan?.approvalDecision).toBe("approved");
    // Real park â†’ decision duration, not a fabricated instant.
    expect(approvalSpan?.durationMs).toBeGreaterThanOrEqual(4_000);
    expect(JSON.parse(approvalSpan?.metadataJson ?? "{}")).toMatchObject({
      argsHash: item.argsHash,
    });
  });
});
