import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { createPostgresFormSubmissionsRepository } from "./postgres";

/** A row read chain: `select().from().where().limit()`. */
function dbReturning(row: Record<string, unknown>) {
  return {
    select: () => ({
      from: () => ({ where: () => ({ limit: () => Promise.resolve([row]) }) }),
    }),
  };
}

const storedRow = {
  id: "s1",
  orgId: "org-1",
  formId: "f1",
  formVersion: 2,
  status: "submitted",
  data: { name: "Ada" },
  meta: {},
  consentAt: null,
  consentVersion: null,
  clientKey: null,
  retentionUntil: null,
  createdAt: new Date(),
  deletedAt: null,
};

describe("createPostgresFormSubmissionsRepository", () => {
  it("reads the derived record through its contract, without coercing a corrupt one", async () => {
    const repo = createPostgresFormSubmissionsRepository(
      dbReturning({
        ...storedRow,
        meta: { logic: { visible: ["name"], computed: { deposit: 600 }, ending: "thanks" } },
      }) as never,
    );
    const found = await repo.findById("org-1", "s1");
    expect(found?.logic).toEqual({
      visible: ["name"],
      computed: { deposit: 600 },
      ending: "thanks",
    });
  });

  it("treats a row written before logic existed as having no record", async () => {
    const repo = createPostgresFormSubmissionsRepository(dbReturning(storedRow) as never);
    expect((await repo.findById("org-1", "s1"))?.logic).toBeNull();
  });

  it("drops a stored record that does not match the contract, without failing the read", async () => {
    // `meta.logic` is a reconstruction aid beside the answers; a bad bag must not 500 the submissions list. The
    // record is dropped and the violation is counted through `noteSwallowed` (visible, not fatal).
    const repo = createPostgresFormSubmissionsRepository(
      dbReturning({
        ...storedRow,
        meta: { logic: { visible: "name", computed: {}, ending: null } },
      }) as never,
    );
    const found = await repo.findById("org-1", "s1");
    expect(found).not.toBeNull();
    expect(found?.logic).toBeNull();
    expect(found?.data).toEqual({ name: "Ada" });
  });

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
