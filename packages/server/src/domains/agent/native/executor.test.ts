import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { AgentGenerationInvalidError } from "../../ai-generation/errors";
import { createModelGateway } from "../../llm";
import { normalizeProviderUsage } from "../../llm/runtime";
import { createTraceStore, type TraceObservation } from "../../traces";
import { argsHashOf } from "../approval-call";
import type { AgentApprovalItemDTO, ApprovalResumeClaim } from "../ports";
import {
  createNativeAgentExecutor,
  type NativeAgentExecutorDeps,
  resolveNativeRunTraceContext,
} from "./executor";
import {
  type ModelCallInput,
  type ModelGateway,
  ModelGatewayError,
  type ModelOutput,
  ModelTransportError,
} from "./types";

function gatewayReturning(
  text: string,
  usage = { input: 4, output: 3, total: 7 },
): ModelGateway & {
  requests: ModelCallInput[];
} {
  const requests: ModelCallInput[] = [];
  return {
    requests,
    async generate(request) {
      requests.push(request);
      const startedAt = Date.now();
      await request.lifecycle?.beforeAttempt?.({
        attempt: 1,
        maxAttempts: 1,
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        startedAt,
      });
      const normalized = normalizeProviderUsage({
        inputTokens: usage.input,
        outputTokens: usage.output,
        totalTokens: usage.total,
      });
      const outcome = {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        attempt: 1,
        status: "ok" as const,
        usage: normalized,
        finishReason: "stop",
        durationMs: 1,
      };
      await request.lifecycle?.afterAttempt?.(outcome);
      return {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        message: { role: "assistant", content: [{ type: "text", text }] },
        finishReason: "stop",
        usage: normalized,
        attempts: [outcome],
      } satisfies ModelOutput;
    },
  };
}

/** A scripted gateway: each entry is one response with optional tool calls. */
function gatewayScript(
  script: Array<{
    calls?: Array<{ id: string; name: string; args?: Record<string, unknown> }>;
    text?: string;
  }>,
): ModelGateway & { requests: ModelCallInput[] } {
  const requests: ModelCallInput[] = [];
  let index = 0;
  return {
    requests,
    async generate(request) {
      requests.push(request);
      const entry = script[index++] ?? { text: "done" };
      const startedAt = Date.now();
      await request.lifecycle?.beforeAttempt?.({
        attempt: 1,
        maxAttempts: 1,
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        startedAt,
      });
      const normalized = normalizeProviderUsage({
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
      });
      const outcome = {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        attempt: 1,
        status: "ok" as const,
        usage: normalized,
        finishReason: entry.calls?.length ? ("tool-calls" as const) : ("stop" as const),
        durationMs: 1,
      };
      await request.lifecycle?.afterAttempt?.(outcome);
      const content: ModelOutput["message"]["content"] = [];
      if (entry.text !== undefined) content.push({ type: "text", text: entry.text });
      for (const call of entry.calls ?? []) {
        content.push({
          type: "tool_call",
          toolCallId: call.id,
          toolName: call.name,
          args: call.args ?? {},
        });
      }
      return {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        message: { role: "assistant", content },
        finishReason: outcome.finishReason,
        usage: normalized,
        attempts: [outcome],
      };
    },
  };
}

function resumeClaim(
  transcript: ApprovalResumeClaim["transcript"],
  items: Array<
    Partial<AgentApprovalItemDTO> & {
      tool: string;
      toolCallId: string;
      args: unknown;
      argsHash: string;
      decision: "approved" | "rejected" | "expired";
    }
  >,
): ApprovalResumeClaim {
  return {
    requestId: "request-1",
    transcript,
    toolCallsUsed: 0,
    items: items.map((item, index) => ({
      id: `item-${index + 1}`,
      requestId: "request-1",
      orgId: "org-1",
      taskId: "task-1",
      argsPreview: {},
      effect: "live_write",
      decidedBy: "user-reviewer",
      decidedAt: new Date(),
      reason: null,
      createdAt: new Date(),
      ...item,
    })) as AgentApprovalItemDTO[],
  };
}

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
    gateway: gatewayReturning("done"),
    model: { providerId: "prov-openai", modelId: "gpt-test" },
    ...overrides,
  } as unknown as NativeAgentExecutorDeps;
}

function runInput(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-1",
    registeredAgentId: "agent-1",
    agentType: "site_builder",
    agentSlug: "site-builder-one",
    onBehalfOf: "user-1",
    allowedTools: [],
    ...overrides,
  };
}

describe("AR-C1 native executor", () => {
  it("uses the D1-carried workflow child trace as the run context, not as a parent", () => {
    const childRun = "33333333-3333-4333-8333-333333333333";
    const parentRun = "44444444-4444-4444-8444-444444444444";
    const carried = {
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      parentSpanId: "c".repeat(16),
      runId: childRun,
      rootRunId: parentRun,
      parentRunId: parentRun,
    };
    const resolved = resolveNativeRunTraceContext({ taskId: childRun, workflowTrace: carried });
    expect(resolved).toMatchObject({
      traceId: carried.traceId,
      spanId: carried.spanId,
      parentSpanId: carried.parentSpanId,
      runId: childRun,
      rootRunId: parentRun,
      parentRunId: parentRun,
    });
    expect(
      resolveNativeRunTraceContext({
        taskId: "55555555-5555-4555-8555-555555555555",
        workflowTrace: carried,
      }),
    ).toBeNull();
    const root = resolveNativeRunTraceContext({ taskId: childRun, workflowTrace: null });
    expect(root?.runId).toBe(childRun);
    expect(root?.rootRunId).toBe(childRun);
  });

  it("writes workflow-child spans under the carried D1 trace instead of failing parent validation", async () => {
    const childRun = "33333333-3333-4333-8333-333333333333";
    const parentRun = "44444444-4444-4444-8444-444444444444";
    const carried = {
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      parentSpanId: "c".repeat(16),
      runId: childRun,
      rootRunId: parentRun,
      parentRunId: parentRun,
    };
    const observations: TraceObservation[] = [];
    const store = createTraceStore({
      sink: {
        async append(batch) {
          observations.push(...batch);
        },
      },
      flushIntervalMs: 0,
    });
    const executor = createNativeAgentExecutor(
      deps({ gateway: gatewayReturning("done"), trace: store }),
    );
    await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      runInput({
        taskId: childRun,
        registeredAgentId: "66666666-6666-4666-8666-666666666666",
        __workflowTrace: carried,
      }),
    );
    await store.flush();
    await store.close();
    const runSpan = observations.find((entry) => entry.kind === "run");
    expect(runSpan?.traceId).toBe(carried.traceId);
    expect(runSpan?.runId).toBe(childRun);
    expect(runSpan?.parentRunId).toBe(parentRun);
    expect(runSpan?.parentSpanId).toBe(carried.parentSpanId);
  });

  it("declares orchestrate only and returns the worker's AgentToolResult shape with stop cause", async () => {
    const gateway = gatewayReturning("Built the page");
    const executor = createNativeAgentExecutor(deps({ gateway }));
    expect(executor.handles("orchestrate")).toBe(true);
    expect(executor.handles("generate_layout")).toBe(false);

    const progress: unknown[] = [];
    const result = await executor.execute("org-1", "orchestrate", "build it", runInput(), {
      onProgress: async (output) => {
        progress.push(output);
      },
    });
    expect(progress).toHaveLength(1);
    expect(result.output).toMatchObject({
      summary: "Built the page",
      stoppedReason: "completed",
      stopCause: "model_finished",
      steps: [],
    });
    expect(result.model).toBe("gpt-test");
    expect(result.tokens).toBe(7);
    expect(gateway.requests).toHaveLength(1);
  });

  it("gives the typed prompt the tenant's registered content types and locales from storage", async () => {
    const gateway = gatewayReturning("done");
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        documents: {
          findContentTypes: vi.fn(async () => [
            {
              id: "type-1",
              orgId: "org-1",
              name: "page",
              schema: { fields: [{ key: "SCHEMA_SECRET_FIELD", type: "text" }] },
              data: { body: "CONTENT_BODY_SECRET" },
            },
          ]),
          getTenantSettings: vi.fn(async () => ({
            locales: ["en-US", "fr-CA"],
            defaultLocale: "en-US",
          })),
        } as never,
      }),
    );

    await executor.execute("org-1", "orchestrate", "build it", runInput());

    const system = JSON.stringify(
      gateway.requests[0]?.messages.find((message) => message.role === "system"),
    );
    expect(system).toContain("label=");
    expect(system).toContain("tenant-vocabulary");
    expect(system).toContain("page");
    expect(system).toContain("fr-CA");
    expect(system).toContain("defaultLocale");
    // Content-type schemas and content bodies are never part of the prompt vocabulary.
    expect(system).not.toContain("CONTENT_BODY_SECRET");
    expect(system).not.toContain("SCHEMA_SECRET_FIELD");
  });

  it("starts the run when tenant vocabulary storage is unavailable", async () => {
    const gateway = gatewayReturning("done");
    const findContentTypes = vi.fn(async () => {
      throw new Error("document types are unavailable");
    });
    const getTenantSettings = vi.fn(async () => {
      throw new Error("tenant settings are unavailable");
    });
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        documents: { findContentTypes, getTenantSettings } as never,
      }),
    );

    const result = await executor.execute("org-1", "orchestrate", "build it", runInput());

    expect(result.output).toMatchObject({ summary: "done", stopCause: "model_finished" });
    const system = JSON.stringify(
      gateway.requests[0]?.messages.find((message) => message.role === "system"),
    );
    expect(system).not.toContain("tenant-vocabulary");
    expect(findContentTypes).toHaveBeenCalledOnce();
    expect(getTenantSettings).toHaveBeenCalledOnce();
  });

  it("does not park a proposal allowlist before the model call (AR-AA1)", async () => {
    const gateway = gatewayReturning("done");
    const parkForApproval = vi.fn(async () => true);
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        approvals: { claimApprovalResume: vi.fn(async () => null) },
        taskStatus: { parkForApproval },
      }),
    );
    const result = await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      runInput({
        allowedTools: ["generateLayoutDraft"],
        actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
      }),
    );
    expect(result.output).toMatchObject({ summary: "done" });
    expect(parkForApproval).not.toHaveBeenCalled();
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]?.tools.map((tool) => tool.name)).toEqual(["generateLayoutDraft"]);
  });

  it("parks a guarded effect after the model args with the real call id, args hash and trace carrier", async () => {
    const taskId = "99999999-9999-4999-8999-999999999999";
    const rootRun = "88888888-8888-4888-8888-888888888888";
    const workflowTrace = {
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      parentSpanId: "c".repeat(16),
      runId: taskId,
      rootRunId: rootRun,
      parentRunId: rootRun,
    };
    const parkForApproval = vi.fn(async () => true);
    const args = { layoutDocumentId: "doc-1", spec: { root: "root" } };
    const gateway = gatewayScript([
      { calls: [{ id: "call_provider_9", name: "patchLayoutDraft", args }] },
    ]);
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        approvals: { claimApprovalResume: vi.fn(async () => null) },
        taskStatus: { parkForApproval },
      }),
    );
    await expect(
      executor.execute(
        "org-1",
        "orchestrate",
        "build it",
        runInput({
          taskId,
          agentType: null,
          allowedTools: ["patchLayoutDraft"],
          actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
          __workflowTrace: workflowTrace,
        }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "approval" } });
    expect(gateway.requests).toHaveLength(1);

    const park = (parkForApproval.mock.calls[0] as unknown[] | undefined)?.[2] as
      | {
          traceContext?: Record<string, unknown>;
          items: Array<{
            tool: string;
            toolCallId: string;
            argsHash: string;
            argsPreview: Record<string, unknown>;
            effect: string;
          }>;
        }
      | undefined;
    expect(park?.traceContext).toMatchObject({
      traceId: workflowTrace.traceId,
      spanId: workflowTrace.spanId,
      runId: taskId,
      rootRunId: rootRun,
      parentRunId: rootRun,
    });
    expect(park?.items).toEqual([
      {
        tool: "patchLayoutDraft",
        toolCallId: "call_provider_9",
        argsHash: argsHashOf(args),
        args,
        argsPreview: args,
        effect: "live_write",
      },
    ]);
  });

  it("does not park for a never-granted guarded tool", async () => {
    const gateway = gatewayReturning("done");
    const parkForApproval = vi.fn(async () => true);
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        approvals: { claimApprovalResume: vi.fn(async () => null) },
        taskStatus: { parkForApproval },
        resolveGrantedCapabilities: async () => ["documents.read"],
      }),
    );
    const result = await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      runInput({
        allowedTools: ["generateLayoutDraft"],
        actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
      }),
    );
    expect(result.output.summary).toBe("done");
    expect(parkForApproval).not.toHaveBeenCalled();
    expect(gateway.requests[0]?.tools).toEqual([]);
  });

  it("executes a claimed resume from persisted calls: a rejection becomes a model-visible denial", async () => {
    const args = { layoutDocumentId: "doc-1", spec: { root: "root" } };
    const gateway = gatewayScript([{ text: "done" }]);
    const claim = vi.fn(async () => ({
      requestId: "request-1",
      transcript: [
        {
          role: "assistant" as const,
          content: [
            {
              type: "tool_call" as const,
              toolCallId: "call_provider_2",
              toolName: "patchLayoutDraft",
              args,
            },
          ],
        },
      ],
      items: [
        {
          id: "item-1",
          requestId: "request-1",
          orgId: "org-1",
          taskId: "task-1",
          tool: "patchLayoutDraft",
          toolCallId: "call_provider_2",
          argsHash: argsHashOf(args),
          args,
          argsPreview: args,
          effect: "live_write" as const,
          decision: "rejected" as const,
          decidedBy: "user-reviewer",
          decidedAt: new Date(),
          reason: "no",
          createdAt: new Date(),
        },
      ],
    }));
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        approvals: { claimApprovalResume: claim },
      }),
    );
    const result = await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      runInput({
        agentType: null,
        allowedTools: ["patchLayoutDraft"],
        actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
      }),
    );
    expect(claim).toHaveBeenCalledTimes(1);
    expect(gateway.requests).toHaveLength(1);
    expect(result.output).toMatchObject({ summary: "done" });
    const steps =
      (result.output as { steps?: Array<{ tool: string; status: string }> }).steps ?? [];
    expect(steps.map((step) => `${step.tool}:${step.status}`)).toContain("patchLayoutDraft:denied");
  });

  it("executes an approved persisted call once from the transcript/args without model re-emission", async () => {
    const trigger = vi.fn(async () => ({ ok: true }));
    const args = { integrationId: "crm", actionName: "sync", input: { recordId: "r1" } };
    const claim = resumeClaim(
      [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              toolCallId: "call_provider_nango",
              toolName: "nango_trigger",
              args,
            },
          ],
        },
      ],
      [
        {
          tool: "nango_trigger",
          toolCallId: "call_provider_nango",
          args,
          argsHash: argsHashOf(args),
          decision: "approved",
          effect: "external_effect",
        },
      ],
    );
    const claimResume = vi.fn(async () => claim);
    const gateway = gatewayScript([{ text: "done" }]);
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        integrations: { triggerOAuthAction: trigger } as never,
        approvals: { claimApprovalResume: claimResume },
      }),
    );
    const result = await executor.execute("org-1", "orchestrate", "sync it", {
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentType: null,
      allowedTools: ["nango_trigger"],
      actorGrant: { permissions: [PERMISSIONS.INTEGRATIONS_MANAGE] },
    });
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveBeenCalledWith("org-1", "crm", "sync", { recordId: "r1" });
    // The model was only asked to continue after the tool result; it never re-emitted the call.
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]?.messages.some((entry) => entry.role === "tool")).toBe(true);
    const steps =
      (result.output as { steps?: Array<{ tool: string; status: string }> }).steps ?? [];
    expect(steps.map((step) => `${step.tool}:${step.status}`)).toContain("nango_trigger:ok");
  });

  it("executes a mixed decided batch: approved effect runs, rejected sibling becomes a denial", async () => {
    const trigger = vi.fn(async () => ({ ok: true }));
    const nangoArgs = { integrationId: "crm", actionName: "sync", input: {} };
    const patchArgs = { layoutDocumentId: "doc-1", spec: { root: "root" } };
    const claim = resumeClaim(
      [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              toolCallId: "call_nango",
              toolName: "nango_trigger",
              args: nangoArgs,
            },
            {
              type: "tool_call",
              toolCallId: "call_patch",
              toolName: "patchLayoutDraft",
              args: patchArgs,
            },
          ],
        },
      ],
      [
        {
          tool: "nango_trigger",
          toolCallId: "call_nango",
          args: nangoArgs,
          argsHash: argsHashOf(nangoArgs),
          decision: "approved",
          effect: "external_effect",
        },
        {
          tool: "patchLayoutDraft",
          toolCallId: "call_patch",
          args: patchArgs,
          argsHash: argsHashOf(patchArgs),
          decision: "rejected",
          effect: "live_write",
        },
      ],
    );
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayScript([{ text: "done" }]),
        integrations: { triggerOAuthAction: trigger } as never,
        approvals: { claimApprovalResume: vi.fn(async () => claim) },
      }),
    );
    const result = await executor.execute("org-1", "orchestrate", "do both", {
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentType: null,
      allowedTools: ["nango_trigger", "patchLayoutDraft"],
      actorGrant: {
        permissions: [PERMISSIONS.INTEGRATIONS_MANAGE, PERMISSIONS.LAYOUT_DRAFT_WRITE],
      },
    });
    expect(trigger).toHaveBeenCalledTimes(1);
    const steps =
      (result.output as { steps?: Array<{ tool: string; status: string }> }).steps ?? [];
    expect(steps.map((step) => `${step.tool}:${step.status}`)).toEqual([
      "nango_trigger:ok",
      "patchLayoutDraft:denied",
    ]);
  });

  it("does not duplicate an approved effect on a stale reclaim/retry after the claim was consumed", async () => {
    const trigger = vi.fn(async () => ({ ok: true }));
    const args = { integrationId: "crm", actionName: "sync", input: {} };
    const claim = resumeClaim(
      [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              toolCallId: "call_nango",
              toolName: "nango_trigger",
              args,
            },
          ],
        },
      ],
      [
        {
          tool: "nango_trigger",
          toolCallId: "call_nango",
          args,
          argsHash: argsHashOf(args),
          decision: "approved",
          effect: "external_effect",
        },
      ],
    );
    const claimResume = vi.fn().mockResolvedValueOnce(claim).mockResolvedValue(null);
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayScript([{ text: "done" }, { text: "done" }]),
        integrations: { triggerOAuthAction: trigger } as never,
        approvals: { claimApprovalResume: claimResume },
      }),
    );
    const input = {
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentType: null,
      allowedTools: ["nango_trigger"],
      actorGrant: { permissions: [PERMISSIONS.INTEGRATIONS_MANAGE] },
    };
    await executor.execute("org-1", "orchestrate", "sync it", input);
    await executor.execute("org-1", "orchestrate", "sync it", input);
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(claimResume).toHaveBeenCalledTimes(2);
  });

  it("answers every tool_call of a parked mixed batch in order (auto sibling + guarded effect)", async () => {
    const analyticsQuery = vi.fn(async () => []);
    const analyticsAggregate = vi.fn(async () => []);
    const trigger = vi.fn(async () => ({ ok: true }));
    const patchArgs = { layoutDocumentId: "doc-1", spec: { root: "root" } };
    const nangoArgs = { integrationId: "crm", actionName: "sync", input: {} };
    const claim = resumeClaim(
      [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              toolCallId: "call_read",
              toolName: "readAnalytics",
              args: { limit: 5 },
            },
            {
              type: "tool_call",
              toolCallId: "call_patch",
              toolName: "patchLayoutDraft",
              args: patchArgs,
            },
            {
              type: "tool_call",
              toolCallId: "call_nango",
              toolName: "nango_trigger",
              args: nangoArgs,
            },
          ],
        },
      ],
      [
        {
          tool: "patchLayoutDraft",
          toolCallId: "call_patch",
          args: patchArgs,
          argsHash: argsHashOf(patchArgs),
          decision: "rejected",
          effect: "live_write",
        },
        {
          tool: "nango_trigger",
          toolCallId: "call_nango",
          args: nangoArgs,
          argsHash: argsHashOf(nangoArgs),
          decision: "approved",
          effect: "external_effect",
        },
      ],
    );
    const gateway = gatewayScript([{ text: "done" }]);
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        analytics: { query: analyticsQuery, aggregate: analyticsAggregate } as never,
        integrations: { triggerOAuthAction: trigger } as never,
        approvals: { claimApprovalResume: vi.fn(async () => claim) },
      }),
    );
    await executor.execute("org-1", "orchestrate", "read and patch", {
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentType: null,
      allowedTools: ["readAnalytics", "patchLayoutDraft", "nango_trigger"],
      actorGrant: {
        permissions: [
          PERMISSIONS.ANALYTICS_VIEW,
          PERMISSIONS.LAYOUT_DRAFT_WRITE,
          PERMISSIONS.INTEGRATIONS_MANAGE,
        ],
      },
    });
    expect(analyticsQuery).toHaveBeenCalled();
    expect(trigger).toHaveBeenCalledTimes(1);
    // The next model request contains a tool result for EVERY tool_call in the parked batch.
    const toolMessage = gateway.requests[0]?.messages.find((entry) => entry.role === "tool");
    const resultIds = (toolMessage?.content ?? [])
      .filter((part) => part.type === "tool_result")
      .map((part) => (part as { toolCallId: string }).toolCallId);
    expect(resultIds).toEqual(["call_read", "call_patch", "call_nango"]);
    const messages = gateway.requests[0]?.messages ?? [];
    const assistantIndex = messages.findIndex(
      (entry) =>
        entry.role === "assistant" && entry.content.some((part) => part.type === "tool_call"),
    );
    expect(assistantIndex).toBeGreaterThanOrEqual(0);
    expect(messages[assistantIndex + 1]?.role).toBe("tool");
    expect(messages[assistantIndex + 2]?.role).toBe("user");
  });

  it("routes resumed execution through loop hooks, spans and action accounting", async () => {
    const trigger = vi.fn(async () => ({ ok: true }));
    const args = { integrationId: "crm", actionName: "sync", input: {} };
    const claim = resumeClaim(
      [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              toolCallId: "call_nango",
              toolName: "nango_trigger",
              args,
            },
          ],
        },
      ],
      [
        {
          tool: "nango_trigger",
          toolCallId: "call_nango",
          args,
          argsHash: argsHashOf(args),
          decision: "approved",
          effect: "external_effect",
        },
      ],
    );
    const observations: TraceObservation[] = [];
    const store = createTraceStore({
      sink: {
        async append(batch) {
          observations.push(...batch);
        },
      },
      flushIntervalMs: 0,
    });
    const beforeTool = vi.fn(() => ({ action: "allow" as const }));
    const afterTool = vi.fn(() => ({ action: "allow" as const }));
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayScript([{ text: "done" }]),
        integrations: { triggerOAuthAction: trigger } as never,
        trace: store,
        hooks: { beforeTool, afterTool },
        approvals: { claimApprovalResume: vi.fn(async () => claim) },
      }),
    );
    await executor.execute("org-1", "orchestrate", "sync it", {
      taskId: "11111111-1111-4111-8111-111111111111",
      registeredAgentId: "22222222-2222-4222-8222-222222222222",
      agentType: null,
      allowedTools: ["nango_trigger"],
      actorGrant: { permissions: [PERMISSIONS.INTEGRATIONS_MANAGE] },
    });
    await store.flush();
    expect(beforeTool).toHaveBeenCalledWith(
      expect.objectContaining({ tool: expect.objectContaining({ name: "nango_trigger" }) }),
    );
    expect(afterTool).toHaveBeenCalledTimes(1);
    expect(
      observations.some(
        (row) =>
          row.kind === "tool_call" &&
          row.toolName === "nango_trigger" &&
          row.toolCallId === "call_nango",
      ),
    ).toBe(true);
  });

  it("counts resumed calls against the action ceiling and refuses to execute over it", async () => {
    const trigger = vi.fn(async () => ({ ok: true }));
    const args = { integrationId: "crm", actionName: "sync", input: {} };
    const claim = resumeClaim(
      [
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "call_1", toolName: "nango_trigger", args },
            { type: "tool_call", toolCallId: "call_2", toolName: "nango_trigger", args },
          ],
        },
      ],
      [
        {
          tool: "nango_trigger",
          toolCallId: "call_1",
          args,
          argsHash: argsHashOf(args),
          decision: "approved",
          effect: "external_effect",
        },
        {
          tool: "nango_trigger",
          toolCallId: "call_2",
          args,
          argsHash: argsHashOf(args),
          decision: "approved",
          effect: "external_effect",
        },
      ],
    );
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayScript([{ text: "done" }]),
        integrations: { triggerOAuthAction: trigger } as never,
        approvals: { claimApprovalResume: vi.fn(async () => claim) },
      }),
    );
    const result = await executor.execute("org-1", "orchestrate", "sync twice", {
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentType: null,
      allowedTools: ["nango_trigger"],
      actorGrant: { permissions: [PERMISSIONS.INTEGRATIONS_MANAGE] },
      actionCeiling: 1,
    });
    expect(trigger).not.toHaveBeenCalled();
    expect((result.output as { stoppedReason?: string }).stoppedReason).toBe("action_ceiling");
  });

  it("checks the run budget before executing a resumed approved batch", async () => {
    const trigger = vi.fn(async () => ({ ok: true }));
    const args = { integrationId: "crm", actionName: "sync", input: {} };
    const claim = resumeClaim(
      [
        {
          role: "assistant",
          content: [
            { type: "tool_call", toolCallId: "call_nango", toolName: "nango_trigger", args },
          ],
        },
      ],
      [
        {
          tool: "nango_trigger",
          toolCallId: "call_nango",
          args,
          argsHash: argsHashOf(args),
          decision: "approved",
          effect: "external_effect",
        },
      ],
    );
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayScript([{ text: "done" }]),
        integrations: { triggerOAuthAction: trigger } as never,
        approvals: { claimApprovalResume: vi.fn(async () => claim) },
        budgetLedger: {
          reserve: async () => ({ ok: false, reason: "budget_exhausted" }),
          consume: async () => ({ ok: true as const }),
          release: async () => undefined,
          available: async () => ({ ok: false, reason: "The run budget is exhausted" }),
        },
      }),
    );
    await expect(
      executor.execute("org-1", "orchestrate", "sync it", {
        taskId: "task-1",
        registeredAgentId: "agent-1",
        agentType: null,
        allowedTools: ["nango_trigger"],
        actorGrant: { permissions: [PERMISSIONS.INTEGRATIONS_MANAGE] },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "budget" } });
    expect(trigger).not.toHaveBeenCalled();
  });

  it("counts prior parked-execution tool usage against the cumulative action ceiling", async () => {
    const trigger = vi.fn(async () => ({ ok: true }));
    const args = { integrationId: "crm", actionName: "sync", input: {} };
    const claim = {
      ...resumeClaim(
        [
          {
            role: "assistant",
            content: [
              { type: "tool_call", toolCallId: "call_1", toolName: "nango_trigger", args },
              { type: "tool_call", toolCallId: "call_2", toolName: "nango_trigger", args },
            ],
          },
        ],
        [
          {
            tool: "nango_trigger",
            toolCallId: "call_1",
            args,
            argsHash: argsHashOf(args),
            decision: "approved",
            effect: "external_effect",
          },
          {
            tool: "nango_trigger",
            toolCallId: "call_2",
            args,
            argsHash: argsHashOf(args),
            decision: "approved",
            effect: "external_effect",
          },
        ],
      ),
      // One tool call was already used by the earlier parked execution.
      toolCallsUsed: 1,
    };
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayScript([{ text: "done" }]),
        integrations: { triggerOAuthAction: trigger } as never,
        approvals: { claimApprovalResume: vi.fn(async () => claim) },
      }),
    );
    const result = await executor.execute("org-1", "orchestrate", "sync twice", {
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentType: null,
      allowedTools: ["nango_trigger"],
      actorGrant: { permissions: [PERMISSIONS.INTEGRATIONS_MANAGE] },
      actionCeiling: 2,
    });
    expect(trigger).not.toHaveBeenCalled();
    expect((result.output as { stoppedReason?: string }).stoppedReason).toBe("action_ceiling");
  });

  it("maps a mid-run budget exhaustion to the worker's typed budget failure", async () => {
    const gateway = gatewayReturning("never");
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        budgetLedger: {
          reserve: async () => ({ ok: false, reason: "budget_exhausted" }),
          consume: async () => ({ ok: true as const }),
          release: async () => undefined,
        },
      }),
    );
    await expect(
      executor.execute("org-1", "orchestrate", "build it", runInput()),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "budget" } });
    expect(gateway.requests).toHaveLength(1);
  });

  it("maps a kill-switch stop to AGENT_KILLED and a failed model call to AGENT_RUN_FAILED", async () => {
    const killedGateway: ModelGateway = {
      async generate(request) {
        await request.lifecycle?.beforeAttempt?.({
          attempt: 1,
          maxAttempts: 1,
          providerId: "prov-openai",
          providerKind: "openai_compatible" as const,
          modelId: "gpt-test",
          credentialId: "cred-1",
          funding: "platform" as const,
          startedAt: Date.now(),
        });
        throw new Error("must not reach provider");
      },
    };
    const killed = createNativeAgentExecutor(
      deps({
        gateway: killedGateway,
        killSwitch: {
          check: async () => ({ scope: "tenant", agentId: null, reason: "maintenance" }),
        },
      }),
    );
    await expect(
      killed.execute("org-1", "orchestrate", "build it", runInput()),
    ).rejects.toMatchObject({ code: "AGENT_KILLED" });

    const failedGateway: ModelGateway = {
      async generate() {
        throw new ModelGatewayError(
          "Model authentication failed",
          { type: "auth", message: "auth failed", auth: true, retryable: false },
          [],
        );
      },
    };
    const failed = createNativeAgentExecutor(deps({ gateway: failedGateway }));
    await expect(
      failed.execute("org-1", "orchestrate", "build it", runInput()),
    ).rejects.toMatchObject({ code: "AGENT_RUN_FAILED" });
  });

  it("refuses the native executor when orchestrate is disabled", async () => {
    const previous = process.env.AGENT_ORCHESTRATE_ENABLED;
    process.env.AGENT_ORCHESTRATE_ENABLED = "false";
    try {
      const executor = createNativeAgentExecutor(deps());
      await expect(
        executor.execute("org-1", "orchestrate", "build it", runInput()),
      ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    } finally {
      if (previous === undefined) process.env.AGENT_ORCHESTRATE_ENABLED = "";
      else process.env.AGENT_ORCHESTRATE_ENABLED = previous;
    }
  });

  it("offers only capabilities the run holds and passes only those to the grant re-check", async () => {
    const gateway = gatewayReturning("done");
    const checkGrant = vi.fn(async () => ({ ok: true }));
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        resolveGrantedCapabilities: async () => ["documents.read"],
        checkGrant,
      }),
    );
    const result = await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      runInput({
        allowedTools: ["readDocument", "readContentInventory"],
        actorGrant: {
          permissions: [PERMISSIONS.STOREFRONT_VIEW, PERMISSIONS.CONTENT_DRAFT_WRITE],
        },
      }),
    );
    expect(result.tokens).toBe(7);
    expect(gateway.requests[0]?.tools.map((tool) => tool.name)).toEqual(["readDocument"]);
    expect(checkGrant).toHaveBeenCalledWith(
      expect.objectContaining({ capabilityNames: ["documents.read"] }),
    );
  });

  it("attributes a fallback model success to the successful attempt, not the primary model", async () => {
    const primary = { providerId: "prov-openai", modelId: "gpt-primary" };
    const fallback = { providerId: "prov-anthropic", modelId: "claude-fallback" };
    let calls = 0;
    const gateway = createModelGateway({
      retry: { maxAttempts: 1, baseDelayMs: 1 },
      sleep: async () => undefined,
      resolveCredentials: {
        resolve: async ({ model }) => ({
          ok: true,
          credentials: [
            model.providerId === "prov-openai"
              ? {
                  credentialId: "cred-openai",
                  providerId: "prov-openai",
                  providerKind: "openai_compatible" as const,
                  baseUrl: "https://api.openai.com/v1",
                  funding: "platform" as const,
                  apiKey: "key-openai",
                }
              : {
                  credentialId: "cred-anthropic",
                  providerId: "prov-anthropic",
                  providerKind: "anthropic" as const,
                  baseUrl: null,
                  funding: "platform" as const,
                  apiKey: "key-anthropic",
                },
          ],
        }),
      },
      transport: {
        async generate(request) {
          calls += 1;
          if (request.providerKind === "openai_compatible") {
            throw new ModelTransportError("primary down", {
              type: "provider_error",
              message: "500",
              status: 500,
            });
          }
          return {
            message: { role: "assistant", content: [{ type: "text", text: "from fallback" }] },
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      },
    });
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        resolveRunSelection: async () => ({
          model: primary,
          fallbackModels: [fallback],
          credentialId: null,
          funding: "platform",
        }),
      }),
    );
    const result = await executor.execute("org-1", "orchestrate", "build it", runInput());
    expect(calls).toBe(2);
    expect(result.model).toBe("claude-fallback");
    expect(result.output.summary).toBe("from fallback");
  });

  it("forwards requested model/credential and userId to selection and pins funding/context on the model call (S4)", async () => {
    const gateway = gatewayReturning("done");
    let captured: Record<string, unknown> | undefined;
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        resolveRunSelection: async (input) => {
          captured = input as unknown as Record<string, unknown>;
          return {
            model: { providerId: "prov-openai", modelId: "gpt-a" },
            funding: "platform",
            userId: input.userId ?? null,
            agentType: input.agentType,
            channel: "worker",
          };
        },
      }),
    );
    const result = await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      runInput({
        model: { providerId: "prov-anthropic", modelId: "claude-x" },
        credentialId: "cred-explicit",
      }),
    );
    expect(result.output).toMatchObject({ stoppedReason: "completed" });
    expect(captured).toMatchObject({
      orgId: "org-1",
      agentType: "site_builder",
      userId: "user-1",
      requestedModel: { providerId: "prov-anthropic", modelId: "claude-x" },
      requestedCredentialId: "cred-explicit",
    });
    // Call-time re-resolution in the gateway must receive the pinned selection context, not just model.
    expect(gateway.requests[0]).toMatchObject({
      orgId: "org-1",
      model: { providerId: "prov-openai", modelId: "gpt-a" },
      funding: "platform",
      userId: "user-1",
      agentType: "site_builder",
      channel: "worker",
    });
    expect(gateway.requests[0]?.credentialId).toBeUndefined();
  });

  it("forwards the static selection context (funding/credential/user/channel) for eval-style callers", async () => {
    const gateway = gatewayReturning("done");
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        model: { providerId: "prov-openai", modelId: "gpt-a" },
        funding: "platform",
        credentialId: "cred-explicit",
        userId: "user-9",
        channel: "agent_eval",
      }),
    );
    await executor.execute("org-1", "orchestrate", "build it", runInput());
    expect(gateway.requests[0]).toMatchObject({
      model: { providerId: "prov-openai", modelId: "gpt-a" },
      funding: "platform",
      credentialId: "cred-explicit",
      userId: "user-9",
      channel: "agent_eval",
      agentType: "site_builder",
    });
  });

  it("validates a requested model reference and fails typed when no model can be resolved", async () => {
    const gateway = gatewayReturning("done");
    const executor = createNativeAgentExecutor(deps({ gateway }));
    // The legacy string form `provider/model` is rejected; only a structured reference is accepted.
    await expect(
      executor.execute("org-1", "orchestrate", "build it", runInput({ model: "openai/gpt-4o" })),
    ).rejects.toThrow(/structured model reference/);
    expect(gateway.requests).toHaveLength(0);

    const noModel = createNativeAgentExecutor(
      deps({ gateway, model: undefined } as unknown as Partial<NativeAgentExecutorDeps>),
    );
    await expect(
      noModel.execute("org-1", "orchestrate", "build it", runInput()),
    ).rejects.toMatchObject({
      code: "LLM_NO_DEFAULT_MODEL",
    });
    expect(gateway.requests).toHaveLength(0);
  });

  it("reports a total-token run over the tenant ceiling as token_ceiling/budget_exhausted", async () => {
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayReturning("done", { input: 4, output: 3, total: 7 }),
        budget: {
          policy: async () => ({
            runCeiling: 5,
            monthlyBudget: 100,
            warnAtPercent: 80,
            inflightOnExhaustion: "stop",
          }),
        },
      }),
    );
    const result = await executor.execute("org-1", "orchestrate", "build it", runInput());
    expect(result.output).toMatchObject({
      stoppedReason: "token_ceiling",
      stopCause: "budget_exhausted",
    });
  });

  it("charges tokens from a refused draft attempt toward the run's token ceiling", async () => {
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayScript([
          {
            calls: [
              {
                id: "call-refused",
                name: "generateStateMachineDraft",
                args: { stateMachineType: "receipt", description: "d" },
              },
            ],
          },
          { text: "done" },
        ]),
        aiPipeline: {
          generateDraft: async () => {
            throw new AgentGenerationInvalidError("aggregate_type", ["refused"], 2, 11);
          },
        },
        budget: {
          policy: async () => ({
            runCeiling: 10,
            monthlyBudget: 100,
            warnAtPercent: 80,
            inflightOnExhaustion: "stop",
          }),
        },
      }),
    );

    const result = await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      runInput({
        agentType: null,
        allowedTools: ["generateStateMachineDraft"],
        actorGrant: { permissions: [PERMISSIONS.RUNTIME_DEFINE] },
      }),
      { onDraft: async () => ({ id: "draft-refused" }) },
    );

    // Two model calls (4 tokens) plus the 11 tokens spent by the refused generation attempt.
    expect(result.tokens).toBe(15);
    expect(result.output).toMatchObject({
      stoppedReason: "token_ceiling",
      stopCause: "budget_exhausted",
    });
  });

  it("maps a hook block to AGENT_BLOCKED with the explicit stop cause", async () => {
    const gateway = gatewayReturning("must not run");
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        hooks: { beforeRun: () => ({ action: "block", reason: "input refused" }) },
      }),
    );
    await expect(
      executor.execute("org-1", "orchestrate", "build it", runInput()),
    ).rejects.toMatchObject({
      code: "AGENT_BLOCKED",
      details: { stopCause: "stop_condition", blockedBy: "hook" },
    });
    expect(gateway.requests).toHaveLength(0);
  });
});
