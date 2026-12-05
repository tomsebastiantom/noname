import type { Readable } from "node:stream";
import type { PermissionName } from "@noname/auth";
import type { ReportExport as ContractReportExport, reportSpecSchema } from "@noname/contracts";
import type { z } from "zod";

/** A dataset column: the only fields allowed to appear in a file (RFC-REPORTS-001 §5). */
export interface ReportColumn {
  key: string;
  label: string;
}

/**
 * The stored spec is the wire spec's **input** shape — what a producer writes.
 *
 * `z.input` rather than the inferred output: a future `.transform()` would otherwise make the stored row's type a parse result the
 * database never held. The resolved-range invariant lives on the schema's field comment.
 */
export type ReportSpec = z.input<typeof reportSpecSchema>;

/**
 * The stored export is the wire export plus what the wire deliberately omits: the object-store `storageKey`, and `Date`s where the
 * wire carries ISO strings.
 *
 * Derived, so the shared fields cannot drift. Note what this does **not** do: `Omit<…> &` still tolerates a new wire field (it is
 * simply carried through), so the compile-time guarantee is "no field is mistyped or dropped", not "no field is added".
 */
export type ReportExportDTO = Omit<ContractReportExport, "createdAt" | "deletedAt"> & {
  storageKey: string;
  createdAt: Date;
  deletedAt: Date | null;
};

export interface NewReportExport {
  id: string;
  orgId: string;
  dataset: string;
  spec: ReportSpec;
  rowCount: number;
  checksumSha256: string;
  storageKey: string;
  createdBy: string;
  idempotencyKey: string | null;
  workflowRunId: string | null;
}

export interface ReportExportRepository {
  create(input: NewReportExport): Promise<ReportExportDTO>;
  findById(orgId: string, id: string): Promise<ReportExportDTO | null>;
  findByIdempotency(orgId: string, key: string): Promise<ReportExportDTO | null>;
  list(orgId: string, limit?: number): Promise<ReportExportDTO[]>;
  /** Soft-delete the row and (by the caller) remove the object. */
  markDeleted(orgId: string, id: string): Promise<ReportExportDTO | null>;
  /**
   * Withdraw every still-downloadable export a run produced **without** deleting it (RFC-REPORTS-001 §8 rule 3, §14.5):
   * the row and the object stay for the audit trail, `status` becomes `expired` and the download path refuses it.
   * Returns the rows it changed so a caller can report how many were affected.
   */
  expireForRun(orgId: string, workflowRunId: string): Promise<ReportExportDTO[]>;
  recordDownload(input: {
    orgId: string;
    exportId: string;
    downloadedBy: string | null;
    ipHash: string | null;
  }): Promise<void>;
  downloads(orgId: string, exportId: string): Promise<number>;
}

/** The storage port reports needs; the R2 adapter is production's implementation (§7.1). */
export interface ObjectStorage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  getStream(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

/** A dataset is a declared contract: permission, cap, filters and the only allowed columns. */
export interface ReportDataset {
  key: string;
  title: string;
  /**
   * The name this dataset's rows require, checked on **every** creation (route or workflow run).
   *
   * `PermissionName` rather than `PermissionKey`: RFC §5 declares `commerce.orders` as `commerce:orders_view`, a key the
   * commerce vertical owns (`@noname/verticals/commerce`). Typing the field as the kernel union would force a substitute
   * kernel key, and the CSV would then be readable by someone the evidence API refuses the same rows. One name, one check.
   */
  permission: PermissionName;
  /**
   * The RFC's classification, which is what the download log and the operator's expectation are read against.
   * `medium` is the RFC §5 table's own word for "personal data, not free-form content"; the report says it, so the type
   * says it rather than silently promoting those datasets to `high`.
   */
  pii: "none" | "low" | "medium" | "high";
  maxRows: number;
  /** Validates and resolves the request into a stored spec, or throws ValidationError. */
  resolve(orgId: string, filters: Record<string, unknown> | undefined): Promise<ReportSpec>;
  /** Header row plus body rows, already stringified; `limit + 1` is used to detect overflow. */
  rows(
    orgId: string,
    spec: ReportSpec,
    limit: number,
  ): Promise<{ headers: string[]; rows: string[][] }>;
}

export interface DatasetRegistry {
  get(key: string): ReportDataset | undefined;
  list(): ReportDataset[];
}

export interface ReportFiltersInput {
  dataset: string;
  filters?: Record<string, unknown>;
  idempotencyKey?: string;
  /**
   * The workflow run that asked for the file, when a run did.
   *
   * This is the only link from an export back to the run that produced it, and it is what makes the gate-skip rule
   * findable: when the `send` carrying the link is skipped, the runner names the run, not the export row. Without it
   * `report_exports.workflow_run_id` is null for every row and the rule could never match anything.
   */
  workflowRunId?: string;
}

export interface ReportsService {
  createExport(
    orgId: string,
    createdBy: string,
    input: ReportFiltersInput,
    actorPermissions: readonly PermissionName[],
  ): Promise<ReportExportDTO>;
  listExports(orgId: string, limit?: number): Promise<ReportExportDTO[]>;
  /** Mint the link for an export; the row is the authority on every download. */
  downloadLink(
    orgId: string,
    exportId: string,
    actorPermissions: readonly PermissionName[],
  ): Promise<{ url: string; expiresAt: Date }>;
  /**
   * Withdraw every export a workflow run created, without deleting it (REPORTS-001 §8 rule 3).
   *
   * Called when the gate skips the `send` that was going to carry the link: the file must not sit downloadable for the
   * rest of its 30-day TTL. Idempotent — a second call finds nothing `ready` and returns `0`.
   */
  expireRunExports(orgId: string, workflowRunId: string): Promise<number>;
  /** Resolve a signed token and open the file. Throws 410 for a revoked or expired row. */
  openDownload(
    token: string,
    ipHash?: string,
  ): Promise<{
    exportRow: ReportExportDTO;
    stream: Readable;
    fileName: string;
  }>;
  deleteExport(orgId: string, exportId: string): Promise<ReportExportDTO | null>;
}
