import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { createPostgresFlagStorage } from "./postgres";

function storageWithInsertError(error: unknown) {
  const db = {
    transaction: async <T>(run: (tx: typeof db) => Promise<T>) => run(db),
    insert: () => ({
      values: () => ({ returning: () => Promise.reject(error) }),
    }),
  } as never;
  return createPostgresFlagStorage(db);
}

describe("createPostgresFlagStorage.create", () => {
  it("translates a duplicate (orgId, key) into ConflictError", async () => {
    const storage = storageWithInsertError({ cause: { code: "23505" } });

    await expect(
      storage.create("org-1", {
        key: "new_checkout",
        type: "boolean",
        defaultValue: false,
        offValue: false,
        targeting: [],
      } as never),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("keeps a non-unique driver error unchanged", async () => {
    const driverError = new Error("connection reset");
    const storage = storageWithInsertError(driverError);

    await expect(
      storage.create("org-1", {
        key: "new_checkout",
        type: "boolean",
        defaultValue: false,
        offValue: false,
        targeting: [],
      } as never),
    ).rejects.toBe(driverError);
  });
});
