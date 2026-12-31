import { describe, expect, it } from "vitest";
import type { AIPipeline, AgentGenerationOptions } from "../ai-generation";
import { bindGenerationActor, generationActorFromRunContext } from "./generation-actor";

function fakePipeline(captured: AgentGenerationOptions[]) {
  const record = (
    _orgId: string,
    _a: unknown,
    _b: unknown,
    _c: unknown,
    options?: AgentGenerationOptions,
  ) => {
    captured.push(options ?? {});
    return Promise.resolve({
      generationId: "g",
      model: "m",
      tokens: 1,
      attempts: 1,
      mode: "mock",
      proposal: {},
    }) as never;
  };
  return {
    generateDraft: (
      orgId: string,
      target: unknown,
      input: unknown,
      options?: AgentGenerationOptions,
    ) => {
      captured.push(options ?? {});
      return Promise.resolve({
        generationId: "g",
        model: "m",
        tokens: 1,
        attempts: 1,
        mode: "mock",
        proposal: {},
      }) as never;
    },
    generateLayout: (
      orgId: string,
      prompt: unknown,
      context: unknown,
      options?: AgentGenerationOptions,
    ) => {
      captured.push(options ?? {});
      return Promise.resolve({}) as never;
    },
    generateContent: (
      orgId: string,
      ct: unknown,
      prompt: unknown,
      locale: unknown,
      options?: AgentGenerationOptions,
    ) => {
      captured.push(options ?? {});
      return Promise.resolve({}) as never;
    },
    generateAggregateType: (
      orgId: string,
      at: unknown,
      description: unknown,
      options?: AgentGenerationOptions,
    ) => {
      captured.push(options ?? {});
      return Promise.resolve({}) as never;
    },
    generateForm: record as never,
    generateWorkflow: record as never,
  } as unknown as AIPipeline;
}

describe("agent generation attribution", () => {
  it("maps the run's acting user (onBehalfOf) into every generation call", async () => {
    const captured: AgentGenerationOptions[] = [];
    const bound = bindGenerationActor(fakePipeline(captured), {
      orgId: "org-1",
      taskId: "task-1",
      agentSlug: "writer",
      onBehalfOf: "user-1",
      agentType: "content_writer",
    });
    await bound.generateDraft("org-1", "content", {} as never);
    await bound.generateLayout("org-1", "prompt", {}, undefined);
    expect(captured).toHaveLength(2);
    expect(captured[0]?.actor).toMatchObject({
      userId: "user-1",
      agentType: "content_writer",
      runId: "task-1",
      taskId: "task-1",
    });
    expect(captured[1]?.actor?.userId).toBe("user-1");
  });

  it("keeps an explicit actor on the call and leaves system contexts unbound", async () => {
    const captured: AgentGenerationOptions[] = [];
    const bound = bindGenerationActor(fakePipeline(captured), null);
    await bound.generateDraft("org-1", "content", {} as never, { actor: { userId: "explicit" } });
    expect(captured[0]?.actor?.userId).toBe("explicit");
    expect(generationActorFromRunContext(null)).toBeUndefined();
    expect(
      generationActorFromRunContext({ orgId: "o", taskId: "t", agentSlug: "", onBehalfOf: "" }),
    ).toBeUndefined();
  });
});
