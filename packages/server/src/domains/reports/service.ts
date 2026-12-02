import { createHash, randomUUID } from "node:crypto";
import type { PermissionKey } from "@noname/auth";
import { DomainError, NotFoundError } from "../../kernel/errors/domain-error";
import { csvDocument } from "../../platform/utils/csv";
import type {
  DatasetRegistry,
  ObjectStorage,
  ReportDataset,
  ReportExportDTO,
  ReportExportRepository,
  ReportsService,
} from "./ports";
import { REPORT_LINK_TTL_MS, signReportToken, verifyReportToken } from "./token";

export interface ReportsServiceDeps {
  repository: ReportExportRepository;
  storage: ObjectStorage;
  registry: DatasetRegistry;
  now?: () => Date;
  linkTtlMs?: number;
}

function assertDatasetPermission(
  dataset: ReportDataset,
  actorPermissions: readonly PermissionKey[],
): void {
  if (!actorPermissions.includes(dataset.permission)) {
    throw new DomainError(
      `Exporting ${dataset.key} requires ${dataset.permission}`,
      "FORBIDDEN",
      403,
      { dataset: dataset.key, permission: dataset.permission },
    );
  }
}

export function createReportsService(deps: ReportsServiceDeps): ReportsService {
  const now = () => deps.now?.() ?? new Date();

  return {
    async createExport(orgId, createdBy, input, actorPermissions) {
      const dataset = deps.registry.get(input.dataset);
      if (!dataset) {
        throw new DomainError(`Unknown dataset: ${input.dataset}`, "UNKNOWN_DATASET", 400);
      }
      assertDatasetPermission(dataset, actorPermissions);
      const idempotencyKey = input.idempotencyKey?.trim() || null;
      if (idempotencyKey) {
        const existing = await deps.repository.findByIdempotency(orgId, idempotencyKey);
        if (existing) return existing;
      }

      const spec = await dataset.resolve(orgId, input.filters);
      // One extra row tells "exactly the cap" apart from "over it" (REPORTS-001 §6).
      const { headers, rows } = await dataset.rows(orgId, spec, dataset.maxRows + 1);
      if (rows.length > dataset.maxRows) {
        throw new DomainError(
          `Export exceeds the ${dataset.maxRows} row cap; narrow the range or add a filter.`,
          "EXPORT_TOO_LARGE",
          413,
          { maxRows: dataset.maxRows },
        );
      }

      const csv = csvDocument([headers, ...rows]);
      const id = randomUUID();
      const storageKey = `reports/${orgId}/${id}.csv`;
      await deps.storage.put(storageKey, Buffer.from(csv, "utf8"), "text/csv; charset=utf-8");

      return deps.repository.create({
        id,
        orgId,
        dataset: dataset.key,
        spec,
        rowCount: rows.length,
        checksumSha256: createHash("sha256").update(csv).digest("hex"),
        storageKey,
        createdBy,
        idempotencyKey,
        workflowRunId: null,
      });
    },

    async listExports(orgId, limit) {
      return deps.repository.list(orgId, limit);
    },

    async downloadLink(orgId, exportId, actorPermissions) {
      const row = await deps.repository.findById(orgId, exportId);
      if (!row || row.status === "deleted") throw new NotFoundError("Report export", exportId);
      // Minting a link is how a high-PII export leaves the system; the dataset's permission is the
      // gate, not the coarse REPORTS_READ the route checks.
      const dataset = deps.registry.get(row.dataset);
      if (!dataset) throw new NotFoundError("Report dataset", row.dataset);
      assertDatasetPermission(dataset, actorPermissions);
      const { token, expiresAt } = signReportToken(
        { orgId, exportId },
        now().getTime(),
        deps.linkTtlMs ?? REPORT_LINK_TTL_MS,
      );
      return { url: `/api/reports/download/${token}`, expiresAt };
    },

    async openDownload(token, ipHash) {
      const payload = verifyReportToken(token, now().getTime());
      if (!payload) {
        throw new DomainError(
          "This download link is invalid or has expired",
          "REPORT_LINK_INVALID",
          410,
        );
      }
      // The row is the authority: a deleted export fails even with a valid signature.
      const row = await deps.repository.findById(payload.orgId, payload.exportId);
      if (!row || row.status === "deleted") {
        throw new DomainError("This export was deleted", "REPORT_EXPORT_DELETED", 410);
      }
      const stream = await deps.storage.getStream(row.storageKey);
      await deps.repository.recordDownload({
        orgId: row.orgId,
        exportId: row.id,
        downloadedBy: null,
        ipHash: ipHash ?? null,
      });
      return { exportRow: row, stream, fileName: fileNameFor(row) };
    },

    async deleteExport(orgId, exportId) {
      const row = await deps.repository.markDeleted(orgId, exportId);
      if (!row) return null;
      await deps.storage.delete(row.storageKey);
      return row;
    },
  };
}

function fileNameFor(row: ReportExportDTO): string {
  const stamp = row.createdAt.toISOString().slice(0, 10);
  return `${row.dataset.replaceAll(".", "-")}-${stamp}.csv`;
}
