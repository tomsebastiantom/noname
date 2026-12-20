import { describe, expect, it, vi } from "vitest";
import { createTraceStore, type TraceObservation } from "../../traces";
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

  it("parks an approval-gated allowlist before any model call, preserving D-3", async () => {
    const gateway = gatewayReturning("must not run");
    const parkForApproval = vi.fn(async () => true);
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        approvals: {
          approvedTools: vi.fn(async () => []),
          rejectedTools: vi.fn(async () => []),
        },
        taskStatus: { parkForApproval },
      }),
    );
    await expect(
      executor.execute(
        "org-1",
        "orchestrate",
        "build it",
        runInput({ allowedTools: ["generateLayoutDraft"] }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "approval" } });
    expect(parkForApproval).toHaveBeenCalledWith(
      "org-1",
      "task-1",
      ["generateLayoutDraft"],
      expect.objectContaining({
        parkedAt: expect.any(String),
        toolCalls: [
          expect.objectContaining({
            toolName: "generateLayoutDraft",
            toolCallId: "synthetic:pre-model:generateLayoutDraft",
            synthetic: true,
          }),
        ],
      }),
    );
    expect(gateway.requests).toHaveLength(0);
  });

  it("persists the park-time approval span ref under the task's run trace context", async () => {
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
    const executor = createNativeAgentExecutor(
      deps({
        gateway: gatewayReturning("must not run"),
        approvals: {
          approvedTools: vi.fn(async () => []),
          rejectedTools: vi.fn(async () => []),
        },
        taskStatus: { parkForApproval },
      }),
    );
    await expect(
      executor.execute(
        "org-1",
        "orchestrate",
        "build it",
        runInput({ taskId, allowedTools: ["generateLayoutDraft"], __workflowTrace: workflowTrace }),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "approval" } });

    const park = (parkForApproval.mock.calls[0] as unknown[] | undefined)?.[3] as
      | {
          parkedAt: string;
          trace?: Record<string, unknown>;
          toolCalls: Array<{ spanRef?: Record<string, unknown> }>;
        }
      | undefined;
    expect(park?.trace).toEqual(workflowTrace);
    const ref = park?.toolCalls[0]?.spanRef as
      | {
          kind?: string;
          startedAt?: string;
          context?: Record<string, unknown>;
          attributes?: Record<string, unknown>;
        }
      | undefined;
    expect(ref?.kind).toBe("approval");
    expect(ref?.startedAt).toBe(park?.parkedAt);
    expect(ref?.context).toMatchObject({
      traceId: workflowTrace.traceId,
      parentSpanId: workflowTrace.spanId,
      runId: taskId,
      rootRunId: rootRun,
      parentRunId: rootRun,
    });
    expect(ref?.attributes).toMatchObject({
      name: "approval",
      toolName: "generateLayoutDraft",
      toolCallId: "synthetic:pre-model:generateLayoutDraft",
    });
  });

  it("does not park for a never-granted guarded tool", async () => {
    const gateway = gatewayReturning("done");
    const parkForApproval = vi.fn(async () => true);
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        approvals: {
          approvedTools: vi.fn(async () => []),
          rejectedTools: vi.fn(async () => []),
        },
        taskStatus: { parkForApproval },
        resolveGrantedCapabilities: async () => ["documents.read"],
      }),
    );
    const result = await executor.execute(
      "org-1",
      "orchestrate",
      "build it",
      runInput({ allowedTools: ["generateLayoutDraft"] }),
    );
    expect(result.output.summary).toBe("done");
    expect(parkForApproval).not.toHaveBeenCalled();
    expect(gateway.requests[0]?.tools).toEqual([]);
  });

  it("consumes a recorded rejection as a typed terminal outcome without calling the model", async () => {
    const gateway = gatewayReturning("must not run");
    const executor = createNativeAgentExecutor(
      deps({
        gateway,
        approvals: {
          approvedTools: vi.fn(async () => []),
          rejectedTools: vi.fn(async () => ["generateLayoutDraft"]),
        },
        taskStatus: { parkForApproval: vi.fn(async () => true) },
      }),
    );
    await expect(
      executor.execute(
        "org-1",
        "orchestrate",
        "build it",
        runInput({ allowedTools: ["generateLayoutDraft"] }),
      ),
    ).rejects.toMatchObject({ code: "AGENT_APPROVAL_REJECTED" });
    expect(gateway.requests).toHaveLength(0);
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
      runInput({ allowedTools: ["readDocument", "readContentInventory"] }),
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
