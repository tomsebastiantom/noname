import { describe, expect, it } from "vitest";
import { isLlmError } from "../errors";
import {
  parseAlertThresholdsJson,
  parseLimitsJson,
  parseLimitsMapJson,
  parseModelRefJson,
  parseModelRefListJson,
  parseScopedPolicyMapJson,
  parseStringListJson,
  parseStringMapJson,
} from "./policy-json";

/**
 * Fail-closed policy JSONB parsing (review P2-13): malformed stored policy must raise a typed
 * `LLM_SCHEMA_INVALID` error, never silently widen to `null` (= allow all) or `{}` (= uncapped).
 */

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (cause) {
    return isLlmError(cause) ? cause.code : String(cause);
  }
}

describe("policy JSONB parsers fail closed", () => {
  it("accepts valid limits and rejects malformed values / unknown dimensions", () => {
    expect(parseLimitsJson({ monthlyTokens: 1000, runTokens: null }, "f")).toEqual({
      monthlyTokens: 1000,
    });
    expect(parseLimitsJson({}, "f")).toEqual({});
    for (const bad of [
      null,
      [],
      "x",
      { monthlyTokens: "1000" },
      { monthlyTokens: -1 },
      { monthlyTokens: 1.5 },
      { monthlyTokens: Number.MAX_SAFE_INTEGER + 1 },
      { monthly_tokens: 1000 },
    ]) {
      expect(
        codeOf(() => parseLimitsJson(bad, "f")),
        JSON.stringify(bad),
      ).toBe("LLM_SCHEMA_INVALID");
    }
  });

  it("rejects malformed user-limit maps", () => {
    expect(codeOf(() => parseLimitsMapJson({ "user-1": null }, "userLimits"))).toBe(
      "LLM_SCHEMA_INVALID",
    );
    expect(codeOf(() => parseLimitsMapJson([], "userLimits"))).toBe("LLM_SCHEMA_INVALID");
    expect(parseLimitsMapJson({ "user-1": { monthlyTokens: 10 } }, "userLimits")).toEqual({
      "user-1": { monthlyTokens: 10 },
    });
  });

  it("treats null as unset for nullable model lists but rejects malformed entries (never filters)", () => {
    expect(parseModelRefListJson(null, "allowed")).toBeNull();
    expect(parseModelRefListJson(undefined, "allowed")).toBeNull();
    expect(parseModelRefListJson([], "allowed")).toEqual([]);
    expect(parseModelRefListJson([{ providerId: "p", modelId: "m" }], "allowed")).toEqual([
      { providerId: "p", modelId: "m" },
    ]);
    for (const bad of [
      "not-an-array",
      {},
      [{ providerId: "p" }],
      [{ providerId: "p", modelId: "m", extra: true }],
      [null],
      [{ providerId: "", modelId: "m" }],
      [{ providerId: "p", modelId: 5 }],
    ]) {
      expect(
        codeOf(() => parseModelRefListJson(bad, "allowed")),
        JSON.stringify(bad),
      ).toBe("LLM_SCHEMA_INVALID");
    }
  });

  it("rejects malformed single model refs", () => {
    expect(parseModelRefJson(null, "f")).toBeNull();
    expect(parseModelRefJson({ providerId: "p", modelId: "m" }, "f")).toEqual({
      providerId: "p",
      modelId: "m",
    });
    expect(codeOf(() => parseModelRefJson({ providerId: "p", modelId: 1 }, "f"))).toBe(
      "LLM_SCHEMA_INVALID",
    );
  });

  it("rejects malformed provider/credential id lists and string maps", () => {
    expect(parseStringListJson(null, "f")).toBeNull();
    expect(parseStringListJson(["a"], "f")).toEqual(["a"]);
    expect(codeOf(() => parseStringListJson(["a", 5], "f"))).toBe("LLM_SCHEMA_INVALID");
    expect(codeOf(() => parseStringListJson("a", "f"))).toBe("LLM_SCHEMA_INVALID");
    expect(parseStringMapJson({ p: "c" }, "f")).toEqual({ p: "c" });
    expect(codeOf(() => parseStringMapJson({ p: 5 }, "f"))).toBe("LLM_SCHEMA_INVALID");
    expect(codeOf(() => parseStringMapJson([], "f"))).toBe("LLM_SCHEMA_INVALID");
  });

  it("validates scoped-policy maps strictly (unknown keys, nested limits, allowlists)", () => {
    expect(
      parseScopedPolicyMapJson(
        {
          site_builder: {
            limits: { monthlyTokens: 10 },
            allowedModels: [{ providerId: "p", modelId: "m" }],
            defaultModel: { providerId: "p", modelId: "m" },
            defaultCredentialId: "cred-1",
          },
        },
        "agentTypeOverrides",
      ),
    ).toEqual({
      site_builder: {
        limits: { monthlyTokens: 10 },
        allowedModels: [{ providerId: "p", modelId: "m" }],
        defaultModel: { providerId: "p", modelId: "m" },
        defaultCredentialId: "cred-1",
      },
    });
    for (const bad of [
      { x: { unknownKey: 1 } },
      { x: { limits: { monthlyTokens: "10" } } },
      { x: { allowedModels: "all" } },
      { x: { defaultCredentialId: 5 } },
      { x: "not-an-object" },
    ]) {
      expect(codeOf(() => parseScopedPolicyMapJson(bad, "agentTypeOverrides"))).toBe(
        "LLM_SCHEMA_INVALID",
      );
    }
  });

  it("validates alert thresholds (percent 1..100) and rejects unknown keys", () => {
    expect(parseAlertThresholdsJson(null, "f")).toBeNull();
    expect(parseAlertThresholdsJson({}, "f")).toEqual({});
    expect(parseAlertThresholdsJson({ monthlyTokensPercent: 80 }, "f")).toEqual({
      monthlyTokensPercent: 80,
    });
    for (const bad of [
      { monthlyTokensPercent: 0 },
      { monthlyTokensPercent: 101 },
      { monthlyTokensPercent: 80.5 },
      { monthlyTokensPercent: "80" },
      { other: 1 },
    ]) {
      expect(codeOf(() => parseAlertThresholdsJson(bad, "f"))).toBe("LLM_SCHEMA_INVALID");
    }
  });
});
