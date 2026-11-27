import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import type { NewReportExport, ReportExportDTO, ReportExportRepository } from "../ports";
import { reportExportDownloads, reportExports } from "../schema";

type Row = typeof reportExports.$inferSelect;

function map(row: Row): ReportExportDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    dataset: row.dataset,
    spec: row.spec as ReportExportDTO["spec"],
    status: row.status as ReportExportDTO["status"],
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
  return {
    async create(input: NewReportExport) {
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
      if (!row) throw new Error("failed to create report export");
      return map(row);
    },
    async findById(orgId, id) {
      const [row] = await db
        .select()
        .from(reportExports)
        .where(and(eq(reportExports.orgId, orgId), eq(reportExports.id, id)))
        .limit(1);
      return row ? map(row) : null;
    },
    async findByIdempotency(orgId, key) {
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
    },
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
