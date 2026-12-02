import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { createPostgresAudienceStorage } from "./postgres";

function failingInsert(error: unknown) {
  return {
    insert: () => ({
      values: () => ({ returning: () => Promise.reject(error) }),
    }),
  } as never;
}

describe("createPostgresAudienceStorage.createDefinition", () => {
  it("translates a duplicate (orgId, key) into ConflictError", async () => {
    const storage = createPostgresAudienceStorage(failingInsert({ cause: { code: "23505" } }));

    await expect(
      storage.createDefinition("org-1", "recent_buyer", "actor-1"),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("keeps a non-unique driver error unchanged", async () => {
    const driverError = new Error("connection reset");
    const storage = createPostgresAudienceStorage(failingInsert(driverError));

    await expect(storage.createDefinition("org-1", "recent_buyer", "actor-1")).rejects.toBe(
      driverError,
    );
  });
});
