import { flagDtoSchema } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { StorageError } from "../../../../platform/domain-error";
import { parseFlagListResponse } from "./crud";

/**
 * CON-03 asks for a test that the server route's response satisfies the contract *after serialization*. This is that test, and
 * it caught a real defect before it shipped: the route originally parsed the in-memory DTO, whose `createdAt`/`updatedAt` are
 * `Date`s, against a schema declaring strings — every `GET /api/flags` would have answered 500.
 *
 * It also pins the failure shape: a violation is a coded `StorageError`, because the error envelope requires a `code` and a raw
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
    targeting: [],
    status: "active",
    schemaId: null,
    variantId: null,
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
    updatedAt: new Date("2026-11-30T10:00:00.000Z"),
    ...overrides,
  };
}

describe("flags list response contract", () => {
  it("serializes dates before validating, so a real DTO row passes", () => {
    const parsed = parseFlagListResponse([row()]);

    expect(flagDtoSchema.array().safeParse(parsed).success).toBe(true);
    // The wire form is a string, which is the whole point of the round-trip.
    expect((parsed as Array<Record<string, unknown>>)[0]?.createdAt).toBe(
      "2026-11-30T10:00:00.000Z",
    );
  });

  it("rejects a row whose status the contract does not declare", () => {
    // On the parent commit the route returned this row unparsed with a 200.
    expect(() => parseFlagListResponse([row({ status: "paused" })])).toThrow(StorageError);
  });

  it("names the offending field in the error details", () => {
    try {
      parseFlagListResponse([row({ key: 42 })]);
      throw new Error("expected a contract violation");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageError);
      const details = (error as StorageError).details as { issues?: string[] } | undefined;
      expect(details?.issues?.join(" ")).toContain("key");
    }
  });
});
