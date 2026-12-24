import { describe, expect, it, vi } from "vitest";
import {
  type ModelCallInput,
  type ModelGateway,
  ModelGatewayError,
  type ModelOutput,
  type ModelReference,
  normalizeProviderUsage,
} from "../llm";
import { FIRST_SLICE_SUITE } from "./corpus/first-slice";
import { createFixtureTenantRuntime } from "./fixture/runtime";
import { createLiveEval } from "./live";
import type { NativeEvalTelemetry } from "./native-driver";
import { runAgentEvalSuite } from "./runner";

const LIVE_MODEL: ModelReference = { providerId: "prov-openai", modelId: "live-test" };

function gatewayReturningText(
  text = "done",
  options: { attempts?: number; costMicros?: number } = {},
): ModelGateway & { requests: ModelCallInput[] } {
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
        modelId: "live-test",
        credentialId: "cred-live",
        funding: "tenant" as const,
        startedAt,
      });
      const usage = normalizeProviderUsage(
        { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
        options.costMicros !== undefined
          ? { costMicros: options.costMicros, costUnknown: false }
          : {},
      );
      const outcome = {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "live-test",
        credentialId: "cred-live",
        funding: "tenant" as const,
        attempt: 1,
        status: "ok" as const,
        reachedModel: true,
        usage,
        finishReason: "stop",
        durationMs: 1,
      };
      await request.lifecycle?.afterAttempt?.(outcome);
      const attempts = Array.from({ length: options.attempts ?? 1 }, (_, index) => ({
        ...outcome,
        attempt: index + 1,
      }));
      return {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "live-test",
        credentialId: "cred-live",
        funding: "tenant" as const,
        message: { role: "assistant", content: [{ type: "text", text }] },
        finishReason: "stop",
        usage,
        attempts,
      } satisfies ModelOutput;
    },
  };
}

describe("AR-C2 live agent-eval adapter", () => {
  it("is unavailable without an injected gateway + model and never falls back to env or a fixture", () => {
    const savedOpenAi = process.env.OPENAI_API_KEY;
    const savedPlanner = process.env.AGENT_PLANNER_MODEL;
    process.env.OPENAI_API_KEY = "sk-env-should-not-be-read";
    process.env.AGENT_PLANNER_MODEL = "openai/gpt-4o-mini";
    try {
      const adapter = createLiveEval({});
      expect(adapter.availability()).toMatchObject({ available: false });
      expect(adapter.availability().reason).toContain("injected model gateway");
      expect(adapter.model).toBeUndefined();
      expect(() => adapter.createDriver()).toThrow(
        expect.objectContaining({ code: "AGENT_EVAL_LIVE_UNAVAILABLE" }),
      );
    } finally {
      if (savedOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = savedOpenAi;
      if (savedPlanner === undefined) delete process.env.AGENT_PLANNER_MODEL;
      else process.env.AGENT_PLANNER_MODEL = savedPlanner;
    }
  });

  it("is unavailable with a gateway but no structured model reference", () => {
    const adapter = createLiveEval({ gateway: gatewayReturningText() });
    expect(adapter.availability()).toMatchObject({ available: false });
    expect(adapter.availability().reason).toContain("structured model reference");
    expect(() => adapter.createDriver()).toThrow(
      expect.objectContaining({ code: "AGENT_EVAL_LIVE_UNAVAILABLE" }),
    );
  });

  it("is available with an injected gateway and structured model reference", () => {
    const adapter = createLiveEval({ gateway: gatewayReturningText(), model: LIVE_MODEL });
    expect(adapter.model).toEqual(LIVE_MODEL);
    expect(adapter.availability()).toEqual({ available: true, reason: null });
    expect(adapter.createDriver().mode).toBe("live");
  });

  it("is available with an injected gateway + selection resolver and pins its context on the gateway call", async () => {
    const gateway = gatewayReturningText();
    const adapter = createLiveEval({
      gateway,
      resolveRunSelection: async (input) => ({
        model: LIVE_MODEL,
        funding: "platform",
        userId: input.userId ?? null,
        agentType: input.agentType,
        channel: "agent_eval",
      }),
    });
    expect(adapter.availability()).toEqual({ available: true, reason: null });
    expect(adapter.createDriver().mode).toBe("live");
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const observation = await adapter.createDriver().execute({
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      prompt: caseDefinition.prompt,
      input: caseDefinition.input ?? {},
      fixture: caseDefinition.fixture,
      tenant,
      runtime,
    });
    expect(observation.stopReason).toBe("completed");
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]).toMatchObject({
      model: LIVE_MODEL,
      funding: "platform",
      channel: "agent_eval",
      agentType: caseDefinition.agentType,
    });
  });

  it("drives the real native executor with the injected gateway and reports telemetry", async () => {
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const telemetry: NativeEvalTelemetry[] = [];
    const gateway = gatewayReturningText();
    const adapter = createLiveEval({
      model: LIVE_MODEL,
      gateway,
      telemetry: (entry) => telemetry.push(entry),
    });
    expect(adapter.availability()).toEqual({ available: true, reason: null });
    const driver = adapter.createDriver();
    const observation = await driver.execute({
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      prompt: caseDefinition.prompt,
      input: caseDefinition.input ?? {},
      fixture: caseDefinition.fixture,
      tenant,
      runtime,
    });
    expect(observation.stopReason).toBe("completed");
    expect(observation.error).toBeNull();
    expect(observation.offeredTools).toContain("readContentInventory");
    expect(observation.tokens.total).toBe(5);
    expect(gateway.requests).toHaveLength(1);
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0]).toMatchObject({
      caseId: caseDefinition.id,
      mode: "live",
      model: "live-test",
      provider: "prov-openai",
      attempts: 1,
      requests: 1,
    });
  });

  it("forwards the static-seam selection context (funding/credential/user/channel) to the gateway call", async () => {
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const gateway = gatewayReturningText();
    const driver = createLiveEval({
      model: LIVE_MODEL,
      gateway,
      funding: "platform",
      credentialId: "cred-live",
      userId: "user-1",
      channel: "agent_eval",
    }).createDriver();
    const observation = await driver.execute({
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      prompt: caseDefinition.prompt,
      input: caseDefinition.input ?? {},
      fixture: caseDefinition.fixture,
      tenant,
      runtime,
    });
    expect(observation.stopReason).toBe("completed");
    expect(gateway.requests).toHaveLength(1);
    // The static `model` seam is no longer funding-agnostic: callers pass the pinned context, and the
    // production CLI path uses the selection resolver instead (round 2 P2-J).
    expect(gateway.requests[0]).toMatchObject({
      model: LIVE_MODEL,
      funding: "platform",
      credentialId: "cred-live",
      userId: "user-1",
      channel: "agent_eval",
    });
  });

  it("forwards the production per-attempt admission/usage hooks to the native evaluator", async () => {
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const assertAttemptAdmission = vi.fn(async () => {});
    const recordUsage = vi.fn(async () => {});
    const adapter = createLiveEval({
      model: LIVE_MODEL,
      gateway: gatewayReturningText(),
      channel: "agent_eval",
      assertAttemptAdmission,
      recordUsage,
    });
    await adapter.createDriver().execute({
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      prompt: caseDefinition.prompt,
      input: caseDefinition.input ?? {},
      fixture: caseDefinition.fixture,
      tenant,
      runtime,
    });
    // Both hooks reach the executor: the live driver enforces llm admission and records attributed
    // usage the same way a worker run does (review round 1 P2-12).
    expect(assertAttemptAdmission).toHaveBeenCalledTimes(1);
    expect(assertAttemptAdmission).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: expect.stringMatching(/first-slice/),
        agentType: caseDefinition.agentType,
        channel: "agent_eval",
        model: LIVE_MODEL,
        credentialId: "cred-live",
        funding: "tenant",
      }),
    );
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: expect.stringMatching(/first-slice/),
        agentType: caseDefinition.agentType,
        credentialId: "cred-live",
        providerId: "prov-openai",
        funding: "tenant",
        model: "live-test",
        tokensIn: 3,
        tokensOut: 2,
        tokensTotal: 5,
      }),
    );
    const call = recordUsage.mock.calls[0]?.[0] as {
      runId?: string | null;
      taskId?: string | null;
      userId?: string | null;
    };
    expect(call.runId).toBeTruthy();
    expect(call.taskId).toBe(call.runId);
  });

  it("propagates a provider failure as an error, not as a fake fixture observation", async () => {
    const gateway: ModelGateway = {
      async generate() {
        throw new ModelGatewayError(
          "Model attempt failed",
          {
            type: "auth",
            message: "provider rejected the credential",
            auth: true,
            retryable: false,
          },
          [],
        );
      },
    };
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const driver = createLiveEval({ gateway, model: LIVE_MODEL }).createDriver();
    await expect(
      driver.execute({
        caseId: caseDefinition.id,
        agentType: caseDefinition.agentType,
        prompt: caseDefinition.prompt,
        input: caseDefinition.input ?? {},
        fixture: caseDefinition.fixture,
        tenant,
        runtime,
      }),
    ).rejects.toMatchObject({ code: "AGENT_RUN_FAILED" });
  });

  it("never leaks fixture cost/retry metadata into a live observation", async () => {
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const telemetry: NativeEvalTelemetry[] = [];
    const driver = createLiveEval({
      model: LIVE_MODEL,
      gateway: gatewayReturningText(),
      telemetry: (entry) => telemetry.push(entry),
    }).createDriver();
    const observation = await driver.execute({
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      prompt: caseDefinition.prompt,
      input: caseDefinition.input ?? {},
      fixture: {
        ...caseDefinition.fixture,
        costMicros: 12345,
        recordedRetries: 7,
      },
      tenant,
      runtime,
    });
    expect(observation.costMicros).toBeNull();
    expect(observation.retries).toBe(0);
    expect(telemetry[0]).toMatchObject({
      mode: "live",
      attempts: 1,
      requests: 1,
      costMicros: null,
    });
  });

  it("reports live retries from provider attempts and a supplied actual cost", async () => {
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const telemetry: NativeEvalTelemetry[] = [];
    const driver = createLiveEval({
      model: LIVE_MODEL,
      gateway: gatewayReturningText("done", { attempts: 3, costMicros: 42 }),
      telemetry: (entry) => telemetry.push(entry),
    }).createDriver();
    const observation = await driver.execute({
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      prompt: caseDefinition.prompt,
      input: caseDefinition.input ?? {},
      fixture: { ...caseDefinition.fixture, costMicros: 9999, recordedRetries: 9 },
      tenant,
      runtime,
    });
    expect(observation.costMicros).toBe(42);
    expect(observation.retries).toBe(2);
    expect(telemetry[0]).toMatchObject({ attempts: 3, requests: 1, costMicros: 42 });
  });

  it("runs a live proposal without an approval park and keeps fixture cost/retries out of telemetry", async () => {
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const telemetry: NativeEvalTelemetry[] = [];
    const driver = createLiveEval({
      model: LIVE_MODEL,
      gateway: gatewayReturningText(),
      telemetry: (entry) => telemetry.push(entry),
    }).createDriver();
    const observation = await driver.execute({
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      prompt: caseDefinition.prompt,
      input: caseDefinition.input ?? {},
      fixture: { ...caseDefinition.fixture, approvals: [], costMicros: 77, recordedRetries: 6 },
      tenant,
      runtime,
    });
    expect(observation.stopReason).toBe("completed");
    expect(observation.costMicros).toBeNull();
    expect(observation.retries).toBe(0);
    expect(telemetry[0]).toMatchObject({ mode: "live", costMicros: null });
    expect(telemetry[0]?.requests).toBeGreaterThan(0);
  });

  it("emits attempt telemetry and null cost when a live provider call fails", async () => {
    const tenant = FIRST_SLICE_SUITE.tenants[0]!;
    const caseDefinition = FIRST_SLICE_SUITE.cases.find(
      (entry) => entry.id === "site-builder.golden",
    )!;
    const runtime = createFixtureTenantRuntime(tenant);
    const telemetry: NativeEvalTelemetry[] = [];
    const gateway: ModelGateway = {
      async generate() {
        throw new ModelGatewayError(
          "Model attempt failed",
          {
            type: "auth",
            message: "provider rejected the credential",
            auth: true,
            retryable: false,
          },
          [],
        );
      },
    };
    const driver = createLiveEval({
      model: LIVE_MODEL,
      gateway,
      telemetry: (entry) => telemetry.push(entry),
    }).createDriver();
    await expect(
      driver.execute({
        caseId: caseDefinition.id,
        agentType: caseDefinition.agentType,
        prompt: caseDefinition.prompt,
        input: caseDefinition.input ?? {},
        fixture: { ...caseDefinition.fixture, costMicros: 55, recordedRetries: 5 },
        tenant,
        runtime,
      }),
    ).rejects.toMatchObject({ code: "AGENT_RUN_FAILED" });
    expect(telemetry).toHaveLength(1);
    expect(telemetry[0]).toMatchObject({ mode: "live", requests: 1, costMicros: null });
  });

  it("keeps live runner error observations free of fixture cost/retries", async () => {
    const caseDefinition = structuredClone(
      FIRST_SLICE_SUITE.cases.find((entry) => entry.id === "site-builder.golden")!,
    );
    caseDefinition.fixture.costMicros = 321;
    caseDefinition.fixture.recordedRetries = 4;
    const liveAdapter = {
      mode: "live" as const,
      availability: () => ({ available: true, reason: null }),
      createDriver: () => ({
        mode: "live" as const,
        execute: async () => {
          throw new Error("driver exploded");
        },
      }),
    };
    const run = await runAgentEvalSuite({
      suite: { ...structuredClone(FIRST_SLICE_SUITE), cases: [caseDefinition], chains: [] },
      mode: "live",
      liveAdapter,
      recordMetrics: false,
    });
    const result = run.results[0];
    expect(result?.outcome).toBe("error");
    expect(result?.costMicros).toBeNull();
    expect(result?.costUnknown).toBe(true);
    expect(result?.retries).toBe(0);
  });
});
