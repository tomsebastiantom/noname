import { createHash, randomUUID } from "node:crypto";
import { hasPermission, isPermissionKey, type PermissionName } from "@noname/auth";
import { DomainError, NotFoundError } from "../../kernel/errors/domain-error";
import { csvDocument } from "../../platform/utils/csv";
import type {
  DatasetRegistry,
  ExportAuthority,
  ExportGrant,
  ObjectStorage,
  ReportDataset,
  ReportExpiryAudit,
  ReportExportDTO,
  ReportExportRepository,
  ReportsService,
} from "./ports";
import { REPORT_LINK_TTL_MS, signReportToken, verifyReportToken } from "./token";

export interface ReportsServiceDeps {
  repository: ReportExportRepository;
  storage: ObjectStorage;
  registry: DatasetRegistry;
  /** Absent means "the withdrawal happens, its when-and-why has nowhere to be written" — wired by composition. */
  audit?: ReportExpiryAudit;
  now?: () => Date;
  linkTtlMs?: number;
}

/** A bare list is the workflow seam's kernel-only record; anything else is the split grant. */
function grantOf(authority: ExportAuthority): ExportGrant {
  return "permissions" in authority ? authority : { permissions: authority };
}

/**
 * Does this grant hold `name`?
 *
 * The same split `@noname/auth`'s `actorHasPermission` performs — kernel names against the kernel set, vertical names
 * against the vertical set — repeated here rather than imported because that helper's parameter is a full `AuthActor`
 * and the workflow seam has permissions without an actor identity to hang them on. The property that matters is kept:
 * the **vocabulary decides which set is read**, so a vertical-shaped string arriving in a kernel list grants nothing.
 */
function authorityHolds(authority: ExportAuthority, name: PermissionName): boolean {
  const grant = grantOf(authority);
  return isPermissionKey(name)
    ? hasPermission(grant.permissions, name)
    : hasPermission(grant.verticalPermissions ?? [], name);
}

function assertDatasetPermission(dataset: ReportDataset, authority: ExportAuthority): void {
  if (!authorityHolds(authority, dataset.permission)) {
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
    async createExport(orgId, createdBy, input, authority) {
      const dataset = deps.registry.get(input.dataset);
      if (!dataset) {
        throw new DomainError(`Unknown dataset: ${input.dataset}`, "UNKNOWN_DATASET", 400);
      }
      assertDatasetPermission(dataset, authority);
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
        workflowRunId: input.workflowRunId?.trim() || null,
      });
    },

    async listExports(orgId, limit) {
      return deps.repository.list(orgId, limit);
    },

    async downloadLink(orgId, exportId, authority) {
      const row = await deps.repository.findById(orgId, exportId);
      if (!row || row.status === "deleted") throw new NotFoundError("Report export", exportId);
      // A withdrawn export keeps its row for the audit trail but is not downloadable (REPORTS-001 §8 rule 3), so it must
      // not mint a fresh link either — that would hand out a URL whose only destination is a 410.
      if (row.status === "expired") {
        throw new DomainError(
          "This export has expired and can no longer be downloaded",
          "REPORT_EXPORT_EXPIRED",
          410,
          { exportId },
        );
      }
      // Minting a link is how a high-PII export leaves the system; the dataset's permission is the
      // gate, not the coarse REPORTS_READ the route checks.
      const dataset = deps.registry.get(row.dataset);
      if (!dataset) throw new NotFoundError("Report dataset", row.dataset);
      assertDatasetPermission(dataset, authority);
      const { token, expiresAt } = signReportToken(
        { orgId, exportId },
        now().getTime(),
        deps.linkTtlMs ?? REPORT_LINK_TTL_MS,
      );
      return { url: `/api/reports/download/${token}`, expiresAt };
    },

    async expireRunExports(orgId, workflowRunId, reason) {
      if (!workflowRunId) return 0;
      const expired = await deps.repository.expireForRun(orgId, workflowRunId);
      if (expired.length === 0) return 0;
      // The row says "withdrawn"; it cannot say when or why without a column this slice may not add (wave 1 has one
      // migration lane and it is not this one), so the fact goes to the tenant audit stream instead — the record §10 asks
      // for, per affected export. With no audit port the withdrawal still stands and the gap is stated, not hidden.
      const occurredAt = now();
      for (const row of expired) {
        await deps.audit?.({
          orgId,
          action: "reports.export.expired",
          actorType: "service",
          subjectType: "report_export",
          subjectId: row.id,
          reason,
          occurredAt,
        });
      }
      return expired.length;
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
      // The row is the authority: only a `ready` export is downloadable. That covers a deleted export (the tenant
      // removed it), an expired one (the gate skipped the send that carried the link), and any future state that is not
      // ready — the check is on the invariant rather than on the one state that existed first.
      const row = await deps.repository.findById(payload.orgId, payload.exportId);
      if (!row || row.status === "deleted") {
        throw new DomainError("This export was deleted", "REPORT_EXPORT_DELETED", 410);
      }
      if (row.status !== "ready") {
        throw new DomainError(
          "This export is no longer available for download",
          "REPORT_EXPORT_EXPIRED",
          410,
          { exportId: row.id },
        );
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
