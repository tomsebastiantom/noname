import { describe, expect, it, vi } from "vitest";
import {
  AgentGenerationInvalidError,
  AIProviderUnavailableError,
  ContentParseError,
} from "./errors";
import type { LLMInput, LLMProvider } from "./ports";
import { createAIPipeline } from "./service";

/**
 * The bounded retry and propose-time validation (F4 D4), on the one implementation every draft tool uses.
 *
 * The RFC/plan rule is exact: **one** retry, retried only for a failed verdict or a `ContentParseError`, never for a
 * provider failure or a server bug, and a second refusal returns nothing at all. Each case is named separately because
 * they were separate bugs in the forms target this pattern comes from (B4).
 */

function pipelineWith(provider: LLMProvider) {
  return createAIPipeline({
    secrets: { resolveLLMProvider: async () => provider },
  });
}

function scriptedProvider(responses: Array<unknown | Error>): LLMProvider & {
  generate: ReturnType<typeof vi.fn>;
} {
  let call = 0;
  const generate = vi.fn(async (_req: LLMInput) => {
    const next = responses[call] ?? responses[responses.length - 1];
    call += 1;
    if (next instanceof Error) throw next;
    return { response: next, model: "scripted", tokens: 5 };
  });
  return { kind: "live" as const, generate };
}

const valid = { title: "Bonjour" };

describe("AIPipeline.generateDraft", () => {
  it("returns a validated proposal and the attempt it took", async () => {
    const pipeline = pipelineWith(scriptedProvider([valid]));
    const validate = vi.fn(async () => ({ ok: true as const }));
    const result = await pipeline.generateDraft("org-1", "translation", {
      prompt: "translate",
      validate,
    });
    expect(result.proposal).toEqual(valid);
    expect(result.attempts).toBe(1);
    expect(result.mode).toBe("live");
    expect(validate).toHaveBeenCalledTimes(1);
  });

  it("retries exactly once when the validator refuses, and carries the problems into the second prompt", async () => {
    const provider = scriptedProvider([{ broken: true }, valid]);
    const pipeline = pipelineWith(provider);
    const validate = vi.fn(async (candidate: unknown) =>
      (candidate as { broken?: boolean }).broken
        ? { ok: false as const, problems: ["title must be a string"] }
        : { ok: true as const },
    );
    const result = await pipeline.generateDraft("org-1", "translation", {
      prompt: "translate",
      validate,
    });
    expect(result.attempts).toBe(2);
    expect(result.proposal).toEqual(valid);
    expect(provider.generate).toHaveBeenCalledTimes(2);
    const secondPrompt = String(provider.generate.mock.calls[1]?.[0]?.prompt);
    expect(secondPrompt).toContain("title must be a string");
  });

  it("proposes nothing when both attempts are refused", async () => {
    const pipeline = pipelineWith(scriptedProvider([{ broken: true }, { broken: true }]));
    const validate = async () => ({ ok: false as const, problems: ["still broken"] });
    const error = await pipeline
      .generateDraft("org-1", "audience", { prompt: "rule", validate })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AgentGenerationInvalidError);
    expect(error).toMatchObject({ attempts: 2, tokens: 10 });
  });

  it("retries a response that was not JSON (ContentParseError), then succeeds", async () => {
    const provider = scriptedProvider([new ContentParseError("not JSON", 3), valid]);
    const pipeline = pipelineWith(provider);
    const result = await pipeline.generateDraft("org-1", "template", {
      prompt: "template",
      validate: async () => ({ ok: true as const }),
    });
    expect(result.attempts).toBe(2);
    expect(result.tokens).toBe(8);
    expect(provider.generate).toHaveBeenCalledTimes(2);
  });

  it("does NOT retry a provider failure — a 401 answered twice is still a 401", async () => {
    const provider = scriptedProvider([new AIProviderUnavailableError("provider down")]);
    const pipeline = pipelineWith(provider);
    await expect(
      pipeline.generateDraft("org-1", "redirect_map", {
        prompt: "map",
        validate: async () => ({ ok: true as const }),
      }),
    ).rejects.toBeInstanceOf(AIProviderUnavailableError);
    expect(provider.generate).toHaveBeenCalledTimes(1);
  });

  it("does NOT retry an unexpected error — a storage bug must not buy a second paid generation", async () => {
    const provider = scriptedProvider([new TypeError("cannot read property of undefined")]);
    const pipeline = pipelineWith(provider);
    await expect(
      pipeline.generateDraft("org-1", "content", {
        prompt: "content",
        validate: async () => ({ ok: true as const }),
      }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(provider.generate).toHaveBeenCalledTimes(1);
  });

  it("sums the tokens of every attempt, so a retry's cost is visible", async () => {
    const pipeline = pipelineWith(scriptedProvider([{ broken: true }, valid]));
    const result = await pipeline.generateDraft("org-1", "layout", {
      prompt: "layout",
      validate: async (candidate: unknown) =>
        (candidate as { broken?: boolean }).broken
          ? { ok: false as const, problems: ["refused"] }
          : { ok: true as const },
    });
    expect(result.tokens).toBe(10);
  });
});
