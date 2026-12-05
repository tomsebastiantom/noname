import { reportExportStatusSchema, reportSpecSchema } from "@noname/contracts";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { ConflictError } from "../../../kernel/errors/domain-error";
import {
  isPostgresUniqueViolation,
  translatePostgresError,
} from "../../../kernel/errors/postgres-errors";
import { parseContract } from "../../../kernel/http/parsed-response";
import type { NewReportExport, ReportExportDTO, ReportExportRepository } from "../ports";
import { reportExportDownloads, reportExports } from "../schema";

type Row = typeof reportExports.$inferSelect;

/**
 * The predicate that decides which rows a withdrawal may touch.
 *
 * Shared by the write and the retry read so the two cannot drift: "this run's live, ready export — or only the one the
 * skipped send carried". `exportId` narrows it; without it a run with two exports would lose a file whose link was
 * already delivered.
 */
function runExpiryClauses(orgId: string, workflowRunId: string, exportId?: string) {
  return [
    eq(reportExports.orgId, orgId),
    eq(reportExports.workflowRunId, workflowRunId),
    eq(reportExports.status, "ready"),
    isNull(reportExports.deletedAt),
    ...(exportId ? [eq(reportExports.id, exportId)] : []),
  ];
}

function map(row: Row): ReportExportDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    dataset: row.dataset,
    spec: parseContract(reportSpecSchema, row.spec, "report export spec"),
    status: parseContract(reportExportStatusSchema, row.status, "report export status"),
    rowCount: row.rowCount,
    checksumSha256: row.checksumSha256,
    storageKey: row.storageKey,
    createdBy: row.createdBy,
    idempotencyKey: row.idempotencyKey ?? null,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt ?? null,
    workflowRunId: row.workflowRunId ?? null,
  };
}

export function createPostgresReportExportRepository(db: Database): ReportExportRepository {
  async function findByIdempotency(orgId: string, key: string): Promise<ReportExportDTO | null> {
    const [row] = await db
      .select()
      .from(reportExports)
      .where(
        and(
          eq(reportExports.orgId, orgId),
          eq(reportExports.idempotencyKey, key),
          isNull(reportExports.deletedAt),
        ),
      )
      .limit(1);
    return row ? map(row) : null;
  }

  return {
    async create(input: NewReportExport) {
      try {
        const [row] = await db
          .insert(reportExports)
          .values({
            id: input.id,
            orgId: input.orgId,
            dataset: input.dataset,
            spec: input.spec,
            rowCount: input.rowCount,
            checksumSha256: input.checksumSha256,
            storageKey: input.storageKey,
            createdBy: input.createdBy,
            idempotencyKey: input.idempotencyKey,
            workflowRunId: input.workflowRunId,
          })
          .returning();
        if (!row) throw new ConflictError("Failed to create report export", { orgId: input.orgId });
        return map(row);
      } catch (error) {
        // A retried step races on the partial unique (orgId, idempotencyKey) index; the first row
        // wins and the retry returns it instead of failing or creating a second file.
        if (input.idempotencyKey && isPostgresUniqueViolation(error)) {
          const existing = await findByIdempotency(input.orgId, input.idempotencyKey);
          if (existing) return existing;
        }
        throw translatePostgresError(error, { orgId: input.orgId });
      }
    },
    async findById(orgId, id) {
      const [row] = await db
        .select()
        .from(reportExports)
        .where(and(eq(reportExports.orgId, orgId), eq(reportExports.id, id)))
        .limit(1);
      return row ? map(row) : null;
    },
    findByIdempotency,

    async list(orgId, limit = 50) {
      const rows = await db
        .select()
        .from(reportExports)
        .where(and(eq(reportExports.orgId, orgId), isNull(reportExports.deletedAt)))
        .orderBy(desc(reportExports.createdAt))
        .limit(Math.min(Math.max(limit, 1), 200));
      return rows.map(map);
    },
    async markDeleted(orgId, id) {
      const [row] = await db
        .update(reportExports)
        .set({ status: "deleted", deletedAt: new Date() })
        .where(and(eq(reportExports.orgId, orgId), eq(reportExports.id, id)))
        .returning();
      return row ? map(row) : null;
    },
    async expireForRun(orgId, workflowRunId, exportId) {
      // `status = 'ready'` is in the predicate, not just in the caller: a second skip (or a retried run event) must not
      // resurrect a deleted export, and the operation has to be idempotent without a guard row.
      const rows = await db
        .update(reportExports)
        .set({ status: "expired" })
        .where(and(...runExpiryClauses(orgId, workflowRunId, exportId)))
        .returning();
      return rows.map(map);
    },
    async findExpiredForRun(orgId, workflowRunId, exportId) {
      // The read half of the same predicate, minus `status = 'ready'` and with `expired` instead: this is what a retry
      // re-emits its audit facts from.
      const rows = await db
        .select()
        .from(reportExports)
        .where(
          and(
            eq(reportExports.orgId, orgId),
            eq(reportExports.workflowRunId, workflowRunId),
            eq(reportExports.status, "expired"),
            isNull(reportExports.deletedAt),
            ...(exportId ? [eq(reportExports.id, exportId)] : []),
          ),
        )
        .orderBy(desc(reportExports.createdAt));
      return rows.map(map);
    },
    async recordDownload(input) {
      await db.insert(reportExportDownloads).values({
        orgId: input.orgId,
        exportId: input.exportId,
        downloadedBy: input.downloadedBy,
        ipHash: input.ipHash,
      });
    },
    async downloads(orgId, exportId) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(reportExportDownloads)
        .where(
          and(eq(reportExportDownloads.orgId, orgId), eq(reportExportDownloads.exportId, exportId)),
        );
      return row?.count ?? 0;
    },
  };
}
