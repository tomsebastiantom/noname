import { describe, expect, it, vi } from "vitest";
import { type ModelCallInput, type ModelGateway, normalizeProviderUsage } from "../llm";
import { runAgentEvalCli } from "./cli";

/**
 * Agent-eval CLI logic (round 2 P2-J): the domain module takes the live runtime factory by
 * injection; it never imports the composition root/DB. Exit codes: 0 pass, 1 case failed/errored,
 * 2 could-not-run (invalid args / live unavailable).
 */
const unavailableFactory = () => ({
  ok: false as const,
  reason: "DATABASE_URL is required for test",
});

describe("agent-eval CLI logic (injected live runtime)", () => {
  it("rejects a lone --model-provider/--model before touching the runtime factory", async () => {
    let called = 0;
    const deps = {
      createLiveEvalRuntime: () => {
        called += 1;
        return unavailableFactory();
      },
    };
    await expect(
      runAgentEvalCli(["--mode=live", "--model-provider=prov-openai"], deps),
    ).rejects.toMatchObject({ code: "AGENT_EVAL_INVALID_ARGUMENT" });
    await expect(runAgentEvalCli(["--mode=live", "--model=gpt-a"], deps)).rejects.toMatchObject({
      code: "AGENT_EVAL_INVALID_ARGUMENT",
    });
    expect(called).toBe(0);
  });

  it("maps a missing live runtime composition onto AGENT_EVAL_LIVE_UNAVAILABLE (exit 2)", async () => {
    await expect(
      runAgentEvalCli(["--mode=live"], {
        createLiveEvalRuntime: () => ({
          ok: false,
          reason: "VAULT_ADDR and VAULT_TOKEN are required",
        }),
      }),
    ).rejects.toMatchObject({
      code: "AGENT_EVAL_LIVE_UNAVAILABLE",
      httpStatus: 503,
      details: { reason: "VAULT_ADDR and VAULT_TOKEN are required" },
    });
  });

  it("runs the fixture suite with an injected (unused) runtime factory and exits 0", async () => {
    const lines: string[] = [];
    const code = await runAgentEvalCli(["--case=site-builder.golden"], {
      createLiveEvalRuntime: () => {
        throw new Error("live runtime must not be built in fixture mode");
      },
      log: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("mode=fixture");
    expect(lines.join("\n")).toContain("failed=0 error=0");
  });

  it("rejects unknown arguments with AGENT_EVAL_INVALID_ARGUMENT", async () => {
    await expect(
      runAgentEvalCli(["--nope=1"], { createLiveEvalRuntime: unavailableFactory }),
    ).rejects.toMatchObject({ code: "AGENT_EVAL_INVALID_ARGUMENT" });
  });

  it("forwards the live runtime's per-attempt admission and usage hooks into the live driver", async () => {
    const requests: ModelCallInput[] = [];
    const gateway: ModelGateway = {
      async generate(request) {
        const callIndex = requests.length;
        requests.push(request);
        const startedAt = Date.now();
        await request.lifecycle?.beforeAttempt?.({
          attempt: 1,
          maxAttempts: 1,
          providerId: "prov-openai",
          providerKind: "openai_compatible",
          modelId: "live-test",
          credentialId: "cred-live",
          funding: "tenant",
          startedAt,
        });
        const usage = normalizeProviderUsage(
          { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          {},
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
        const message =
          callIndex === 0
            ? {
                role: "assistant" as const,
                content: [
                  {
                    type: "tool_call" as const,
                    toolCallId: "call-1",
                    toolName: "readContentInventory",
                    args: { type: "page", limit: 10 },
                  },
                ],
              }
            : { role: "assistant" as const, content: [{ type: "text" as const, text: "done" }] };
        return {
          ...outcome,
          message,
          finishReason: callIndex === 0 ? "tool-calls" : "stop",
          attempts: [outcome],
        };
      },
    };
    const assertAttemptAdmission = vi.fn(async () => {});
    const recordUsage = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const lines: string[] = [];
    const code = await runAgentEvalCli(
      ["--mode=live", "--case=site-builder.external-effect-refused"],
      {
        createLiveEvalRuntime: () => ({
          ok: true,
          runtime: {
            gateway,
            resolveRunSelection: async () => ({
              model: { providerId: "prov-openai", modelId: "live-test" },
              funding: "tenant",
              credentialId: "cred-live",
              userId: "eval-user",
              agentType: "site_builder",
              channel: "agent_eval",
              runTokensLimit: null,
            }),
            assertAttemptAdmission,
            recordUsage,
            close,
          },
        }),
        log: (line) => lines.push(line),
      },
    );
    if (code !== 0) throw new Error(`cli exit ${code}: ${lines.join(" | ")}`);
    expect(code).toBe(0);
    // Planner turn 1 (tool call) + planner turn 2 (final text).
    expect(requests).toHaveLength(2);
    expect(assertAttemptAdmission).toHaveBeenCalledTimes(2);
    expect(assertAttemptAdmission).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        model: { providerId: "prov-openai", modelId: "live-test" },
        credentialId: "cred-live",
        funding: "tenant",
        channel: "agent_eval",
      }),
    );
    expect(recordUsage).toHaveBeenCalledTimes(2);
    expect(recordUsage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        userId: "eval-user",
        agentType: "site_builder",
        credentialId: "cred-live",
        providerId: "prov-openai",
        funding: "tenant",
        model: "live-test",
        tokensTotal: 5,
      }),
    );
    expect(close).toHaveBeenCalledTimes(1);
  });
});
