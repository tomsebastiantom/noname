import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { createTraceStore, type TraceObservation } from "../../traces";
import { argsHashOf } from "../approval-call";
import {
  createNativeAgentExecutor,
  type NativeAgentExecutorDeps,
  resolveNativeRunTraceContext,
} from "./executor";
import { createModelGateway } from "./gateway";
import {
  type ModelCallRequest,
  type ModelGateway,
  ModelGatewayError,
  type ModelResponse,
  ModelTransportError,
} from "./types";
import { normalizeProviderUsage } from "./usage";

function gatewayReturning(
  text: string,
  usage = { input: 4, output: 3, total: 7 },
): ModelGateway & {
  requests: ModelCallRequest[];
} {
  const requests: ModelCallRequest[] = [];
  return {
    requests,
    async generate(request) {
      requests.push(request);
      const startedAt = Date.now();
      await request.lifecycle?.beforeAttempt?.({
        attempt: 1,
        maxAttempts: 1,
        provider: "openai",
        model: "gpt-test",
        spec: "openai/gpt-test",
        startedAt,
      });
      const normalized = normalizeProviderUsage({
        inputTokens: usage.input,
        outputTokens: usage.output,
        totalTokens: usage.total,
      });
      const outcome = {
        provider: "openai" as const,
        model: "gpt-test",
        spec: "openai/gpt-test",
        attempt: 1,
        status: "ok" as const,
        usage: normalized,
        finishReason: "stop",
        durationMs: 1,
      };
      await request.lifecycle?.afterAttempt?.(outcome);
      return {
        provider: "openai",
        model: "gpt-test",
        spec: "openai/gpt-test",
        message: { role: "assistant", content: [{ type: "text", text }] },
        finishReason: "stop",
        usage: normalized,
        attempts: [outcome],
      } satisfies ModelResponse;
    },
  };
}

/** A scripted gateway: each entry is one response with optional tool calls. */
function gatewayScript(
  script: Array<{
    calls?: Array<{ id: string; name: string; args?: Record<string, unknown> }>;
    text?: string;
  }>,
): ModelGateway & { requests: ModelCallRequest[] } {
  const requests: ModelCallRequest[] = [];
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
        provider: "openai",
        model: "gpt-test",
        spec: "openai/gpt-test",
        startedAt,
      });
      const normalized = normalizeProviderUsage({
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
      });
      const outcome = {
        provider: "openai" as const,
        model: "gpt-test",
        spec: "openai/gpt-test",
        attempt: 1,
        status: "ok" as const,
        usage: normalized,
        finishReason: entry.calls?.length ? ("tool-calls" as const) : ("stop" as const),
        durationMs: 1,
      };
      await request.lifecycle?.afterAttempt?.(outcome);
      const content: ModelResponse["message"]["content"] = [];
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
        provider: "openai",
        model: "gpt-test",
        spec: "openai/gpt-test",
        message: { role: "assistant", content },
        finishReason: outcome.finishReason,
        usage: normalized,
        attempts: [outcome],
      };
    },
  };
}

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
    gateway: gatewayReturning("done"),
    modelSpec: "openai/gpt-test",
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
    expect(result.model).toBe("openai/gpt-test");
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
        approvals: { listApprovalDecisions: vi.fn(async () => []) },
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
        approvals: { listApprovalDecisions: vi.fn(async () => []) },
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
        approvals: { listApprovalDecisions: vi.fn(async () => []) },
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

  it("returns a recorded rejection to the model as a typed denial and continues", async () => {
    const args = { layoutDocumentId: "doc-1", spec: { root: "root" } };
    const gateway = gatewayScript([
      { calls: [{ id: "call_provider_2", name: "patchLayoutDraft", args }] },
      { text: "done" },
    ]);
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        approvals: {
          listApprovalDecisions: vi.fn(async () => [
            {
              itemId: "item-1",
              requestId: "request-1",
              tool: "patchLayoutDraft",
              argsHash: argsHashOf(args),
              decision: "rejected" as const,
            },
          ]),
        },
        taskStatus: { parkForApproval: vi.fn(async () => true) },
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
    expect(gateway.requests).toHaveLength(2);
    expect(result.output).toMatchObject({ summary: "done" });
    expect(JSON.stringify(result.output)).toContain("approval_rejected");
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
          provider: "openai",
          model: "gpt-test",
          spec: "openai/gpt-test",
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

  it("attributes a fallback model success to the successful attempt, not the primary spec", async () => {
    let calls = 0;
    const gateway = createModelGateway({
      allowedModels: ["openai/gpt-primary", "anthropic/claude-fallback"],
      defaultModel: "openai/gpt-primary",
      retry: { maxAttempts: 1, baseDelayMs: 1 },
      sleep: async () => undefined,
      resolveCredential: async () => ({ apiKey: "test-key" }),
      transport: {
        async generate(request) {
          calls += 1;
          if (request.provider === "openai") {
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
        modelSpec: "openai/gpt-primary",
        fallbackModelSpecs: ["anthropic/claude-fallback"],
      }),
    );
    const result = await executor.execute("org-1", "orchestrate", "build it", runInput());
    expect(calls).toBe(2);
    expect(result.model).toBe("anthropic/claude-fallback");
    expect(result.output.summary).toBe("from fallback");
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
