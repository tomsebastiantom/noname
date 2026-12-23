import { describe, expect, it } from "vitest";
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
});
