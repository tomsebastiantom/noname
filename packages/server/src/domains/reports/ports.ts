import type { Readable } from "node:stream";
import type { PermissionKey, PermissionName, VerticalPermissionKey } from "@noname/auth";
import type { ReportExport as ContractReportExport, reportSpecSchema } from "@noname/contracts";
import type { z } from "zod";

/** A dataset column: the only fields allowed to appear in a file (RFC-REPORTS-001 §5). */
export interface ReportColumn {
  key: string;
  label: string;
}

/**
 * Who is asking, with the two vocabularies **kept apart**.
 *
 * `@noname/auth` splits a caller's grant into kernel permissions and vertical keys and reads them with one helper
 * (`actorHasPermission`), because a flat list cannot say which vocabulary a name belongs to — a kernel claim carrying
 * `commerce:orders_view` would otherwise be indistinguishable from a real vertical grant. The export check has two
 * callers: the HTTP route (which holds a full actor) and the workflow seam (which records the actor's kernel permissions
 * and nothing else), so the domain takes the narrower shape both can produce.
 */
export interface ExportGrant {
  permissions: readonly PermissionKey[];
  verticalPermissions?: readonly VerticalPermissionKey[];
}

/**
 * A grant, or a plain **kernel** permission list.
 *
 * The bare list is the workflow seam's real form (SRV-DO-05 records kernel permissions on the run), so the domain
 * accepts it directly; it is always read as the kernel vocabulary, never as a vertical grant. That is the security
 * property a merged array cannot give: the reader decides by shape, not by the string the caller supplied.
 */
export type ExportAuthority = readonly PermissionKey[] | ExportGrant;

/** Why an export was withdrawn (RFC-REPORTS-001 §8 rule 3, §14.5). Recorded in the audit stream, not in the row. */
export const REPORT_EXPIRY_REASONS = ["send-skipped", "run-cancelled"] as const;
export type ReportExpiryReason = (typeof REPORT_EXPIRY_REASONS)[number];

/**
 * One fact this domain can put in the tenant audit stream: an export was withdrawn, when, and why.
 *
 * The shape mirrors `EvidenceAuditInput` so composition wires `(input) => evidence.service.audit(input)` in one line. The
 * action reuses **RFC §10's own name** for this act (`reports.export.revoked` — the RFC's list is
 * created/completed/downloaded/revoked/deleted, and a gate-skip withdrawal *is* a revocation); inventing
 * `reports.export.expired` would have left the audit stream speaking a vocabulary the RFC does not. `subjectType` is
 * dotted, like the stream's other subjects (`commerce.order`, `platform.release.…`).
 *
 * `idempotencyKey` is not optional: the sink de-duplicates on it, which is what makes a retry after a partial audit loop
 * safe (see `ReportsService.expireRunExports`).
 *
 * §10's other events remain unbuilt — recorded in the ledger.
 */
export interface ReportExpiryAuditInput {
  orgId: string;
  action: "reports.export.revoked";
  actorType: "service";
  subjectType: "report.export";
  subjectId: string;
  reason: ReportExpiryReason;
  occurredAt: Date;
  /** `reports.export.revoked:{exportId}` — one revocation fact per export, no matter how often it is re-emitted. */
  idempotencyKey: string;
}

/**
 * The audit sink.
 *
 * `Promise<unknown>`, not `Promise<void>`: `EvidenceService.audit` resolves to the recorded event, so the natural
 * composition line — `audit: (input) => evidence.service.audit(input)` — is a **type error** against a `void`-returning
 * port (TS2322) even though nothing reads the result. Widening the return keeps the documented wiring honest; the
 * in-tree precedent is `domains/agent/index.ts`'s `evidence?: { audit(input): Promise<unknown> }`.
 */
export type ReportExpiryAudit = (input: ReportExpiryAuditInput) => Promise<unknown>;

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
   * Withdraw a run's still-downloadable export(s) **without** deleting them (RFC-REPORTS-001 §8 rule 3, §14.5):
   * the row and the object stay, `status` becomes `expired` and the download path refuses it.
   *
   * `exportId` narrows the withdrawal to the one file a skipped send was going to carry. Without it every ready export
   * of the run is withdrawn — right for "the run was cancelled", wrong for "this one send was skipped", which would break
   * a link that was already delivered. The seam therefore passes the id the send referenced (see `export-expiry.ts`).
   */
  expireForRun(orgId: string, workflowRunId: string, exportId?: string): Promise<ReportExportDTO[]>;
  /**
   * The exports of a run that are already withdrawn — **all** of them, never narrowed to one.
   *
   * This is the retry's source of facts: the fact for an export can be lost if the sink fails after the status write, and
   * the recovery has to work from a *later* call, which may be about a different export of the same run (a run with two
   * export steps, or a `foreach`). Re-emitting is safe because the sink de-duplicates on the fact's `idempotencyKey`; the
   * cost of never losing a fact is re-sending the run's whole withdrawn set on each call.
   */
  findExpiredForRun(orgId: string, workflowRunId: string): Promise<ReportExportDTO[]>;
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
   * The RFC's declared classification of what the file contains.
   *
   * Descriptive, **not** an enforced control: nothing in this domain reads it to change behaviour. §14.1 already decided
   * one 30-day link TTL for every export, so `pii` does not shorten it, and the two clauses §10 hangs off the class (the
   * download log, and a `high` file appearing in the audit stream) apply to every export here rather than to `high` only.
   * It is stated so the registry reads like §5's table; making it drive a TTL or a gate is a product decision, not a
   * quiet one.
   */
  pii: "none" | "low" | "medium" | "high";
  maxRows: number;
  /**
   * What an operator can do about the cap, when the dataset has no narrowing axis of its own.
   *
   * The service's 413 says "narrow the window or the filters", and for most datasets that is true. `forms.submissions`
   * has neither a range nor a working filter (its `status` filter cannot be pushed into the query yet), so a generic
   * message would advise something the dataset cannot do. When set, the dataset's own `capHint` string is appended to the
   * **413** and — because this dataset also refuses a filtered export it cannot complete — to its 409's advice clause.
   * Both refusals therefore say the same thing, from one constant in `datasets.ts`.
   */
  capHint?: string;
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
    authority: ExportAuthority,
  ): Promise<ReportExportDTO>;
  listExports(orgId: string, limit?: number): Promise<ReportExportDTO[]>;
  /** Mint the link for an export; the row is the authority on every download. */
  downloadLink(
    orgId: string,
    exportId: string,
    authority: ExportAuthority,
  ): Promise<{ url: string; expiresAt: Date }>;
  /**
   * Withdraw a run's export(s), without deleting them (REPORTS-001 §8 rule 3).
   *
   * Called when the gate skips the `send` that was going to carry the link: the file must not sit downloadable for the
   * rest of its 30-day TTL. Idempotent — a second call finds nothing `ready` and returns `0`. `exportId` narrows the
   * withdrawal to the file that send referenced; omitting it withdraws every ready export of the run (the run-cancelled
   * case). The `reason` is not decoration: it is the only record of *why* the life was shortened, so it goes to the
   * audit stream (the row's status says "withdrawn", not who withdrew it or because of what).
   */
  expireRunExports(
    orgId: string,
    workflowRunId: string,
    reason: ReportExpiryReason,
    exportId?: string,
  ): Promise<number>;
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
