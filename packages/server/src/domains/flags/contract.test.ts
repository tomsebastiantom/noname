import { flagDtoSchema, publicFlagsPageSchema } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import type { FlagDTO, FlagStorage } from "./ports";
import { createFlagService } from "./service";

/**
 * Producer-side drift test (CON-03): whatever the flags service returns must satisfy the wire contract the client
 * parses. The service's own tests assert behaviour, not shape, so a renamed status used to compile on both sides.
 */
function flag(overrides: Partial<FlagDTO> = {}): FlagDTO {
  const now = new Date("2026-11-29T12:00:00.000Z");
  return {
    id: "flag-1",
    orgId: "org-1",
    key: "checkout.new",
    type: "boolean",
    description: "New checkout",
    defaultValue: true,
    offValue: false,
    targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
    status: "active",
    schemaId: null,
    variantId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function storageWith(rows: FlagDTO[]): FlagStorage {
  const notUsed = async () => {
    throw new Error("not used");
  };
  return {
    create: async () => rows[0]!,
    findById: async (_orgId, id) => rows.find((row) => row.id === id) ?? null,
    findByKey: async (_orgId, key) => rows.find((row) => row.key === key) ?? null,
    listPage: async () => rows,
    count: async () => rows.length,
    listServing: async () => rows,
    listServingByKeys: async (_orgId, keys) => rows.filter((row) => keys.includes(row.key)),
    update: async () => rows[0]!,
    archive: async () => rows[0]!,
    recordEvaluation: notUsed,
    recordEvaluations: notUsed,
    listEvaluations: async () => [],
    deleteEvaluationsOlderThan: async () => 0,
  };
}

describe("flags wire contract", () => {
  it("accepts what the service returns for the admin list", async () => {
    const service = createFlagService(storageWith([flag()]));

    const rows = (await service.listPage("org-1", {}, { limit: 50, position: null })).items;
    // Exactly what the response serializer does: dates become ISO strings.
    const parsed = flagDtoSchema.array().safeParse(JSON.parse(JSON.stringify(rows)));

    expect(parsed.success).toBe(true);
  });

  it("accepts the public projection the route builds", async () => {
    const service = createFlagService(storageWith([flag()]));
    const rows = (
      await service.listPage("org-1", { status: "active" }, { limit: 50, position: null })
    ).items;

    const projected = rows.map((row) => ({
      key: row.key,
      type: row.type,
      status: row.status,
      schemaId: row.schemaId,
      variantId: row.variantId,
    }));

    expect(
      publicFlagsPageSchema.safeParse({
        items: JSON.parse(JSON.stringify(projected)),
        nextCursor: null,
      }).success,
    ).toBe(true);
  });

  it("rejects a row whose status the client would render as empty", async () => {
    const service = createFlagService(storageWith([flag({ status: "enabled" as never })]));
    const rows = (await service.listPage("org-1", {}, { limit: 50, position: null })).items;

    expect(flagDtoSchema.array().safeParse(JSON.parse(JSON.stringify(rows))).success).toBe(false);
  });
});
