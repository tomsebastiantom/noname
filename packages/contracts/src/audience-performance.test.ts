import { describe, expect, it } from "vitest";
import { audiencePerformanceSummarySchema, MIN_AUDIENCE_SAMPLE_SIZE } from "./audience-performance";

/**
 * The aggregate's shape **and** its invariants (CON-03). The client used to enforce these with a hand-written guard, and that
 * guard got one of them wrong: it demanded every count be null for `outcomes_suppressed`, while the server keeps exposure
 * reportable at that status — so a legitimate row would have been dropped and the panel would have shown "no data".
 */
function binding(overrides: Record<string, unknown> = {}) {
  return {
    audienceDefinitionVersion: 2,
    bindingId: "binding-1",
    bindingVersion: 1,
    sampleStatus: "available",
    servedDecisionCount: 120,
    renderedDecisionCount: 97,
    exposedAccountCount: 85,
    outcomeAccountCount: 12,
    outcomeRate: 12 / 85,
    ...overrides,
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    audienceKey: "recent_buyer",
    from: "2026-11-01T00:00:00.000Z",
    to: "2026-11-30T00:00:00.000Z",
    rateLabel: "observational_not_causal",
    rateDenominator: "exposedAccountCount",
    minimumSampleSize: MIN_AUDIENCE_SAMPLE_SIZE,
    bindings: [binding()],
    ...overrides,
  };
}

describe("audience performance aggregate", () => {
  it("accepts an available row and both suppression shapes", () => {
    expect(audiencePerformanceSummarySchema.safeParse(summary()).success).toBe(true);
    expect(
      audiencePerformanceSummarySchema.safeParse(
        summary({
          bindings: [
            binding({
              sampleStatus: "insufficient_exposed_accounts",
              servedDecisionCount: null,
              renderedDecisionCount: null,
              exposedAccountCount: null,
              outcomeAccountCount: null,
              outcomeRate: null,
            }),
          ],
        }),
      ).success,
    ).toBe(true);
    expect(
      audiencePerformanceSummarySchema.safeParse(
        summary({
          bindings: [
            binding({
              sampleStatus: "outcomes_suppressed",
              outcomeAccountCount: null,
              outcomeRate: null,
            }),
          ],
        }),
      ).success,
    ).toBe(true);
  });

  it("rejects an available row with a withheld number", () => {
    expect(
      audiencePerformanceSummarySchema.safeParse(
        summary({ bindings: [binding({ outcomeRate: null })] }),
      ).success,
    ).toBe(false);
  });

  it("rejects exposure numbers when the sample is insufficient", () => {
    expect(
      audiencePerformanceSummarySchema.safeParse(
        summary({
          bindings: [
            binding({ sampleStatus: "insufficient_exposed_accounts", servedDecisionCount: 3 }),
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects a rate above one, an unknown status, and an identifier leak", () => {
    expect(
      audiencePerformanceSummarySchema.safeParse(
        summary({ bindings: [binding({ outcomeRate: 1.2 })] }),
      ).success,
    ).toBe(false);
    expect(
      audiencePerformanceSummarySchema.safeParse(
        summary({ bindings: [binding({ sampleStatus: "device" })] }),
      ).success,
    ).toBe(false);
    expect(
      audiencePerformanceSummarySchema.safeParse(
        summary({ bindings: [binding({ users: [{ userId: "leak" }] })] }),
      ).success,
    ).toBe(false);
  });

  it("rejects a sample size the contract does not expect", () => {
    expect(
      audiencePerformanceSummarySchema.safeParse(summary({ minimumSampleSize: 7 })).success,
    ).toBe(false);
  });
});
