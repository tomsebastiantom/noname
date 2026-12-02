import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { createPostgresReportExportRepository } from "./postgres";

const existingRow = {
  id: "rep-1",
  orgId: "org-1",
  dataset: "orders",
  spec: {
    dataset: "orders",
    filters: {},
    range: { from: "2026-11-01T00:00:00.000Z", to: "2026-11-30T00:00:00.000Z" },
    columns: ["id", "total"],
    timezone: "UTC",
  },
  status: "ready",
  rowCount: 0,
  checksumSha256: "checksum",
  storageKey: "reports/rep-1.csv",
  createdBy: "actor-1",
  idempotencyKey: "retry-key",
  createdAt: new Date(),
  deletedAt: null,
  workflowRunId: null,
};

function repositoryWith(insertError: unknown, rows: unknown[]) {
  const db = {
    insert: () => ({ values: () => ({ returning: () => Promise.reject(insertError) }) }),
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => rows }) }),
    }),
  } as never;
  return createPostgresReportExportRepository(db);
}

const input = {
  id: "rep-1",
  orgId: "org-1",
  dataset: "orders",
  spec: {
    dataset: "orders",
    filters: {},
    range: { from: "2026-11-01T00:00:00.000Z", to: "2026-11-30T00:00:00.000Z" },
    columns: ["id", "total"],
    timezone: "UTC",
  },
  rowCount: 0,
  checksumSha256: "checksum",
  storageKey: "reports/rep-1.csv",
  createdBy: "actor-1",
  idempotencyKey: "retry-key",
  workflowRunId: null,
};

describe("createPostgresReportExportRepository.create", () => {
  it("returns the existing row when a retry races on the idempotency index", async () => {
    const repo = repositoryWith({ cause: { code: "23505" } }, [existingRow]);

    await expect(repo.create(input as never)).resolves.toMatchObject({ id: "rep-1" });
  });

  it("raises ConflictError when the retry cannot find its row", async () => {
    const repo = repositoryWith({ cause: { code: "23505" } }, []);

    await expect(repo.create(input as never)).rejects.toBeInstanceOf(ConflictError);
  });

  it("keeps a non-unique driver error unchanged", async () => {
    const driverError = new Error("connection reset");
    const repo = repositoryWith(driverError, []);

    await expect(repo.create(input as never)).rejects.toBe(driverError);
  });
});

describe("stored specs are validated on read", () => {
  it("rejects a row whose stored spec does not satisfy the contract", async () => {
    // The column is jsonb: nothing guarantees the shape, and the old read asserted it with `as`.
    const db = {
      insert: () => ({ values: () => ({ returning: () => Promise.resolve([]) }) }),
      select: () => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([{ ...existingRow, spec: {} }]) }),
        }),
      }),
    };

    const repository = createPostgresReportExportRepository(db as never);

    await expect(repository.findById("org-1", "rep-1")).rejects.toThrow(/report export spec/);
  });
});
