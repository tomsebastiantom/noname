import { flagDtoSchema, flagsRouteTable, publicFlagSchema } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { ContractError } from "../errors/domain-error";
import { parseWire } from "./parsed-response";

/**
 * CON-03 asks for a test that the server route's response satisfies the contract *after serialization*. This is that test, and
 * it caught a real defect before it shipped: the route originally parsed the in-memory DTO, whose `createdAt`/`updatedAt` are
 * `Date`s, against a schema declaring strings — every `GET /api/flags` would have answered 500.
 *
 * It also pins the failure shape: a violation is a coded `ContractError`, because the error envelope requires a `code` and a raw
 * `ZodError` would answer without one.
 */
function row(overrides: Record<string, unknown> = {}) {
  return {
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
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
    updatedAt: new Date("2026-11-30T10:00:00.000Z"),
    ...overrides,
  };
}

describe("flags responses satisfy their descriptors", () => {
  it("serializes dates before validating, so a real DTO row passes", () => {
    const parsed = parseWire(
      flagsRouteTable.list.response,
      { items: [row()], nextCursor: null },
      "flags list",
    );

    expect(parsed.items[0]?.createdAt).toBe("2026-11-30T10:00:00.000Z");
    expect(flagDtoSchema.array().safeParse([parsed.items[0]]).success).toBe(true);
  });

  it("rejects a row whose status the contract does not declare", () => {
    // On the parent commit the route returned this row unparsed with a 200.
    expect(() =>
      parseWire(
        flagsRouteTable.list.response,
        { items: [row({ status: "paused" })], nextCursor: null },
        "flags list",
      ),
    ).toThrow(ContractError);
  });

  it("names the offending field in the error details", () => {
    try {
      parseWire(
        flagsRouteTable.list.response,
        { items: [row({ key: 42 })], nextCursor: null },
        "flags list",
      );
      throw new Error("expected a contract violation");
    } catch (error) {
      expect(error).toBeInstanceOf(ContractError);
      const details = (error as ContractError).details as { issues?: string[] } | undefined;
      expect(details?.issues?.join(" ")).toContain("key");
    }
  });

  it("keeps the public projection inside the public schema", () => {
    // The /public route projects five safe fields; the descriptor's schema is the authority on which five.
    const projected = {
      key: "show_summer_sale",
      type: "boolean",
      status: "active",
      schemaId: null,
      variantId: null,
    };

    expect(publicFlagSchema.safeParse(projected).success).toBe(true);
    expect(
      flagsRouteTable.publicList.response.safeParse({ items: [projected], nextCursor: null })
        .success,
    ).toBe(true);
  });
});
