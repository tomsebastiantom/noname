import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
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

/**
 * `expireForRun` is the write that makes the gate-skip rule real (§8 rule 3), so its predicate is the thing worth
 * pinning: only a **ready**, non-deleted export of **this** run may be withdrawn. A looser predicate would either
 * resurrect a deleted row or withdraw another run's file, and neither is visible from the service tests, which drive a
 * hand-written fake.
 *
 * The statement is rendered with drizzle's own dialect (`PgDialect.sqlToQuery`), so the assertion is about the SQL that
 * would be sent, not about which helper was called.
 */
describe("createPostgresReportExportRepository.expireForRun", () => {
  function capturedUpdate(rows: unknown[] = []) {
    const captured: { set?: Record<string, unknown>; where?: unknown; table?: unknown } = {};
    const db = {
      // The table argument is captured, not discarded: an update aimed at the wrong table is exactly the kind of change a
      // later refactor makes silently, and the fake used to drop it.
      update: (table: unknown) => {
        captured.table = table;
        return {
          set: (values: Record<string, unknown>) => {
            captured.set = values;
            return {
              where: (condition: unknown) => {
                captured.where = condition;
                return { returning: () => Promise.resolve(rows) };
              },
            };
          },
        };
      },
    };
    return { captured, repo: createPostgresReportExportRepository(db as never) };
  }

  it("updates report_exports, sets only the status, and only for a ready, live export of that run", async () => {
    const { captured, repo } = capturedUpdate([existingRow]);

    const expired = await repo.expireForRun("org-1", "run-1");

    expect(getTableName(captured.table as never)).toBe("report_exports");
    expect(captured.set).toEqual({ status: "expired" });
    const statement = new PgDialect().sqlToQuery(captured.where as never);
    expect(statement.sql).toBe(
      '("report_exports"."org_id" = $1 and "report_exports"."workflow_run_id" = $2 and ' +
        '"report_exports"."status" = $3 and "report_exports"."deleted_at" is null)',
    );
    expect(statement.params).toEqual(["org-1", "run-1", "ready"]);
    // The deleted_at clause is a separate condition, not a parameter: a soft-deleted row must not be resurrected into
    // `expired`, because "deleted" is the tenant's act and outranks the platform's withdrawal.
    expect(expired).toHaveLength(1);
  });

  it("returns what it changed, so the caller can report the count", async () => {
    const { repo } = capturedUpdate([existingRow, { ...existingRow, id: "rep-2" }]);

    await expect(repo.expireForRun("org-1", "run-1")).resolves.toHaveLength(2);
  });

  it("narrows to one export when the skipped send names it", async () => {
    // A run with two exports: withdrawing both would break the link of the one whose email was actually delivered.
    const { captured, repo } = capturedUpdate([existingRow]);

    await repo.expireForRun("org-1", "run-1", "rep-1");

    const statement = new PgDialect().sqlToQuery(captured.where as never);
    expect(statement.sql).toContain('"report_exports"."id" = $4');
    expect(statement.params).toEqual(["org-1", "run-1", "ready", "rep-1"]);
  });
});

describe("createPostgresReportExportRepository.findExpiredForRun", () => {
  function capturedSelect(rows: unknown[] = []) {
    const captured: { where?: unknown; table?: unknown } = {};
    const db = {
      select: () => ({
        from: (table: unknown) => {
          captured.table = table;
          return {
            where: (condition: unknown) => {
              captured.where = condition;
              return { orderBy: () => Promise.resolve(rows) };
            },
          };
        },
      }),
    };
    return { captured, repo: createPostgresReportExportRepository(db as never) };
  }

  it("reads this run's withdrawn, live exports — the retry's source of facts", async () => {
    const { captured, repo } = capturedSelect([existingRow]);

    await repo.findExpiredForRun("org-1", "run-1");

    expect(getTableName(captured.table as never)).toBe("report_exports");
    const statement = new PgDialect().sqlToQuery(captured.where as never);
    expect(statement.sql).toBe(
      '("report_exports"."org_id" = $1 and "report_exports"."workflow_run_id" = $2 and ' +
        '"report_exports"."status" = $3 and "report_exports"."deleted_at" is null)',
    );
    // `expired`, not `ready`: this is the read half of the same predicate.
    expect(statement.params).toEqual(["org-1", "run-1", "expired"]);
  });

  it("returns the whole run's withdrawn exports, because the recovery call may be about another export", async () => {
    // Not narrowed to one export on purpose: if a fact was lost for export A and the next skip is about export B, only a
    // run-wide read lets the retry re-emit A. The sink de-duplicates on the idempotency key, so re-sending is free.
    const { captured, repo } = capturedSelect([existingRow]);

    await repo.findExpiredForRun("org-1", "run-1");

    const statement = new PgDialect().sqlToQuery(captured.where as never);
    expect(statement.sql).not.toContain('"report_exports"."id"');
    expect(statement.params).toEqual(["org-1", "run-1", "expired"]);
  });
});
