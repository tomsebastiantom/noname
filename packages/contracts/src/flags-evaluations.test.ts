import {
  evaluationBatchDtoSchema,
  evaluationHistoryDtoSchema,
  evaluationResultsDtoSchema,
} from "@noname/contracts";
import { describe, expect, it } from "vitest";

/**
 * CON-03: three flags descriptors declared `z.array(z.unknown())`, so their parse was a tautology — it could only fail if the
 * value was not an array. These tests pin the real shapes, and they fail on the parent because the schemas did not exist.
 */
const RESULT = {
  flagKey: "show_summer_sale",
  flagId: "flag-1",
  value: true,
  matchedRule: 0,
  reason: "targeting_match",
};

const RECORD = {
  id: "eval-1",
  flagId: "flag-1",
  orgId: "org-1",
  subjectKind: "account",
  value: true,
  matchedRule: 0,
  reason: "targeting_match",
  schemaId: null,
  variantId: null,
  flagRevision: 1,
  evaluatedAt: "2026-11-30T10:00:00.000Z",
};

describe("flag evaluation contracts", () => {
  it("accepts the shapes the routes actually return", () => {
    expect(evaluationResultsDtoSchema.safeParse({ evaluations: [RESULT] }).success).toBe(true);
    expect(
      evaluationBatchDtoSchema.safeParse({
        results: [{ subjectKind: "account", evaluations: [RESULT] }],
      }).success,
    ).toBe(true);
    expect(
      evaluationHistoryDtoSchema.safeParse({ items: [RECORD], nextCursor: null }).success,
    ).toBe(true);
  });

  it("rejects an evaluation missing its reason", () => {
    const { reason: _dropped, ...withoutReason } = RESULT;

    expect(evaluationResultsDtoSchema.safeParse({ evaluations: [withoutReason] }).success).toBe(
      false,
    );
  });

  it("rejects an unknown subject kind", () => {
    // The domain allows only account/session/global; a fourth value would render an unattributable history row.
    expect(
      evaluationHistoryDtoSchema.safeParse({
        items: [{ ...RECORD, subjectKind: "device" }],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });

  it("accepts null subject kind for legacy history", () => {
    expect(
      evaluationHistoryDtoSchema.safeParse({
        items: [{ ...RECORD, subjectKind: null }],
        nextCursor: null,
      }).success,
    ).toBe(true);
  });

  it("requires a matched rule to be a number or null, never a string", () => {
    expect(
      evaluationResultsDtoSchema.safeParse({ evaluations: [{ ...RESULT, matchedRule: "0" }] })
        .success,
    ).toBe(false);
  });
});
