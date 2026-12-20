import { describe, expect, it, vi } from "vitest";
import { createNativeAgentExecutor, type NativeAgentExecutorDeps } from "./executor";
import {
  type ModelCallRequest,
  type ModelGateway,
  ModelGatewayError,
  type ModelResponse,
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
    expect(parkForApproval).toHaveBeenCalledWith("org-1", "task-1", ["generateLayoutDraft"]);
    expect(gateway.requests).toHaveLength(0);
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
          consume: async () => undefined,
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
});
