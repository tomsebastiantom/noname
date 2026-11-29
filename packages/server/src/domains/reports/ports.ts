import type { Readable } from "node:stream";
import type { PermissionKey } from "@noname/auth";

/** A dataset column: the only fields allowed to appear in a file (RFC-REPORTS-001 §5). */
export interface ReportColumn {
  key: string;
  label: string;
}

export interface ReportSpec {
  dataset: string;
  filters: Record<string, string | undefined>;
  /** Resolved absolute range; a relative range is resolved at export time and stored resolved. */
  range: { from?: string; to?: string };
  columns: string[];
  timezone: string;
}

export interface ReportExportDTO {
  id: string;
  orgId: string;
  dataset: string;
  spec: ReportSpec;
  status: "ready" | "deleted";
  rowCount: number;
  checksumSha256: string;
  storageKey: string;
  createdBy: string;
  idempotencyKey: string | null;
  createdAt: Date;
  deletedAt: Date | null;
  workflowRunId: string | null;
}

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
  permission: PermissionKey;
  pii: "none" | "low" | "high";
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
}

export interface ReportsService {
  /** The permission a dataset declares, or null when the key is unknown. The route enforces it. */
  datasetPermission(datasetKey: string): PermissionKey | null;
  createExport(
    orgId: string,
    createdBy: string,
    input: ReportFiltersInput,
  ): Promise<ReportExportDTO>;
  listExports(orgId: string, limit?: number): Promise<ReportExportDTO[]>;
  /** Mint the link for an export; the row is the authority on every download. */
  downloadLink(orgId: string, exportId: string): Promise<{ url: string; expiresAt: Date }>;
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
