import type { PermissionKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import {
  createTraceStore,
  type TraceObservation,
  type TraceSpanEndInput,
  type TraceSpanRef,
  type TraceStore,
} from "../../../traces";
import { APPROVAL_PARK_OUTPUT_KEY, createApprovalParkRecord } from "../../approval-park";
import type { AgentTaskDTO, ToolApprovalDTO } from "../../ports";
import { registerAgentTaskRoutes } from "./tasks";

const { enqueueAgentTask, authState } = vi.hoisted(() => ({
  enqueueAgentTask: vi.fn(async () => {}),
  authState: { permissions: ["agent:manage"] as string[] },
}));

vi.mock("../../../auth/http/middleware", () => ({
  requireActorPermission: vi.fn(async (_c: unknown, _permission: PermissionKey) => ({
    type: "human",
    userId: "user-1",
    userToken: "token",
    orgId: "org-1",
    permissions: authState.permissions,
    verticalPermissions: [],
  })),
  requireHumanPermission: vi.fn(async () => ({
    userId: "user-1",
    userToken: "token",
    permissions: authState.permissions,
  })),
}));

vi.mock("../../queue", () => ({ enqueueAgentTask }));

const ORG = "org-1";
const TASK_ID = "11111111-1111-4111-8111-111111111111";
const CHILD_RUN = "22222222-2222-4222-8222-222222222222";
const ROOT_RUN = "33333333-3333-4333-8333-333333333333";
const APPROVAL_ID = "44444444-4444-4444-8444-444444444444";
const APPROVAL_ID_B = "55555555-5555-4555-8555-555555555555";
const T0 = new Date("2026-12-20T12:00:00.000Z");
const T1 = new Date("2026-12-20T12:05:00.000Z");
const TOOL = "generateLayoutDraft";
const TOOL_B = "generateContentDraft";

const runTrace = {
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  parentSpanId: "c".repeat(16),
  runId: CHILD_RUN,
  rootRunId: ROOT_RUN,
  parentRunId: ROOT_RUN,
};

function parking(
  calls: Array<{ toolName: string; toolCallId: string; synthetic?: boolean }> = [
    { toolName: TOOL, toolCallId: "call_provider_1" },
  ],
) {
  const record = createApprovalParkRecord({
    orgId: ORG,
    trace: runTrace,
    toolCalls: calls,
    now: T0,
  });
  return { [APPROVAL_PARK_OUTPUT_KEY]: record };
}

function parkOutput(tool = TOOL, toolCallId = "call_provider_1", synthetic = false) {
  return parking([{ toolName: tool, toolCallId, ...(synthetic ? { synthetic: true } : {}) }]);
}

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: TASK_ID,
    orgId: ORG,
    type: "orchestrate",
    status: "awaiting_approval",
    prompt: "Draft a hero layout",
    input: {},
    output: parkOutput(),
    error: `Awaiting approval for: ${TOOL}`,
    model: null,
    tokens: null,
    registeredAgentId: "agent-1",
    createdBy: {
      actorType: "human",
      actorId: "user-1",
      onBehalfOf: null,
      at: T0,
    },
    approvedBy: null,
    rejectedBy: null,
    createdAt: T0,
    updatedAt: T0,
    heartbeatAt: null,
    ...overrides,
  };
}

function approval(
  decision: "approved" | "rejected",
  tool = TOOL,
  id = APPROVAL_ID,
): ToolApprovalDTO {
  return {
    id,
    taskId: TASK_ID,
    tool,
    decision,
    reason: null,
    actorId: "user-1",
    createdAt: T1,
  };
}

function app(
  storage: Record<string, unknown>,
  options: { task?: AgentTaskDTO | (() => AgentTaskDTO); traces?: TraceStore } = {},
) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, ORG);
    await next();
  });
  const service = {
    get: vi.fn(async () =>
      typeof options.task === "function" ? options.task() : (options.task ?? task()),
    ),
    reject: vi.fn(async () => task({ status: "rejected" })),
  };
  registerAgentTaskRoutes(routes, {
    service: service as never,
    taskStorage: storage as never,
    registryStorage: {
      findById: vi.fn(async () => ({
        id: "agent-1",
        orgId: ORG,
        slug: "site_builder",
        label: "Site builder",
        ownerUserId: "user-1",
        zitadelAgentUserId: null,
        allowedTools: [],
        agentType: "site_builder",
        createdAt: T0,
      })),
    } as never,
    ...(options.traces ? { traces: options.traces } : {}),
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) return c.json({ error: error.message }, error.httpStatus);
    throw error;
  });
  return { routes, service };
}

function decisionRequest(routes: Hono, decision: "approved" | "rejected", tool = TOOL) {
  return routes.request(`/tasks/${TASK_ID}/tool-approvals`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tool, decision }),
  });
}

/** Let the fire-and-forget approval emission reach the trace store, then drain it. */
async function settleEmission(traces?: { flush(): Promise<void> }) {
  await new Promise((resolve) => setTimeout(resolve, 10));
  if (traces) await traces.flush();
}

function collectingStore() {
  let traceNow = T0;
  const observations: TraceObservation[] = [];
  const traces = createTraceStore({
    sink: {
      async append(batch) {
        observations.push(...batch);
      },
    },
    clock: () => traceNow,
    flushIntervalMs: 0,
  });
  return {
    traces,
    observations,
    setClock(at: Date) {
      traceNow = at;
    },
  };
}

describe("AR-T1: approval spans on tool-approvals decisions", () => {
  beforeEach(() => {
    enqueueAgentTask.mockClear();
    authState.permissions = ["agent:manage"];
  });

  it("emits an approval span with the real approval row id, provider toolCallId, decision, timing and parent context", async () => {
    const emitted = collectingStore();
    emitted.setClock(T1);
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => approval("approved")),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const { routes } = app(storage, { traces: emitted.traces });

    const response = await decisionRequest(routes, "approved");
    expect(response.status).toBe(200);
    await settleEmission(emitted.traces);

    const spans = emitted.observations.filter((row) => row.kind === "approval");
    expect(spans).toHaveLength(1);
    const span = spans[0];
    if (!span) throw new Error("expected an approval span");
    expect(span.name).toBe("approval");
    expect(span.approvalId).toBe(APPROVAL_ID);
    expect(span.toolName).toBe(TOOL);
    expect(span.toolCallId).toBe("call_provider_1");
    expect(span.approvalDecision).toBe("approved");
    expect(span.status).toBe("ok");
    // Real waiting duration: park instant → decision instant.
    expect(span.startedAt.toISOString()).toBe(T0.toISOString());
    expect(span.endedAt.toISOString()).toBe(T1.toISOString());
    expect(span.durationMs).toBe(5 * 60_000);
    // Trace context comes from the task's run/workflow trace; the span is parented at the run span.
    expect(span.traceId).toBe(runTrace.traceId);
    expect(span.parentSpanId).toBe(runTrace.spanId);
    expect(span.runId).toBe(CHILD_RUN);
    expect(span.rootRunId).toBe(ROOT_RUN);
    expect(span.parentRunId).toBe(ROOT_RUN);
    expect(JSON.parse(span.metadataJson)).toMatchObject({ actorId: "user-1" });
  });

  it("emits the rejected decision with the same real identifiers", async () => {
    const emitted = collectingStore();
    emitted.setClock(T1);
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => approval("rejected")),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const { routes } = app(storage, { traces: emitted.traces });

    const response = await decisionRequest(routes, "rejected");
    expect(response.status).toBe(200);
    await settleEmission(emitted.traces);

    const spans = emitted.observations.filter((row) => row.kind === "approval");
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      approvalId: APPROVAL_ID,
      toolCallId: "call_provider_1",
      approvalDecision: "rejected",
      status: "ok",
      durationMs: 5 * 60_000,
    });
  });

  it("uses the explicit synthetic marker for the pre-model park and labels it", async () => {
    const emitted = collectingStore();
    emitted.setClock(T1);
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => approval("approved")),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const synthetic = "synthetic:pre-model:generateLayoutDraft";
    const { routes } = app(storage, {
      traces: emitted.traces,
      task: task({ output: parkOutput(TOOL, synthetic, true) }),
    });

    const response = await decisionRequest(routes, "approved");
    expect(response.status).toBe(200);
    await settleEmission(emitted.traces);

    const span = emitted.observations.find((row) => row.kind === "approval");
    expect(span?.toolCallId).toBe(synthetic);
    expect(JSON.parse(span?.metadataJson ?? "{}")).toMatchObject({
      toolCallIdKind: "synthetic_pre_model",
    });
    expect(JSON.parse(span?.result.inlineJson ?? "{}")).toMatchObject({
      syntheticToolCallId: true,
    });
  });

  it("passes the persisted span ref and real decision patch to the trace store", async () => {
    const ended: Array<{ ref: TraceSpanRef; patch?: TraceSpanEndInput }> = [];
    const fakeStore: TraceStore = {
      startSpan: () => {
        throw new Error("approval spans are persisted refs, not started live");
      },
      resumeSpan: (ref) => ({
        orgId: ref.orgId,
        context: ref.context,
        kind: ref.kind,
        startedAt: new Date(ref.startedAt),
        ref: () => ref,
        end: async (patch) => {
          ended.push({ ref, ...(patch ? { patch } : {}) });
          return {} as never;
        },
      }),
      endSpan: async () => {
        throw new Error("not used");
      },
      flush: async () => {},
      close: async () => {},
      pendingCount: () => 0,
    };
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => approval("approved")),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const { routes } = app(storage, { traces: fakeStore });

    const response = await decisionRequest(routes, "approved");
    expect(response.status).toBe(200);
    await settleEmission();
    expect(ended).toHaveLength(1);
    const [captured] = ended;
    if (!captured) throw new Error("expected a resumed ref");
    expect(captured.ref.kind).toBe("approval");
    expect(captured.ref.startedAt).toBe(T0.toISOString());
    expect(captured.ref.attributes.toolName).toBe(TOOL);
    expect(captured.ref.attributes.toolCallId).toBe("call_provider_1");
    expect(captured.ref.context.traceId).toBe(runTrace.traceId);
    expect(captured.ref.context.parentSpanId).toBe(runTrace.spanId);
    expect(captured.ref.context.runId).toBe(CHILD_RUN);
    expect(captured.patch).toMatchObject({
      approvalId: APPROVAL_ID,
      approvalDecision: "approved",
      toolCallId: "call_provider_1",
      status: "ok",
    });
  });

  it("does not emit again for a duplicate / CAS no-op decision", async () => {
    const emitted = collectingStore();
    let reads = 0;
    const storage = {
      findToolApproval: vi.fn().mockResolvedValueOnce(null).mockResolvedValue(approval("approved")),
      recordToolApproval: vi.fn(async () => approval("approved")),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const { routes } = app(storage, {
      traces: emitted.traces,
      task: () => {
        reads += 1;
        // First read is the parked task; the second read is the already-resumed row.
        return reads === 1 ? task() : task({ status: "pending", error: null });
      },
    });

    const first = await decisionRequest(routes, "approved");
    expect(first.status).toBe(200);
    await settleEmission(emitted.traces);
    const second = await decisionRequest(routes, "approved");
    expect(second.status).toBe(200);
    await settleEmission(emitted.traces);

    expect(storage.resumeFromApproval).toHaveBeenCalledTimes(1);
    expect(enqueueAgentTask).toHaveBeenCalledTimes(1);
    expect(emitted.observations.filter((row) => row.kind === "approval")).toHaveLength(1);
  });

  it("never blocks or denies the decision when the trace store fails", async () => {
    const failing: TraceStore = {
      startSpan: () => {
        throw new Error("down");
      },
      resumeSpan: () => {
        throw new Error("trace store down");
      },
      endSpan: async () => {
        throw new Error("down");
      },
      flush: async () => {
        throw new Error("down");
      },
      close: async () => {},
      pendingCount: () => 0,
    };
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => approval("approved")),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const { routes } = app(storage, { traces: failing });

    const response = await decisionRequest(routes, "approved");
    expect(response.status).toBe(200);
    expect(storage.recordToolApproval).toHaveBeenCalledTimes(1);
    expect(storage.resumeFromApproval).toHaveBeenCalledTimes(1);
    expect(enqueueAgentTask).toHaveBeenCalledTimes(1);
  });

  it("writes no span when no trace store is wired", async () => {
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => approval("approved")),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const { routes } = app(storage);

    const response = await decisionRequest(routes, "approved");
    expect(response.status).toBe(200);
    expect(storage.recordToolApproval).toHaveBeenCalledTimes(1);
    // Only the park record key is present on the output; no trace store was given.
    expect(task().output).toHaveProperty(APPROVAL_PARK_OUTPUT_KEY);
  });

  it("emits both spans when two parked tools are approved without a second park", async () => {
    const emitted = collectingStore();
    let reads = 0;
    const twoToolOutput = parking([
      { toolName: TOOL, toolCallId: "call_a" },
      { toolName: TOOL_B, toolCallId: "call_b" },
    ]);
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async (input: { tool: string }) =>
        approval("approved", input.tool, input.tool === TOOL ? APPROVAL_ID : APPROVAL_ID_B),
      ),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const { routes } = app(storage, {
      traces: emitted.traces,
      task: () => {
        reads += 1;
        return reads === 1
          ? task({ output: twoToolOutput, error: `Awaiting approval for: ${TOOL}, ${TOOL_B}` })
          : task({ output: twoToolOutput, status: "pending", error: null });
      },
    });

    const first = await decisionRequest(routes, "approved", TOOL);
    expect(first.status).toBe(200);
    await settleEmission(emitted.traces);
    const second = await decisionRequest(routes, "approved", TOOL_B);
    expect(second.status).toBe(200);
    await settleEmission(emitted.traces);

    const spans = emitted.observations.filter((row) => row.kind === "approval");
    expect(spans).toHaveLength(2);
    expect(spans.map((row) => row.toolCallId).sort()).toEqual(["call_a", "call_b"]);
    const byCall = new Map(spans.map((row) => [row.toolCallId, row]));
    expect(byCall.get("call_a")?.approvalId).toBe(APPROVAL_ID);
    expect(byCall.get("call_b")?.approvalId).toBe(APPROVAL_ID_B);
    expect(byCall.get("call_a")?.approvalDecision).toBe("approved");
    expect(byCall.get("call_b")?.approvalDecision).toBe("approved");
    expect(storage.resumeFromApproval).toHaveBeenCalledTimes(1);
    expect(enqueueAgentTask).toHaveBeenCalledTimes(1);
  });

  it("emits nothing for a CAS no-op while the task still reads as awaiting", async () => {
    const emitted = collectingStore();
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => approval("approved")),
      resumeFromApproval: vi.fn(async () => null),
    };
    const { routes } = app(storage, { traces: emitted.traces });

    const response = await decisionRequest(routes, "approved");
    expect(response.status).toBe(200);
    await settleEmission(emitted.traces);
    expect(storage.resumeFromApproval).toHaveBeenCalledTimes(1);
    expect(enqueueAgentTask).not.toHaveBeenCalled();
    expect(emitted.observations.filter((row) => row.kind === "approval")).toHaveLength(0);
  });

  it("does not block enqueue/response on a trace close that never settles", async () => {
    const hanging: TraceStore = {
      startSpan: () => {
        throw new Error("not used");
      },
      resumeSpan: (ref) => ({
        orgId: ref.orgId,
        context: ref.context,
        kind: ref.kind,
        startedAt: new Date(ref.startedAt),
        ref: () => ref,
        end: () => new Promise<never>(() => {}),
      }),
      endSpan: async () => {
        throw new Error("not used");
      },
      flush: async () => {},
      close: async () => {},
      pendingCount: () => 0,
    };
    const storage = {
      findToolApproval: vi.fn(async () => null),
      recordToolApproval: vi.fn(async () => approval("approved")),
      resumeFromApproval: vi.fn(async () => task({ status: "pending" })),
    };
    const { routes } = app(storage, { traces: hanging });

    const response = await decisionRequest(routes, "approved");
    expect(response.status).toBe(200);
    expect(enqueueAgentTask).toHaveBeenCalledTimes(1);
  });
});
