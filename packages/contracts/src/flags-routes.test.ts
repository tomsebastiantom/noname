import {
  evaluationListQuerySchema,
  type FlagEvaluationInput,
  flagEvaluationInputSchema,
  type FlagDto,
  flagCountQuerySchema,
  flagCountSchema,
  flagDtoSchema,
  flagListQuerySchema,
  MAX_EVALUATION_FLAG_KEY_LENGTH,
  MAX_EVALUATION_FLAG_KEYS,
  flagsRoutes,
  flagsRouteTable,
  publicFlagListQuerySchema,
} from "@noname/contracts";
import { describe, expect, it } from "vitest";

/**
 * CON-03's deliverable: `{ method, path, response }` as one declaration.
 *
 * Before this the contract had a paths-only `flagsRoutes` map, so a route's method, its URL and its response schema lived in
 * three places and the server route imported none of them — the client parsed a schema the server never checked against.
 */
const FLAG: FlagDto = {
  id: "flag-1",
  orgId: "org-1",
  key: "show_summer_sale",
  type: "boolean",
  description: "Seasonal banner",
  defaultValue: true,
  offValue: false,
  targeting: [],
  status: "active",
  schemaId: null,
  variantId: null,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
};

describe("flag route descriptors", () => {
  it("carries method, path and response together", () => {
    expect(flagsRouteTable.list).toMatchObject({ method: "GET", path: "/api/flags" });
    expect(flagsRouteTable.count).toMatchObject({
      method: "GET",
      path: "/api/flags/count",
    });
    expect(flagsRouteTable.byId.method).toBe("GET");
    expect(flagsRouteTable.byId.response.safeParse(FLAG).success).toBe(true);
  });

  it("derives the paths from the descriptors", () => {
    // One declaration: the convenience map cannot spell a path the table does not name.
    expect(flagsRoutes.list).toBe(flagsRouteTable.list.path);
    expect(flagsRoutes.count).toBe(flagsRouteTable.count.path);
    expect(flagsRoutes.public).toBe(flagsRouteTable.publicList.path);
  });

  it("rejects a response the descriptor does not describe", () => {
    const drifted = { ...FLAG, status: "paused" };

    expect(
      flagsRouteTable.list.response.safeParse({ items: [drifted], nextCursor: null }).success,
    ).toBe(false);
    expect(flagDtoSchema.safeParse(drifted).success).toBe(false);
  });

  it("keeps the list and single-flag descriptors distinct", () => {
    // A list route answering with one flag (or the reverse) is a shape bug the descriptor now catches.
    expect(flagsRouteTable.list.response.safeParse(FLAG).success).toBe(false);
    expect(
      flagsRouteTable.list.response.safeParse({ items: [FLAG], nextCursor: null }).success,
    ).toBe(true);
    expect(flagsRouteTable.byId.response.safeParse([FLAG]).success).toBe(false);
  });

  it("accepts only declared filters and the standard page fields", () => {
    expect(flagListQuerySchema.safeParse({ offset: "5" }).success).toBe(false);
    expect(flagListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(flagListQuerySchema.safeParse({ status: "active", limit: "9999" }).data).toEqual({
      status: "active",
      limit: 200,
    });
    expect(publicFlagListQuerySchema.safeParse({ limit: "9999" }).data).toEqual({ limit: 200 });
    expect(evaluationListQuerySchema.safeParse({ subjectKind: "device" }).success).toBe(false);
    expect(evaluationListQuerySchema.safeParse({ from: "not-a-date", cursor: "x" }).success).toBe(
      false,
    );
    expect(
      evaluationListQuerySchema.safeParse({
        subjectKind: "account",
        from: "2026-11-30T10:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("accepts trimmed q and the schemaId UUID/empty form, and rejects oversize or malformed values", () => {
    expect(flagListQuerySchema.parse({ q: "  checkout  " }).q).toBe("checkout");
    expect(flagListQuerySchema.parse({ q: "   " }).q).toBe("");
    expect(flagListQuerySchema.safeParse({ q: "x".repeat(101) }).success).toBe(false);
    expect(
      flagListQuerySchema.safeParse({ schemaId: "00000000-0000-4000-8000-000000000001" }).success,
    ).toBe(true);
    expect(flagListQuerySchema.safeParse({ schemaId: "" }).success).toBe(true);
    expect(flagListQuerySchema.safeParse({ schemaId: "not-a-uuid" }).success).toBe(false);
    expect(flagCountQuerySchema.safeParse({ q: "checkout", status: "active" }).success).toBe(true);
    expect(flagCountQuerySchema.safeParse({ limit: "50" }).success).toBe(false);
    expect(flagCountQuerySchema.safeParse({ cursor: "x" }).success).toBe(false);
    expect(flagCountSchema.safeParse({ total: 1_000 }).success).toBe(true);
    expect(flagCountSchema.safeParse({ total: -1 }).success).toBe(false);
    expect(flagCountSchema.safeParse({ total: 1, extra: true }).success).toBe(false);
  });

  it("bounds targeted evaluation key count and key length on both flagKeys and the keys alias", () => {
    const keys = Array.from({ length: MAX_EVALUATION_FLAG_KEYS }, (_, index) => `key_${index}`);
    expect(
      flagEvaluationInputSchema.safeParse({ flagKeys: keys } satisfies FlagEvaluationInput).success,
    ).toBe(true);
    expect(flagEvaluationInputSchema.safeParse({ keys }).success).toBe(true);
    expect(
      flagEvaluationInputSchema.safeParse({ flagKeys: [...keys, "one_too_many"] }).success,
    ).toBe(false);
    expect(flagEvaluationInputSchema.safeParse({ keys: [...keys, "one_too_many"] }).success).toBe(
      false,
    );
    expect(
      flagEvaluationInputSchema.safeParse({
        flagKeys: ["a".repeat(MAX_EVALUATION_FLAG_KEY_LENGTH)],
      }).success,
    ).toBe(true);
    expect(
      flagEvaluationInputSchema.safeParse({
        flagKeys: ["a".repeat(MAX_EVALUATION_FLAG_KEY_LENGTH + 1)],
      }).success,
    ).toBe(false);
    expect(flagEvaluationInputSchema.safeParse({ flagKeys: [""] }).success).toBe(false);
  });
});
