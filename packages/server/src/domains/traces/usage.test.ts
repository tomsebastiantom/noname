import { describe, expect, it } from "vitest";
import { resolveTracePolicy } from "./payloads";
import { TOKEN_USAGE_FIELDS } from "./types";
import { normalizeTokenUsage } from "./usage";

describe("normalized token usage", () => {
  it("flags every unreported field as unknown instead of silently zero", () => {
    const usage = normalizeTokenUsage(null);

    expect(usage.input).toBeNull();
    expect(usage.output).toBeNull();
    expect(usage.total).toBeNull();
    expect(usage.cacheRead).toBeNull();
    expect(usage.cacheWrite).toBeNull();
    expect(usage.reasoning).toBeNull();
    expect(usage.unknownFields).toEqual([...TOKEN_USAGE_FIELDS]);
    expect(usage.costMicros).toBeNull();
    expect(usage.costUnknown).toBe(true);
    expect(usage.rawJson).toBeNull();
  });

  it("keeps a reported zero as known and only flags the omitted details", () => {
    const usage = normalizeTokenUsage({ input: 0, output: 20 });

    expect(usage.input).toBe(0);
    expect(usage.output).toBe(20);
    expect(usage.total).toBeNull();
    expect(usage.unknownFields).toEqual(["total", "cacheRead", "cacheWrite", "reasoning"]);
    expect(usage.costUnknown).toBe(true);
  });

  it("does not derive a total from input and output", () => {
    const usage = normalizeTokenUsage({ input: 10, output: 5 });
    expect(usage.total).toBeNull();
    expect(usage.unknownFields).toContain("total");
  });

  it("records provider cache/reasoning details and a real cost", () => {
    const usage = normalizeTokenUsage({
      input: 10,
      output: 5,
      total: 15,
      cacheRead: 3,
      cacheWrite: 2,
      reasoning: 1,
      costMicros: 0,
      raw: { input_tokens: 10, output_tokens: 5 },
    });

    expect(usage.unknownFields).toEqual([]);
    expect(usage.costMicros).toBe(0);
    expect(usage.costUnknown).toBe(false);
    expect(usage.rawJson).toBe('{"input_tokens":10,"output_tokens":5}');
  });

  it("honours an explicit costUnknown even when a cost number was supplied", () => {
    const usage = normalizeTokenUsage({ input: 1, costMicros: 5, costUnknown: true });
    expect(usage.costUnknown).toBe(true);
  });

  it("serializes dangerous raw usage values without failing the span", () => {
    const cyclic: Record<string, unknown> = { tokens: 3n };
    cyclic.self = cyclic;
    const usage = normalizeTokenUsage({ raw: cyclic });
    expect(usage.rawJson).toContain('"tokens":"3"');
    expect(usage.rawJson).toContain('"self":"[Circular]"');
  });

  it("redacts sensitive raw usage keys like any other payload", () => {
    const usage = normalizeTokenUsage({
      raw: {
        input_tokens: 10,
        apiKey: "sk-secret",
        access_token: "tok",
        max_tokens: 500,
      },
    });
    expect(JSON.parse(String(usage.rawJson))).toEqual({
      input_tokens: 10,
      apiKey: "[REDACTED]",
      access_token: "[REDACTED]",
      max_tokens: 500,
    });
  });

  it("bounds oversized raw usage with a hash/size marker instead of inlining it", () => {
    const usage = normalizeTokenUsage(
      { raw: { detail: "x".repeat(200), password: "secret" } },
      resolveTracePolicy({ maxInlineBytes: 64 }),
    );
    const raw = JSON.parse(String(usage.rawJson));
    expect(raw).toMatchObject({ _trace_omitted: "inline_limit" });
    expect(usage.rawJson).not.toContain("secret");
    expect(usage.rawJson).not.toContain("xxxxxxxx");
    expect(raw.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(raw.bytes).toBeGreaterThan(64);
  });

  it("respects a none-mode policy for raw usage", () => {
    const usage = normalizeTokenUsage(
      { raw: { input_tokens: 10 } },
      resolveTracePolicy({ mode: "none" }),
    );
    expect(JSON.parse(String(usage.rawJson))).toEqual({ _trace_omitted: "policy" });
  });

  it("rejects negative, fractional and non-numeric counts", () => {
    for (const value of [-1, 1.5, Number.NaN, "10"]) {
      expect(() => normalizeTokenUsage({ input: value as number })).toThrowError(
        /usage\.input must be a non-negative integer/,
      );
    }
    expect(() => normalizeTokenUsage({ costMicros: -5 })).toThrowError(
      /usage\.costMicros must be a non-negative integer/,
    );
  });
});
