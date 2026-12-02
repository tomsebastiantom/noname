import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { createPostgresFormSubmissionsRepository } from "./postgres";

describe("createPostgresFormSubmissionsRepository", () => {
  it("translates a unique violation without a clientKey into ConflictError", async () => {
    const db = {
      insert: () => ({
        values: () => ({
          returning: () => Promise.reject({ cause: { code: "23505" } }),
        }),
      }),
    };
    const repo = createPostgresFormSubmissionsRepository(db as never);

    await expect(
      repo.insert({
        orgId: "org-1",
        formId: "form-1",
        formVersion: 1,
        status: "submitted",
        data: {},
      } as never),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("keeps a non-unique driver error unchanged", async () => {
    const driverError = new Error("connection reset");
    const db = {
      insert: () => ({
        values: () => ({ returning: () => Promise.reject(driverError) }),
      }),
    };
    const repo = createPostgresFormSubmissionsRepository(db as never);

    await expect(
      repo.insert({
        orgId: "org-1",
        formId: "form-1",
        formVersion: 1,
        status: "submitted",
        data: {},
      } as never),
    ).rejects.toBe(driverError);
  });
});
