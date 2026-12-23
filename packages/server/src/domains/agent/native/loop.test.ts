import { describe, expect, it } from "vitest";
import { z } from "zod";
import { emptyUsage, normalizeProviderUsage } from "../../llm/runtime";
import { argsHashOf } from "../approval-call";
import { type AgentLoopOptions, type LoopBudget, type LoopTool, runAgentLoop } from "./loop";
import {
  type ModelAttemptOutcome,
  type ModelCallErrorInfo,
  type ModelCallInput,
  type ModelGateway,
  ModelGatewayError,
  type ModelOutput,
  type TokenUsage,
} from "./types";

interface FakeAttempt {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; args?: unknown }>;
  reasoning?: Array<{ text: string; providerOptions?: Record<string, unknown> }>;
  finishReason?: string;
  usage?: Partial<TokenUsage>;
  error?: ModelCallErrorInfo;
  reachedModel?: boolean;
}

function usageOf(partial: Partial<TokenUsage> = {}): TokenUsage {
  return normalizeProviderUsage({
    inputTokens: partial.input ?? null,
    outputTokens: partial.output ?? null,
    totalTokens: partial.total ?? null,
  });
}

function responseMessage(attempt: FakeAttempt) {
  const parts: ModelOutput["message"]["content"] = [];
  for (const thought of attempt.reasoning ?? []) {
    parts.push({
      type: "reasoning",
      text: thought.text,
      ...(thought.providerOptions ? { providerOptions: thought.providerOptions } : {}),
    });
  }
  if (attempt.text !== undefined) parts.push({ type: "text", text: attempt.text });
  for (const call of attempt.toolCalls ?? []) {
    parts.push({
      type: "tool_call",
      toolCallId: call.id,
      toolName: call.name,
      args: call.args ?? {},
    });
  }
  return { role: "assistant" as const, content: parts };
}

/**
 * A scripted gateway that runs the caller's lifecycle (so budget/trace accounting is exercised)
 * and records every request. Each generate() consumes one script entry; an entry may contain
 * several attempts (failed provider attempts followed by a success).
 */
function scriptedGateway(
  script: FakeAttempt[][],
): ModelGateway & { requests: ModelCallInput[]; attempts: ModelAttemptOutcome[] } {
  let call = 0;
  const requests: ModelCallInput[] = [];
  const attempts: ModelAttemptOutcome[] = [];
  return {
    requests,
    attempts,
    async generate(request) {
      requests.push(request);
      const entry = script[call];
      call += 1;
      if (!entry) throw new Error(`unexpected model call ${call}`);
      const outcomes: ModelAttemptOutcome[] = [];
      for (let index = 0; index < entry.length; index += 1) {
        const attempt = entry[index] as FakeAttempt;
        const startedAt = Date.now();
        await request.lifecycle?.beforeAttempt?.({
          attempt: index + 1,
          maxAttempts: entry.length,
          providerId: "prov-openai",
          providerKind: "openai_compatible" as const,
          modelId: "gpt-test",
          credentialId: "cred-1",
          funding: "platform" as const,
          startedAt,
        });
        if (attempt.error) {
          const outcome: ModelAttemptOutcome = {
            providerId: "prov-openai",
            providerKind: "openai_compatible" as const,
            modelId: "gpt-test",
            credentialId: "cred-1",
            funding: "platform" as const,
            attempt: index + 1,
            status: "error",
            reachedModel: attempt.reachedModel ?? true,
            usage: emptyUsage(),
            error: attempt.error,
            durationMs: 1,
          };
          await request.lifecycle?.afterAttempt?.(outcome);
          outcomes.push(outcome);
          attempts.push(outcome);
          if (index === entry.length - 1) {
            throw new ModelGatewayError("Model attempt failed", attempt.error, [outcome]);
          }
          continue;
        }
        const outcome: ModelAttemptOutcome = {
          providerId: "prov-openai",
          providerKind: "openai_compatible" as const,
          modelId: "gpt-test",
          credentialId: "cred-1",
          funding: "platform" as const,
          attempt: index + 1,
          status: "ok",
          reachedModel: attempt.reachedModel ?? true,
          usage: usageOf(attempt.usage),
          finishReason: attempt.finishReason ?? (attempt.toolCalls?.length ? "tool-calls" : "stop"),
          durationMs: 1,
        };
        await request.lifecycle?.afterAttempt?.(outcome);
        outcomes.push(outcome);
        attempts.push(outcome);
        return {
          providerId: "prov-openai",
          providerKind: "openai_compatible" as const,
          modelId: "gpt-test",
          credentialId: "cred-1",
          funding: "platform" as const,
          message: responseMessage(attempt),
          finishReason: outcome.finishReason ?? "stop",
          usage: outcome.usage,
          attempts: [...outcomes],
        };
      }
      throw new Error("empty script entry");
    },
  };
}

interface FakeToolOptions {
  effect?: LoopTool["effect"];
  approval?: LoopTool["approval"];
  validate?: (args: unknown) => { ok: true; value: unknown } | { ok: false; message: string };
  execute?: (
    args: unknown,
  ) => Promise<
    | { kind: "result"; result: unknown }
    | { kind: "denied"; result: unknown }
    | { kind: "error"; error: { type: string; message: string } }
    | { kind: "abort"; error: { type: string; message: string } }
  >;
  outputSchema?: z.ZodType;
}

function fakeTool(name: string, options: FakeToolOptions = {}) {
  const calls: unknown[] = [];
  const tool: LoopTool = {
    name,
    description: `test ${name}`,
    inputSchema: { type: "object", properties: { value: { type: "string" } } },
    capabilityName: `test.${name}`,
    exposure: "internal",
    effect: options.effect ?? "read",
    approval: options.approval ?? "none",
    validate: options.validate ?? ((args) => ({ ok: true, value: args })),
    async execute(args) {
      calls.push(args);
      if (options.execute) return options.execute(args);
      return { kind: "result", result: { tool: name, echo: args } };
    },
    ...(options.outputSchema ? { outputSchema: options.outputSchema } : {}),
  };
  return { tool, calls };
}

function baseOptions(gateway: ModelGateway, tools: LoopTool[] = []): AgentLoopOptions {
  return {
    orgId: "org-1",
    runId: "run-1",
    gateway,
    model: { providerId: "prov-openai", modelId: "gpt-test" },
    tools,
    prompt: "do the thing",
    maxSteps: 5,
    maxToolCalls: 10,
    now: () => 1_700_000_000_000,
  };
}

describe("AR-C1 native loop", () => {
  it("C-1/C-2: keeps one iteration = one model call + its tool batch and stops on final text", async () => {
    const gateway = scriptedGateway([[{ text: "hello" }]]);
    const result = await runAgentLoop(baseOptions(gateway));
    expect(result.stopCause).toBe("model_finished");
    expect(result.finalText).toBe("hello");
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]?.messages[0]?.role).toBe("user");
    expect(result.steps).toEqual([]);
  });

  it("C-1: runs a tool batch then lets the model answer; the transcript owns the tool_call/result pair", async () => {
    const read = fakeTool("readDocument");
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument", args: { value: "a" } }] }],
      [{ text: "done" }],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [read.tool]));
    expect(result.stopCause).toBe("model_finished");
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.status).toBe("ok");
    expect(result.steps[0]?.tool).toBe("readDocument");
    expect(read.calls).toEqual([{ value: "a" }]);
    const secondRequest = gateway.requests[1];
    expect(secondRequest?.messages.some((entry) => entry.role === "tool")).toBe(true);
    const toolEntry = secondRequest?.messages.find((entry) => entry.role === "tool");
    expect(toolEntry?.content[0]).toMatchObject({
      type: "tool_result",
      toolCallId: "call_1",
      toolName: "readDocument",
    });
    expect(result.usage.total).toBeNull();
  });

  it("C-2: max_steps is reported as the loop stop, not the provider finish reason", async () => {
    const read = fakeTool("readDocument");
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument" }] }],
      [{ text: "would be final" }],
    ]);
    const result = await runAgentLoop({ ...baseOptions(gateway, [read.tool]), maxSteps: 1 });
    expect(result.stopCause).toBe("max_steps");
    expect(read.calls).toHaveLength(1);
    expect(gateway.requests).toHaveLength(1);
    expect(result.finalText).toBe("");
  });

  it("C-2: a zero-output non-terminal finish is terminal and does not spin to max", async () => {
    const gateway = scriptedGateway([[{ finishReason: "length" }]]);
    const result = await runAgentLoop({ ...baseOptions(gateway), maxSteps: 5 });
    expect(result.stopCause).toBe("failed");
    expect(gateway.requests).toHaveLength(1);
    expect(result.error?.type).toBe("provider_finish_reason");
  });

  it("C-2: stop condition matches with an explicit stop_condition", async () => {
    const gateway = scriptedGateway([[{ text: "first" }], [{ text: "second" }]]);
    const result = await runAgentLoop({
      ...baseOptions(gateway),
      stopCondition: () => ({ stop: true, reason: "enough" }),
    });
    expect(result.stopCause).toBe("stop_condition");
    expect(result.reason).toBe("enough");
    expect(gateway.requests).toHaveLength(1);
  });

  it("C-3: invalid arguments become a model-visible error and never execute", async () => {
    const read = fakeTool("readDocument", {
      validate: () => ({ ok: false, message: "documentId: Required" }),
    });
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument", args: {} }] }],
      [{ text: "fixed" }],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [read.tool]));
    expect(read.calls).toHaveLength(0);
    expect(result.stopCause).toBe("model_finished");
    const toolMessages = result.messages.filter((entry) => entry.role === "tool");
    const errors = toolMessages.flatMap((entry) => entry.content);
    expect(
      errors.some(
        (part) => part.type === "tool_result" && part.error?.type === "invalid_arguments",
      ),
    ).toBe(true);
  });

  it("C-3/C-4: unknown or hidden tools return an error listing only the offered tools", async () => {
    const read = fakeTool("readDocument");
    const hidden = fakeTool("hiddenTool");
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "hiddenTool" }] }],
      [{ text: "done" }],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [read.tool]));
    expect(hidden.calls).toHaveLength(0);
    const toolMessage = result.messages.find((entry) => entry.role === "tool");
    const error = toolMessage?.content[0];
    expect(error?.type).toBe("tool_result");
    if (error?.type === "tool_result") {
      expect(error.error?.type).toBe("unknown_tool");
      expect(error.error?.message).toContain("Available tools: readDocument");
    }
  });

  it("C-4: strips reserved control args before validation and rejects typed-dependency keys", async () => {
    const read = fakeTool("readDocument", {
      validate: (args) => ({ ok: true, value: args }),
    });
    const gateway = scriptedGateway([
      [
        {
          toolCalls: [
            {
              id: "call_1",
              name: "readDocument",
              args: { value: "a", resumeData: { approved: true }, background: true },
            },
          ],
        },
      ],
      [{ toolCalls: [{ id: "call_2", name: "readDocument", args: { deps: { secret: 1 } } }] }],
      [{ text: "done" }],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [read.tool]));
    expect(read.calls).toEqual([{ value: "a" }]);
    const errors = result.messages
      .filter((entry) => entry.role === "tool")
      .flatMap((entry) => entry.content)
      .filter((part) => part.type === "tool_result" && part.error);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ error: { type: "invalid_arguments" } });
    expect(JSON.stringify(result.messages)).toContain("Reserved dependency argument");
  });

  it("C-3: tool execution errors are fixed/redacted model-visible results", async () => {
    const read = fakeTool("readDocument", {
      execute: async () => {
        throw new Error("provider said sk-secret-123456789");
      },
    });
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument" }] }],
      [{ text: "done" }],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [read.tool]));
    const toolMessage = result.messages.find((entry) => entry.role === "tool");
    expect(toolMessage?.content[0]).toMatchObject({
      error: { type: "tool_execution_failed", message: "Tool execution failed" },
    });
    expect(JSON.stringify(result.messages)).not.toContain("sk-secret");
  });

  it("C-3: a policy denial is a payload-free result and the loop continues; an abort stops the run", async () => {
    const policyDenied = fakeTool("readDocument", {
      execute: async () => ({
        kind: "denied",
        result: { allowed: false, denied: true, reason: "forbidden" },
      }),
    });
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument" }] }],
      [{ text: "done" }],
    ]);
    const denied = await runAgentLoop(baseOptions(gateway, [policyDenied.tool]));
    expect(denied.stopCause).toBe("model_finished");
    expect(denied.steps[0]?.status).toBe("denied");

    const aborting = fakeTool("readDocument", {
      execute: async () => ({
        kind: "abort",
        error: { type: "authorization", message: "Capability grant is no longer valid" },
      }),
    });
    const abortGateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument" }] }],
    ]);
    const aborted = await runAgentLoop(baseOptions(abortGateway, [aborting.tool]));
    expect(aborted.stopCause).toBe("failed");
    expect(aborted.error?.type).toBe("authorization");
    expect(abortGateway.requests).toHaveLength(1);
  });

  it("C-3: tool output validation failure is model-correctable", async () => {
    const read = fakeTool("readDocument", {
      outputSchema: z.object({ value: z.string() }),
      execute: async () => ({ kind: "result", result: { value: 42 } }),
    });
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument" }] }],
      [{ text: "done" }],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [read.tool]));
    const toolMessage = result.messages.find((entry) => entry.role === "tool");
    expect(toolMessage?.content[0]).toMatchObject({
      error: { type: "invalid_tool_output" },
    });
    expect(result.stopCause).toBe("model_finished");
  });

  it("C-4: a batch over the remaining tool allowance runs nothing", async () => {
    const first = fakeTool("readDocument");
    const second = fakeTool("readOrders");
    const gateway = scriptedGateway([
      [
        {
          toolCalls: [
            { id: "call_1", name: "readDocument" },
            { id: "call_2", name: "readOrders" },
          ],
        },
      ],
    ]);
    const result = await runAgentLoop({
      ...baseOptions(gateway, [first.tool, second.tool]),
      maxToolCalls: 1,
    });
    expect(result.stopCause).toBe("stop_condition");
    expect(result.reason).toContain("tool-call limit");
    expect(first.calls).toHaveLength(0);
    expect(second.calls).toHaveLength(0);
  });

  it("C-4: a guarded effect is offered and pauses the batch after its arguments with a real call id/hash", async () => {
    const guarded = fakeTool("patchLayoutDraft", { approval: "human", effect: "apply" });
    const gateway = scriptedGateway([
      [
        {
          toolCalls: [{ id: "call_provider_1", name: "patchLayoutDraft", args: { prompt: "hi" } }],
        },
      ],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [guarded.tool]));
    expect(result.stopCause).toBe("approval_required");
    expect(result.approvalRequired?.toolCalls).toEqual([
      expect.objectContaining({
        toolName: "patchLayoutDraft",
        toolCallId: "call_provider_1",
        argsHash: argsHashOf({ prompt: "hi" }),
        effect: "live_write",
      }),
    ]);
    expect(guarded.calls).toHaveLength(0);
    expect(gateway.requests[0]?.tools.map((tool) => tool.name)).toEqual(["patchLayoutDraft"]);
  });

  it("C-3: a guarded call parks the whole batch with its validated args and executes no sibling", async () => {
    const guarded = fakeTool("patchLayoutDraft", { approval: "human", effect: "apply" });
    const read = fakeTool("readDocument");
    const args = { layoutDocumentId: "doc-1", spec: { root: "root" } };
    const gateway = scriptedGateway([
      [
        {
          toolCalls: [
            { id: "call_read", name: "readDocument" },
            { id: "call_guard", name: "patchLayoutDraft", args },
          ],
        },
      ],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [read.tool, guarded.tool]));
    expect(result.stopCause).toBe("approval_required");
    expect(result.approvalRequired?.toolCalls).toEqual([
      expect.objectContaining({
        toolName: "patchLayoutDraft",
        toolCallId: "call_guard",
        args,
        argsHash: argsHashOf(args),
        effect: "live_write",
      }),
    ]);
    expect(guarded.calls).toHaveLength(0);
    expect(read.calls).toHaveLength(0);
  });

  it("C-4: mixes with a side-effect call run sequentially; pure reads run in parallel", async () => {
    let active = 0;
    let maxActive = 0;
    const make = (name: string, effect: LoopTool["effect"]) =>
      fakeTool(name, {
        effect,
        execute: async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((resolve) => setTimeout(resolve, 10));
          active -= 1;
          return { kind: "result", result: { name } };
        },
      });
    const readA = make("readDocument", "read");
    const readB = make("readOrders", "read");
    const write = make("generateLayoutDraft", "propose");
    const gateway = scriptedGateway([
      [
        {
          toolCalls: [
            { id: "a", name: "readDocument" },
            { id: "b", name: "readOrders" },
          ],
        },
      ],
      [{ text: "done" }],
    ]);
    await runAgentLoop(baseOptions(gateway, [readA.tool, readB.tool]));
    expect(maxActive).toBe(2);

    maxActive = 0;
    const gateway2 = scriptedGateway([
      [
        {
          toolCalls: [
            { id: "a", name: "readDocument" },
            { id: "b", name: "generateLayoutDraft" },
          ],
        },
      ],
      [{ text: "done" }],
    ]);
    await runAgentLoop(baseOptions(gateway2, [readA.tool, write.tool]));
    expect(maxActive).toBe(1);
  });

  it("C-4: a resumed parked batch answers every tool_call in order (auto sibling + guarded decision)", async () => {
    const read = fakeTool("readDocument");
    const guarded = fakeTool("patchLayoutDraft", { approval: "human", effect: "apply" });
    const gateway = scriptedGateway([[{ text: "done" }]]);
    const result = await runAgentLoop({
      ...baseOptions(gateway, [read.tool, guarded.tool]),
      prompt: "Continue after the parked batch",
      history: [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              toolCallId: "call_read",
              toolName: "readDocument",
              args: {},
            },
            {
              type: "tool_call",
              toolCallId: "call_patch",
              toolName: "patchLayoutDraft",
              args: {},
            },
          ],
        },
      ],
      resumedToolCalls: [
        { toolCallId: "call_read", toolName: "readDocument", args: {} },
        { toolCallId: "call_patch", toolName: "patchLayoutDraft", args: {} },
      ],
      approvalDecisions: [
        {
          itemId: "item-1",
          tool: "patchLayoutDraft",
          toolCallId: "call_patch",
          argsHash: argsHashOf({}),
          decision: "rejected",
        },
      ],
    });
    expect(result.stopCause).toBe("model_finished");
    expect(read.calls).toHaveLength(1);
    expect(guarded.calls).toHaveLength(0);
    const toolMessage = gateway.requests[0]?.messages.find((entry) => entry.role === "tool");
    const resultIds = (toolMessage?.content ?? [])
      .filter((part) => part.type === "tool_result")
      .map((part) => (part as { toolCallId: string }).toolCallId);
    expect(resultIds).toEqual(["call_read", "call_patch"]);
    const messages = gateway.requests[0]?.messages ?? [];
    const assistantIndex = messages.findIndex(
      (entry) =>
        entry.role === "assistant" && entry.content.some((part) => part.type === "tool_call"),
    );
    expect(assistantIndex).toBeGreaterThanOrEqual(0);
    expect(messages[assistantIndex + 1]?.role).toBe("tool");
    expect(messages[assistantIndex + 2]?.role).toBe("user");
  });

  it("C-4: parallel read records keep the original tool-call order", async () => {
    const first = fakeTool("readDeliveries", {
      effect: "read",
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { kind: "result", result: { name: "readDeliveries" } };
      },
    });
    const second = fakeTool("readOrders", {
      effect: "read",
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return { kind: "result", result: { name: "readOrders" } };
      },
    });
    const gateway = scriptedGateway([
      [
        {
          toolCalls: [
            { id: "slow", name: "readDeliveries" },
            { id: "fast", name: "readOrders" },
          ],
        },
      ],
      [{ text: "done" }],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [first.tool, second.tool]));
    expect(result.steps.map((step) => step.tool)).toEqual(["readDeliveries", "readOrders"]);
    expect(result.steps.map((step) => step.index)).toEqual([0, 1]);
  });

  it("C-5: every provider attempt is reserved/settled; a failed attempt is released and recorded", async () => {
    const ledgerCalls: string[] = [];
    const budget: LoopBudget = {
      async reserve(input) {
        ledgerCalls.push(`reserve:${input.idempotencyKey}`);
        return { ok: true, reservationId: `res-${ledgerCalls.length}` };
      },
      async consume(input) {
        ledgerCalls.push(`consume:${input.reservationId}:${input.tokens}`);
        return { ok: true as const };
      },
      async release(input) {
        ledgerCalls.push(`release:${input.reservationId}`);
      },
    };
    const gateway = scriptedGateway([
      [
        {
          error: { type: "provider_error", message: "429", status: 429 },
          reachedModel: false,
        },
        { text: "done", usage: { input: 10, output: 5, total: 15 } },
      ],
    ]);
    const result = await runAgentLoop({ ...baseOptions(gateway), budget });
    expect(result.stopCause).toBe("model_finished");
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts[0]?.status).toBe("error");
    expect(result.attempts[1]?.status).toBe("ok");
    expect(result.chargedTokens).toBe(15);
    expect(ledgerCalls.some((entry) => entry.startsWith("reserve:"))).toBe(true);
    expect(ledgerCalls.some((entry) => entry.startsWith("release:"))).toBe(true);
    expect(ledgerCalls.some((entry) => entry.startsWith("consume:") && entry.endsWith(":15"))).toBe(
      true,
    );
  });

  it("C-5: a reserve refusal stops budget_exhausted before any provider call", async () => {
    const gateway = scriptedGateway([[{ text: "should not be called" }]]);
    const result = await runAgentLoop({
      ...baseOptions(gateway),
      budget: {
        reserve: async () => ({ ok: false, reason: "budget_exhausted" }),
        consume: async () => ({ ok: true as const }),
        release: async () => undefined,
      },
    });
    expect(result.stopCause).toBe("budget_exhausted");
    expect(gateway.attempts).toHaveLength(0);
  });

  it("C-5: consume overage releases the hold and stops budget_exhausted", async () => {
    const released: string[] = [];
    const consumed: number[] = [];
    const result = await runAgentLoop({
      ...baseOptions(
        scriptedGateway([[{ text: "done", usage: { input: 10, output: 5, total: 15 } }]]),
      ),
      budget: {
        reserve: async () => ({ ok: true, reservationId: "res-overage", tokens: 100 }),
        consume: async (input) => {
          consumed.push(input.tokens);
          return {
            ok: false as const,
            reason: "budget_exhausted" as const,
            message: "Actual usage exceeds the token limit",
          };
        },
        release: async (input) => {
          released.push(input.reservationId);
        },
      },
    });
    expect(result.stopCause).toBe("budget_exhausted");
    expect(consumed).toEqual([15]);
    expect(released).toEqual(["res-overage"]);
  });

  it("C-5: reached-but-unknown usage charges the reserved estimate and flags unknown", async () => {
    const consumed: number[] = [];
    const released: string[] = [];
    const result = await runAgentLoop({
      ...baseOptions(scriptedGateway([[{ text: "done" }]])),
      reserveTokensPerAttempt: 500,
      budget: {
        reserve: async () => ({ ok: true, reservationId: "res-unknown", tokens: 500 }),
        consume: async (input) => {
          consumed.push(input.tokens);
          return { ok: true as const };
        },
        release: async (input) => {
          released.push(input.reservationId);
        },
      },
    });
    expect(result.stopCause).toBe("model_finished");
    expect(consumed).toEqual([500]);
    expect(released).toEqual([]);
    expect(result.chargedTokens).toBe(500);
    expect(result.usage.unknown).toEqual(expect.arrayContaining(["input", "output", "total"]));
  });

  it("C-5: a reached transport error with unknown usage charges the estimate", async () => {
    const consumed: number[] = [];
    const gateway = scriptedGateway([
      [{ error: { type: "network", message: "socket", retryable: false } }],
    ]);
    const result = await runAgentLoop({
      ...baseOptions(gateway),
      reserveTokensPerAttempt: 300,
      budget: {
        reserve: async () => ({ ok: true, reservationId: "res-net", tokens: 300 }),
        consume: async (input) => {
          consumed.push(input.tokens);
          return { ok: true as const };
        },
        release: async () => undefined,
      },
    });
    expect(result.stopCause).toBe("failed");
    expect(consumed).toEqual([300]);
  });

  it("C-5/C-8: reservation keys are execution-unique and stale holds are reconciled on resume", async () => {
    const seenKeys = new Set<string>();
    let releaseHoldsCalls = 0;
    const budget: LoopBudget = {
      async releaseRunHolds() {
        releaseHoldsCalls += 1;
      },
      async reserve(input) {
        if (seenKeys.has(input.idempotencyKey)) {
          throw new Error("BUDGET_RESERVATION_ALREADY_SETTLED: reused key");
        }
        seenKeys.add(input.idempotencyKey);
        return { ok: true, reservationId: `res-${seenKeys.size}`, tokens: input.tokens };
      },
      async consume() {
        return { ok: true as const };
      },
      async release() {},
    };
    const first = await runAgentLoop({
      ...baseOptions(scriptedGateway([[{ text: "first" }]])),
      budget,
    });
    const second = await runAgentLoop({
      ...baseOptions(scriptedGateway([[{ text: "second" }]])),
      budget,
    });
    expect(first.stopCause).toBe("model_finished");
    expect(second.stopCause).toBe("model_finished");
    expect(releaseHoldsCalls).toBe(2);
    expect(seenKeys.size).toBe(2);
  });

  it("C-2/C-7: cancellation stops before the next model/tool call and keeps completed steps", async () => {
    let cancelled = false;
    const read = fakeTool("readDocument", {
      execute: async () => {
        cancelled = true;
        return { kind: "result", result: { ok: true } };
      },
    });
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument" }] }],
      [{ text: "must not run" }],
    ]);
    const result = await runAgentLoop({
      ...baseOptions(gateway, [read.tool]),
      isCancelled: async () => cancelled,
    });
    expect(result.stopCause).toBe("cancelled");
    expect(result.steps).toHaveLength(1);
    expect(gateway.requests).toHaveLength(1);
  });

  it("C-2: cancellation during an in-flight model call aborts and reports cancelled", async () => {
    let cancelled = false;
    const gateway: ModelGateway = {
      async generate(request) {
        return new Promise<ModelOutput>((_resolve, reject) => {
          const onAbort = () =>
            reject(
              new ModelGatewayError(
                "Model call cancelled",
                { type: "aborted", message: "cancelled", cancelled: true, retryable: false },
                [],
              ),
            );
          if (request.abortSignal?.aborted) onAbort();
          else request.abortSignal?.addEventListener("abort", onAbort, { once: true });
        });
      },
    };
    setTimeout(() => {
      cancelled = true;
    }, 15);
    const result = await runAgentLoop({
      ...baseOptions(gateway),
      isCancelled: () => cancelled,
      cancellationPollMs: 5,
    });
    expect(result.stopCause).toBe("cancelled");
  });

  it("C-7: kill switch and grant revocation are checked before a tool call", async () => {
    let kill = false;
    const read = fakeTool("readDocument", {
      execute: async () => {
        kill = true;
        return { kind: "result", result: { ok: true } };
      },
    });
    const gateway = scriptedGateway([[{ toolCalls: [{ id: "call_1", name: "readDocument" }] }]]);
    const killed = await runAgentLoop({
      ...baseOptions(gateway, [read.tool]),
      checkKillSwitch: async () => (kill ? { stop: true, reason: "tenant" } : { stop: false }),
    });
    expect(killed.stopCause).toBe("cancelled");
    expect(killed.reason).toContain("kill_switch");

    let grant = true;
    const read2 = fakeTool("readDocument", {
      execute: async () => {
        grant = false;
        return { kind: "result", result: { ok: true } };
      },
    });
    const gateway2 = scriptedGateway([[{ toolCalls: [{ id: "call_1", name: "readDocument" }] }]]);
    const revoked = await runAgentLoop({
      ...baseOptions(gateway2, [read2.tool]),
      checkGrant: async () => (grant ? { ok: true } : { ok: false, reason: "revoked" }),
    });
    expect(revoked.stopCause).toBe("failed");
    expect(revoked.error?.type).toBe("authorization");
    expect(gateway2.requests).toHaveLength(1);
  });

  it("C-7: hooks fail closed and before-run blocks spend no model tokens", async () => {
    const gateway = scriptedGateway([[{ text: "must not run" }]]);
    const blocked = await runAgentLoop({
      ...baseOptions(gateway),
      hooks: { beforeRun: () => ({ action: "block", reason: "input refused" }) },
    });
    expect(blocked.stopCause).toBe("stop_condition");
    expect(blocked.reason).toBe("input refused");
    expect(gateway.requests).toHaveLength(0);
    expect(blocked.chargedTokens).toBe(0);

    const read = fakeTool("readDocument");
    const gateway2 = scriptedGateway([[{ toolCalls: [{ id: "call_1", name: "readDocument" }] }]]);
    const failed = await runAgentLoop({
      ...baseOptions(gateway2, [read.tool]),
      hooks: {
        beforeTool: () => {
          throw new Error("guardrail crashed");
        },
      },
    });
    expect(failed.stopCause).toBe("failed");
    expect(failed.error?.type).toBe("hook_fail_closed");
    expect(failed.hookFailures[0]?.stage).toBe("before-tool");
    expect(read.calls).toHaveLength(0);
  });

  it("C-7: after-model retry re-enters the same step and is bounded", async () => {
    let seen = 0;
    const gateway = scriptedGateway([[{ text: "first" }], [{ text: "second" }]]);
    const result = await runAgentLoop({
      ...baseOptions(gateway),
      maxSteps: 1,
      hooks: {
        afterModel: () => {
          seen += 1;
          return seen === 1 ? { action: "retry" } : { action: "allow" };
        },
      },
    });
    expect(result.stopCause).toBe("model_finished");
    expect(result.finalText).toBe("second");
    expect(gateway.requests).toHaveLength(2);
    expect(result.iterations).toBe(1);
  });

  it("C-7: after-iteration retry is bounded across re-entries", async () => {
    const read = fakeTool("readDocument");
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument" }] }],
      [{ toolCalls: [{ id: "call_2", name: "readDocument" }] }],
      [{ text: "never" }],
    ]);
    const result = await runAgentLoop({
      ...baseOptions(gateway, [read.tool]),
      maxHookRetries: 1,
      hooks: { afterIteration: () => ({ action: "retry" }) },
    });
    expect(result.stopCause).toBe("failed");
    expect(result.error?.type).toBe("hook_fail_closed");
    expect(result.hookFailures).toEqual([
      { stage: "after-iteration", reason: "retry budget exhausted" },
    ]);
    expect(gateway.requests).toHaveLength(2);
  });

  it("C-7: rejects malformed hook replacement messages and fails closed", async () => {
    const gateway = scriptedGateway([[{ text: "must not run" }]]);
    const result = await runAgentLoop({
      ...baseOptions(gateway),
      hooks: {
        beforeModel: () => ({
          action: "replace",
          value: { messages: [{ role: "user", content: "not-an-array" }] },
        }),
      },
    });
    expect(result.stopCause).toBe("failed");
    expect(result.error?.type).toBe("hook_fail_closed");
    expect(gateway.requests).toHaveLength(0);
  });

  it("C-10: an unbounded transcript fails closed without calling the model", async () => {
    const gateway = scriptedGateway([[{ text: "must not run" }]]);
    const result = await runAgentLoop({
      ...baseOptions(gateway),
      system: "s".repeat(2000),
      maxTranscriptChars: 100,
    });
    expect(result.stopCause).toBe("failed");
    expect(result.error?.type).toBe("transcript_overflow");
    expect(gateway.requests).toHaveLength(0);
  });

  it("C-7: after-tool retry is refused for a non-idempotent tool", async () => {
    const write = fakeTool("generateLayoutDraft", { effect: "propose" });
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "generateLayoutDraft" }] }],
    ]);
    const result = await runAgentLoop({
      ...baseOptions(gateway, [write.tool]),
      hooks: { afterTool: () => ({ action: "retry" }) },
    });
    expect(result.stopCause).toBe("stop_condition");
    expect(result.reason).toContain("non-idempotent");
    expect(write.calls).toHaveLength(1);
  });

  it("C-6: structured output is validated, repaired once, then invalid_output; fallback is flagged", async () => {
    const schema = z.object({ answer: z.string() });
    const gateway = scriptedGateway([[{ text: "not json" }], [{ text: '{"answer":"ok"}' }]]);
    const repaired = await runAgentLoop({ ...baseOptions(gateway), output: { schema } });
    expect(repaired.stopCause).toBe("model_finished");
    expect(repaired.output).toEqual({ answer: "ok" });
    expect(repaired.outputSource).toBe("model");
    expect(repaired.iterations).toBe(2);

    const exhaustedGateway = scriptedGateway([
      [{ text: "not json" }],
      [{ text: "still not json" }],
    ]);
    const exhausted = await runAgentLoop({
      ...baseOptions(exhaustedGateway),
      output: { schema },
    });
    expect(exhausted.stopCause).toBe("invalid_output");
    expect(exhausted.output).toBeUndefined();

    const fallbackGateway = scriptedGateway([[{ text: "not json" }], [{ text: "still not json" }]]);
    const fallback = await runAgentLoop({
      ...baseOptions(fallbackGateway),
      output: { schema, fallback: () => ({ answer: "fallback" }) },
    });
    expect(fallback.stopCause).toBe("model_finished");
    expect(fallback.usedFallback).toBe(true);
    expect(fallback.output).toEqual({ answer: "fallback" });
  });

  it("C-10: preserves provider options (signed thinking) and tool_call_id across the transcript", async () => {
    const read = fakeTool("readDocument");
    const gateway = scriptedGateway([
      [
        {
          reasoning: [{ text: "thinking", providerOptions: { anthropic: { signature: "sig-1" } } }],
          toolCalls: [{ id: "call_roundtrip", name: "readDocument" }],
        },
      ],
      [{ text: "done" }],
    ]);
    const result = await runAgentLoop(baseOptions(gateway, [read.tool]));
    const second = gateway.requests[1];
    const assistant = second?.messages.find((entry) => entry.role === "assistant");
    const reasoning = assistant?.content.find((part) => part.type === "reasoning");
    expect(reasoning?.type).toBe("reasoning");
    if (reasoning?.type === "reasoning") {
      expect(reasoning.providerOptions).toEqual({ anthropic: { signature: "sig-1" } });
    }
    const toolCall = assistant?.content.find((part) => part.type === "tool_call");
    const toolResult = second?.messages
      .flatMap((entry) => entry.content)
      .find((part) => part.type === "tool_result");
    expect(toolCall?.type === "tool_call" ? toolCall.toolCallId : undefined).toBe("call_roundtrip");
    expect(toolResult?.type === "tool_result" ? toolResult.toolCallId : undefined).toBe(
      "call_roundtrip",
    );
    expect(result.stopCause).toBe("model_finished");
  });

  it("C-10: truncation is bounded and explicit", async () => {
    const read = fakeTool("readDocument", {
      execute: async () => ({ kind: "result", result: { blob: "x".repeat(2000) } }),
    });
    const gateway = scriptedGateway([
      [{ toolCalls: [{ id: "call_1", name: "readDocument" }] }],
      [{ text: "done" }],
    ]);
    const result = await runAgentLoop({
      ...baseOptions(gateway, [read.tool]),
      prompt: "y".repeat(2000),
      maxTranscriptChars: 500,
    });
    expect(result.truncated).toBe(true);
    expect(JSON.stringify(result.messages)).toContain("transcript truncated");
  });

  it("C-5: aggregates verified usage and flags unknown details honestly", async () => {
    const gateway = scriptedGateway([[{ text: "done", usage: { input: 10, output: 4 } }]]);
    const result = await runAgentLoop(baseOptions(gateway));
    expect(result.usage.input).toBe(10);
    expect(result.usage.output).toBe(4);
    expect(result.usage.total).toBeNull();
    expect(result.usage.unknown).toContain("total");
    expect(result.chargedTokens).toBe(14);
  });
});
