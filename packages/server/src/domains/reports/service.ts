import { createHash, randomUUID } from "node:crypto";
import { hasPermission, isPermissionKey, type PermissionName } from "@noname/auth";
import { DomainError, NotFoundError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import { csvDocument } from "../../platform/utils/csv";
import type {
  DatasetRegistry,
  ExportAuthority,
  ExportGrant,
  ObjectStorage,
  ReportDataset,
  ReportExpiryAudit,
  ReportExpiryAuditInput,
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
        // The advice has to be true for *this* dataset: most have a range or a filter that narrows the set, and
        // `forms.submissions` has neither yet, so it supplies its own sentence instead of being told to do the
        // impossible (`capHint`).
        const advice = dataset.capHint ?? "narrow the range or add a filter, then export again";
        throw new DomainError(
          `Export exceeds the ${dataset.maxRows} row cap for ${dataset.key}: ${advice}.`,
          "EXPORT_TOO_LARGE",
          413,
          { maxRows: dataset.maxRows, dataset: dataset.key },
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

    async expireRunExports(orgId, workflowRunId, reason, exportId) {
      if (!workflowRunId) return 0;
      const changed = await deps.repository.expireForRun(orgId, workflowRunId, exportId);
      // The facts are emitted for the run's withdrawn exports, not only for the rows this call changed: if the audit
      // loop failed half-way, the retry finds nothing left to withdraw and would otherwise drop the remaining facts for
      // good. Re-emitting is safe — every fact carries `reports.export.revoked:{id}`, which the sink de-duplicates.
      const facts =
        changed.length > 0
          ? changed
          : await deps.repository.findExpiredForRun(orgId, workflowRunId, exportId);
      if (facts.length === 0) return 0;
      // The row says "withdrawn"; it cannot say when or why without a column this slice may not add (wave 1 has one
      // migration lane and it is not this one), so the fact goes to the tenant audit stream instead — the record §10 asks
      // for, per affected export.
      const occurredAt = now();
      for (const row of facts) {
        const fact: ReportExpiryAuditInput = {
          orgId,
          action: "reports.export.revoked",
          actorType: "service",
          subjectType: "report.export",
          subjectId: row.id,
          reason,
          occurredAt,
          idempotencyKey: `reports.export.revoked:${row.id}`,
        };
        // Best-effort on purpose, and it is the one place in this domain where that is right: the withdrawal is already
        // committed, so throwing here would report a failure that did not happen — and a retry would find no `ready`
        // rows, losing the record for good. The fact is re-emitted on the next call (idempotent key) and the failure is
        // counted, not discarded. The alternative the ledger records: make the port mandatory in production and fail
        // boot without it (RFC §7.1's R2 precedent).
        try {
          if (!deps.audit) {
            noteSwallowed("reports.expiry.audit", fact);
            continue;
          }
          await deps.audit(fact);
        } catch (cause) {
          noteSwallowed("reports.expiry.audit-write", { fact, cause });
        }
      }
      return changed.length;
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
