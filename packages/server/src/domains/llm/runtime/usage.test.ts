import { describe, expect, it } from "vitest";
import { chargeableTokens, emptyUsage, normalizeProviderUsage, sumUsage } from "./usage";

describe("AR-C1 usage normalisation", () => {
  it("normalises the AI SDK LanguageModelUsage shape and keeps raw", () => {
    const usage = normalizeProviderUsage({
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      inputTokenDetails: { noCacheTokens: 65, cacheReadTokens: 30, cacheWriteTokens: 5 },
      outputTokenDetails: { textTokens: 13, reasoningTokens: 7 },
      raw: { prompt_tokens: 100 },
    });
    expect(usage).toMatchObject({
      input: 100,
      output: 20,
      total: 120,
      cacheRead: 30,
      cacheWrite: 5,
      reasoning: 7,
      unknown: [],
      costMicros: null,
      costUnknown: true,
    });
    expect(usage.raw).toEqual({ prompt_tokens: 100 });
  });

  it("missing details stay unknown; a reported zero is a known zero", () => {
    const missing = normalizeProviderUsage({ inputTokens: 10 });
    expect(missing.input).toBe(10);
    expect(missing.output).toBeNull();
    expect(missing.total).toBeNull();
    expect(missing.unknown).toEqual(["output", "total", "cacheRead", "cacheWrite", "reasoning"]);

    const zero = normalizeProviderUsage({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      inputTokenDetails: { cacheReadTokens: 0, cacheWriteTokens: 0 },
      outputTokenDetails: { reasoningTokens: 0 },
    });
    expect(zero.input).toBe(0);
    expect(zero.output).toBe(0);
    expect(zero.total).toBe(0);
    expect(zero.cacheRead).toBe(0);
    expect(zero.cacheWrite).toBe(0);
    expect(zero.reasoning).toBe(0);
    expect(zero.unknown).toEqual([]);
  });

  it("normalises recorded OpenAI provider usage (cached + reasoning details)", () => {
    const usage = normalizeProviderUsage({
      prompt_tokens: 50,
      completion_tokens: 9,
      total_tokens: 59,
      prompt_tokens_details: { cached_tokens: 12 },
      completion_tokens_details: { reasoning_tokens: 3 },
    });
    expect(usage).toMatchObject({
      input: 50,
      output: 9,
      total: 59,
      cacheRead: 12,
      cacheWrite: null,
      reasoning: 3,
    });
    expect(usage.unknown).toEqual(["cacheWrite"]);
  });

  it("normalises recorded Anthropic provider usage; total stays unknown instead of derived", () => {
    const usage = normalizeProviderUsage({
      input_tokens: 40,
      output_tokens: 8,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
    });
    expect(usage).toMatchObject({
      input: 40,
      output: 8,
      total: null,
      cacheRead: 10,
      cacheWrite: 5,
      reasoning: null,
    });
    expect(usage.unknown).toEqual(["total", "reasoning"]);
  });

  it("negative/invalid counts are unknown, never negative", () => {
    const usage = normalizeProviderUsage({
      inputTokens: -1,
      outputTokens: Number.NaN,
      totalTokens: 1.5,
    });
    expect(usage.input).toBeNull();
    expect(usage.output).toBeNull();
    expect(usage.total).toBeNull();
    expect(usage.unknown).toContain("input");
  });

  it("aggregates only known fields and flags a partial total", () => {
    const a = normalizeProviderUsage({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      inputTokenDetails: { cacheReadTokens: 1, cacheWriteTokens: 1 },
      outputTokenDetails: { reasoningTokens: 1 },
    });
    const b = normalizeProviderUsage({ inputTokens: 20, outputTokens: 7 });
    const sum = sumUsage([a, b]);
    expect(sum.input).toBe(30);
    expect(sum.output).toBe(12);
    expect(sum.total).toBeNull();
    expect(sum.unknown).toContain("total");
    expect(sum.costUnknown).toBe(true);
    expect(chargeableTokens(a)).toBe(15);
    expect(chargeableTokens(b)).toBe(27);
    expect(chargeableTokens(emptyUsage())).toBe(0);
  });

  it("honours a supplied cost and keeps unknown flags otherwise", () => {
    const known = normalizeProviderUsage({ inputTokens: 1, outputTokens: 2 }, { costMicros: 34 });
    expect(known.costMicros).toBe(34);
    expect(known.costUnknown).toBe(false);
    const unknown = normalizeProviderUsage({ inputTokens: 1 }, { costUnknown: true });
    expect(unknown.costUnknown).toBe(true);
  });
});
