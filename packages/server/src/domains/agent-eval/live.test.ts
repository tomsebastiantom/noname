import { describe, expect, it } from "vitest";
import {
  type ModelCallRequest,
  type ModelGateway,
  ModelGatewayError,
  type ModelResponse,
} from "../agent/native/types";
import { normalizeProviderUsage } from "../agent/native/usage";
import { FIRST_SLICE_SUITE } from "./corpus/first-slice";
import { createFixtureTenantRuntime } from "./fixture/runtime";
import { createLiveEval } from "./live";
import type { NativeEvalTelemetry } from "./native-driver";

function gatewayReturningText(text = "done"): ModelGateway & { requests: ModelCallRequest[] } {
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
        model: "live-test",
        spec: "openai/live-test",
        startedAt,
      });
      const usage = normalizeProviderUsage({ inputTokens: 3, outputTokens: 2, totalTokens: 5 });
      const outcome = {
        provider: "openai" as const,
        model: "live-test",
        spec: "openai/live-test",
        attempt: 1,
        status: "ok" as const,
        reachedModel: true,
        usage,
        finishReason: "stop",
        durationMs: 1,
      };
      await request.lifecycle?.afterAttempt?.(outcome);
      return {
        provider: "openai",
        model: "live-test",
        spec: "openai/live-test",
        message: { role: "assistant", content: [{ type: "text", text }] },
        finishReason: "stop",
        usage,
        attempts: [outcome],
      } satisfies ModelResponse;
    },
  };
}

describe("AR-C2 live agent-eval adapter", () => {
  it("is unavailable without a provider credential and never falls back to a fixture", () => {
    const adapter = createLiveEval({ env: {} });
    expect(adapter.availability()).toEqual({
      available: false,
      reason: "no credential is configured for openai",
    });
    expect(() => adapter.createDriver()).toThrow(
      expect.objectContaining({ code: "AGENT_EVAL_LIVE_UNAVAILABLE" }),
    );
  });

  it("selects the configured provider/model and is available with a credential", () => {
    const adapter = createLiveEval({
      env: {
        OPENAI_API_KEY: "sk-test",
        AGENT_PLANNER_MODEL: "anthropic/claude-test",
        ANTHROPIC_API_KEY: "ak",
      },
    });
    expect(adapter.modelSpec).toBe("anthropic/claude-test");
    expect(adapter.availability()).toEqual({ available: true, reason: null });
    expect(adapter.createDriver().mode).toBe("live");
  });

  it("reports an invalid model configuration instead of throwing from availability", () => {
    const adapter = createLiveEval({
      env: { OPENAI_API_KEY: "sk-test" },
      modelSpec: "not-a-provider/model",
    });
    expect(adapter.availability().available).toBe(false);
    expect(adapter.availability().reason).toContain("model configuration is invalid");
    expect(() => adapter.createDriver()).toThrow(
      expect.objectContaining({ code: "AGENT_EVAL_LIVE_UNAVAILABLE" }),
    );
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
      env: {},
      modelSpec: "openai/live-test",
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
      provider: "openai",
      attempts: 1,
      requests: 1,
    });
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
    const driver = createLiveEval({ env: {}, gateway }).createDriver();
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
});
