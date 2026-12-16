import {
  audienceConditionSchema,
  audienceDefinitionListQuerySchema,
  audienceDefinitionSchema,
  audienceRouteTable,
  registeredActivityTypeSchema,
} from "@noname/contracts";
import { describe, expect, it } from "vitest";

/**
 * CON-03's second family: the audience read path. On the parent, `client/src/admin/audiences.ts` declared these shapes by hand
 * and typed its responses with `apiFetchData`'s cast, and the server returned `Date`s the schema never saw.
 */
const VERSION = {
  orgId: "org-1",
  audienceKey: "recent_buyer",
  version: 1,
  activityType: "order",
  activityVersion: 1,
  condition: { any: [{ field: "orderCount", operator: "gte", value: 1 }] },
  action: "assign",
  expiry: { afterMs: 86_400_000 },
  status: "active",
  createdBy: "user-1",
  createdAt: "2026-11-30T10:00:00.000Z",
  activatedAt: "2026-11-30T11:00:00.000Z",
};

const DEFINITION = {
  id: "aud-1",
  orgId: "org-1",
  key: "recent_buyer",
  status: "active",
  activeVersion: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
  versions: [VERSION],
};

describe("audience contracts", () => {
  it("accepts a definition with a nested condition tree", () => {
    expect(audienceDefinitionSchema.safeParse(DEFINITION).success).toBe(true);
    expect(
      audienceRouteTable.list.response.safeParse({ items: [DEFINITION], nextCursor: null }).success,
    ).toBe(true);
    expect(audienceRouteTable.list.response.safeParse([DEFINITION]).success).toBe(false);
    expect(audienceDefinitionListQuerySchema.safeParse({ offset: "5" }).success).toBe(false);
    expect(audienceDefinitionListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(audienceDefinitionListQuerySchema.safeParse({ limit: "9999" }).data).toEqual({
      limit: 200,
    });
  });

  it("rejects an unknown operator deep inside a condition", () => {
    const drifted = {
      ...VERSION,
      condition: { any: [{ all: [{ field: "orderCount", operator: "gteOrMore", value: 1 }] }] },
    };

    expect(audienceDefinitionSchema.safeParse({ ...DEFINITION, versions: [drifted] }).success).toBe(
      false,
    );
  });

  it("rejects a status the contract does not declare", () => {
    expect(audienceDefinitionSchema.safeParse({ ...DEFINITION, status: "paused" }).success).toBe(
      false,
    );
  });

  it("keeps the condition schema recursive, not shallow", () => {
    const threeDeep = { all: [{ any: [{ all: [{ field: "x", operator: "exists" }] }] }] };

    expect(audienceConditionSchema.safeParse(threeDeep).success).toBe(true);
  });

  it("describes activity types with their fields", () => {
    const activity = {
      type: "order",
      version: 1,
      description: "An order was placed",
      fields: { orderCount: { type: "number", operators: ["gte", "lt"] } },
    };

    expect(registeredActivityTypeSchema.safeParse(activity).success).toBe(true);
    expect(audienceRouteTable.activityTypes.response.safeParse([activity]).success).toBe(true);
  });
});
