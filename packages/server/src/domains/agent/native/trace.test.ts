import { describe, expect, it } from "vitest";
import { z } from "zod";
import { normalizeProviderUsage } from "../../llm/runtime";
import {
  createTraceContext,
  createTraceStore,
  type TraceObservation,
  type TraceSpanHandle,
  type TraceStore,
} from "../../traces";
import type { AgentLoopOptions, LoopTool } from "./loop";
import { runAgentLoop } from "./loop";
import { createNativeLoopTracer } from "./trace";
import type { ModelGateway, TokenUsage } from "./types";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "22222222-2222-4222-8222-222222222222";

function usage(): TokenUsage {
  return normalizeProviderUsage({ inputTokens: 10, outputTokens: 4, totalTokens: 14 });
}

function gateway(): ModelGateway {
  let call = 0;
  return {
    async generate(request) {
      call += 1;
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
      const normalized = usage();
      const outcome = {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        attempt: 1,
        status: "ok" as const,
        usage: normalized,
        finishReason: call === 1 ? "tool-calls" : "stop",
        durationMs: 1,
      };
      await request.lifecycle?.afterAttempt?.(outcome);
      return {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        message:
          call === 1
            ? {
                role: "assistant" as const,
                content: [
                  {
                    type: "tool_call" as const,
                    toolCallId: "call_trace_1",
                    toolName: "readDocument",
                    args: { documentId: "d1" },
                  },
                ],
              }
            : { role: "assistant" as const, content: [{ type: "text" as const, text: "done" }] },
        finishReason: outcome.finishReason,
        usage: normalized,
        attempts: [outcome],
      };
    },
  };
}

function tool(): LoopTool {
  return {
    name: "readDocument",
    description: "Read a document",
    inputSchema: { type: "object", properties: { documentId: { type: "string" } } },
    capabilityName: "documents.read",
    exposure: "internal",
    effect: "read",
    approval: "none",
    validate: (args) => ({ ok: true, value: args }),
    execute: async () => ({
      kind: "result",
      result: { found: true },
      trace: { grantId: "grant-1", idempotencyKey: "idem-1" },
    }),
  };
}

function textGateway(texts: string[]): ModelGateway {
  let call = 0;
  return {
    async generate(request) {
      const text = texts[call] ?? "done";
      call += 1;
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
      const normalized = usage();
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
        message: { role: "assistant" as const, content: [{ type: "text" as const, text }] },
        finishReason: "stop",
        usage: normalized,
        attempts: [outcome],
      };
    },
  };
}

function loopOptions(store: TraceStore, overrides: Partial<AgentLoopOptions> = {}) {
  return {
    orgId: "org-1",
    runId: RUN_ID,
    agentType: "site_builder",
    registeredAgentId: AGENT_ID,
    gateway: gateway(),
    tools: [tool()],
    prompt: "read it",
    maxSteps: 4,
    maxToolCalls: 4,
    tracer: createNativeLoopTracer({
      store,
      context: createTraceContext({ runId: RUN_ID, rootRunId: RUN_ID }),
      agentType: "site_builder",
      registeredAgentId: AGENT_ID,
    }),
    ...overrides,
  };
}

describe("AR-C1 E1 trace wiring", () => {
  it("writes run Ã¢â€ â€™ step Ã¢â€ â€™ model_attempt Ã¢â€ â€™ tool_call spans under one trace", async () => {
    const observations: TraceObservation[] = [];
    const store = createTraceStore({
      sink: {
        async append(batch) {
          observations.push(...batch);
        },
      },
      flushIntervalMs: 0,
    });
    const result = await runAgentLoop(loopOptions(store));
    await store.flush();
    await store.close();

    expect(result.stopCause).toBe("model_finished");
    const kinds = observations.reduce<Record<string, number>>((counts, entry) => {
      counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
      return counts;
    }, {});
    expect(kinds).toEqual({ run: 1, step: 2, model_attempt: 2, tool_call: 1 });
    expect(new Set(observations.map((entry) => entry.traceId)).size).toBe(1);
    expect(observations.every((entry) => entry.orgId === "org-1")).toBe(true);

    const run = observations.find((entry) => entry.kind === "run");
    expect(run?.stopReason).toBe("model_finished");
    expect(run?.usage.total).toBe(28);
    const modelAttempt = observations.find((entry) => entry.kind === "model_attempt");
    expect(modelAttempt?.provider).toBe("prov-openai");
    expect(modelAttempt?.model).toBe("gpt-test");
    expect(modelAttempt?.promptHash).toBeTruthy();
    expect(modelAttempt?.usage.input).toBe(10);
    const toolCall = observations.find((entry) => entry.kind === "tool_call");
    expect(toolCall?.toolName).toBe("readDocument");
    expect(toolCall?.toolCallId).toBe("call_trace_1");
    expect(toolCall?.capabilityId).toBe("documents.read");
    expect(toolCall?.grantId).toBe("grant-1");
    expect(toolCall?.idempotencyKey).toBe("idem-1");
    const stepIds = new Set(
      observations.filter((entry) => entry.kind === "step").map((entry) => entry.spanId),
    );
    expect(stepIds.has(modelAttempt?.parentSpanId ?? "")).toBe(true);
    expect(stepIds.has(toolCall?.parentSpanId ?? "")).toBe(true);
  });

  it("never lets a tracing failure replace the run result", async () => {
    const broken = {
      startSpan() {
        throw new Error("trace store is down");
      },
    } as unknown as TraceStore;
    const result = await runAgentLoop(loopOptions(broken));
    expect(result.stopCause).toBe("model_finished");
    expect(result.finalText).toBe("done");

    const endFails = {
      startSpan() {
        return {
          end: async () => {
            throw new Error("trace sink rejected the span");
          },
        } as unknown as TraceSpanHandle;
      },
    } as unknown as TraceStore;
    const ended = await runAgentLoop(loopOptions(endFails));
    expect(ended.stopCause).toBe("model_finished");
    expect(ended.finalText).toBe("done");
  });

  it("closes the step span before the structured-output repair turn", async () => {
    const observations: TraceObservation[] = [];
    const store = createTraceStore({
      sink: {
        async append(batch) {
          observations.push(...batch);
        },
      },
      flushIntervalMs: 0,
    });
    const result = await runAgentLoop(
      loopOptions(store, {
        tools: [],
        gateway: textGateway(["not json", '{"answer":"ok"}']),
        output: { schema: z.object({ answer: z.string() }) },
      }),
    );
    await store.flush();
    await store.close();
    expect(result.stopCause).toBe("model_finished");
    expect(observations.filter((entry) => entry.kind === "step")).toHaveLength(2);
    expect(observations.filter((entry) => entry.kind === "model_attempt")).toHaveLength(2);
  });

  it("closes the tool span when a before-tool guard throws", async () => {
    const observations: TraceObservation[] = [];
    const store = createTraceStore({
      sink: {
        async append(batch) {
          observations.push(...batch);
        },
      },
      flushIntervalMs: 0,
    });
    const result = await runAgentLoop(
      loopOptions(store, {
        hooks: {
          beforeTool: () => {
            throw new Error("guardrail crashed");
          },
        },
      }),
    );
    await store.flush();
    await store.close();
    expect(result.stopCause).toBe("failed");
    const toolCall = observations.find((entry) => entry.kind === "tool_call");
    expect(toolCall?.toolName).toBe("readDocument");
    expect(toolCall?.status).toBe("error");
  });
});
