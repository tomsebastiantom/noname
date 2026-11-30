import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../platform/domain-error";
import { createPostgresReportExportRepository } from "./postgres";

const existingRow = {
  id: "rep-1",
  orgId: "org-1",
  dataset: "orders",
  spec: {},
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
  spec: {},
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
