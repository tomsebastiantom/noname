import type { CursorPage } from "@noname/contracts";
import type {
  FormComputedValue,
  FormDefinition,
  FormEnding,
  FormExportPreset,
  FormLogicTestCase,
  FormStep,
} from "@noname/documents";
import type { DocumentStatus } from "../../kernel/documents/ports";
import type { DocumentDTO } from "../../kernel/documents/ports/common";
import type { DocumentRowStore } from "../../kernel/documents/ports/document-row-store";

/**
 * Forms domain — the authoring + lifecycle half of the form builder.
 *
 * A form is a `documents` row of type `form`; each publish freezes the field contract into a `form_version`
 * snapshot row (same `key` = form id, `segment` = `r{revision}`) so a submission stays interpretable after the
 * operator edits the form. Submissions live in `form_submissions` (see `schema.ts`) — deliberately a table, not
 * documents, because they are an append-only time series.
 *
 * @see docs/2026-11-23/RFC-FORM-001-BASE.md
 */

export const FORM_DOCUMENT_TYPE = "form";
export const FORM_VERSION_DOCUMENT_TYPE = "form_version";

/**
 * A fixed-window counter. Structurally the notifications admission counter, so the composition can pass one
 * implementation to every domain that needs a bucket.
 */
export interface FormRateCounter {
  increment(key: string, ttlMs: number): Promise<number>;
}

/** A form as the admin sees it: current definition + the revision that is currently published. */
export interface FormDTO {
  id: string;
  orgId: string;
  slug: string;
  status: DocumentStatus;
  /** Last published revision. 0 = never published; drafts can differ from this snapshot. */
  revision: number;
  definition: FormDefinition;
  createdAt: Date;
  updatedAt: Date;
}

/** The self-contained keyset position of the admin forms list: exact `updatedAt` literal + id, DESC/DESC. */
export type FormListCursorPosition = readonly [updatedAt: string, id: string];

export interface FormListPageRequest {
  limit: number;
  position: FormListCursorPosition | null;
}

/** A form-list row with the exact microsecond timestamp the cursor stores (never the millisecond Date). */
export type FormListRow = DocumentDTO & { cursorUpdatedAt: string };

/** Type-scoped paged read for the admin forms list: archived forms excluded, `updatedAt DESC, id DESC`. */
export interface FormListStore {
  /** At most `limit + 1` rows after the optional keyset position; the store owns the SQL/index. */
  listFormRows(orgId: string, page: FormListPageRequest): Promise<FormListRow[]>;
}

export type FormsStorage = DocumentRowStore & FormListStore;

/** The frozen field contract a submission was validated against. */
export interface FormSnapshot {
  formId: string;
  revision: number;
  definition: FormDefinition;
  frozenAt: Date;
}

export interface CreateFormInput {
  title: string;
  description?: string | null;
  fields: FormDefinition["fields"];
  presentation?: unknown;
  settings?: FormDefinition["settings"];
  /** Presentation only: the step list the renderer visits (RFC-FORM-002 §5.1). */
  steps?: FormStep[];
  /** Outcome pages; the chosen key is stored on the submission (§5.2). */
  endings?: FormEnding[];
  /** Server-evaluated values, never inputs (§4). */
  computed?: FormComputedValue[];
  /** Add-only fixtures `{data → expected visible/ending}`, checked when the form is published (§6 acceptance 7). */
  logicTests?: FormLogicTestCase[];
  /** URL slug for the public form. Derived from the title when omitted. */
  slug?: string;
}

export type UpdateFormInput = Partial<CreateFormInput>;

export interface PublishedForm {
  form: FormDTO;
  definition: FormDefinition;
}

export interface PublishFormResult {
  form: FormDTO;
  revision: number;
}

export interface FormsService {
  list(orgId: string, page: FormListPageRequest): Promise<CursorPage<FormDTO>>;
  /** Exact number of published forms (the setup checklist's existence check, not a page scan). */
  countPublished(orgId: string): Promise<number>;
  get(orgId: string, formId: string): Promise<FormDTO | null>;
  create(orgId: string, input: CreateFormInput): Promise<FormDTO>;
  update(
    orgId: string,
    formId: string,
    patch: UpdateFormInput,
    expectedBaseHash?: string,
  ): Promise<FormDTO>;
  /**
   * Merge a **settings** patch (RFC-FORM-003 §5.3, §6): only the keys in `patch` are written, an explicit `null`
   * removes one, and everything else keeps its stored value.
   *
   * Distinct from `update` because the intents differ: `update` ships a whole draft from the editor (and carries the
   * password hash forward untouched), while this is a one-key save from a panel — the shape that stops a stale copy
   * of the settings map from reverting a setting another tab saved (the residual L17 recorded as D13).
   *
   * `expectedBaseHash` is the digest of the definition the client read; a mismatch is `FORM_PATCH_STALE` (409),
   * compared at write time exactly like `update`'s.
   */
  patchSettings(
    orgId: string,
    formId: string,
    patch: Record<string, unknown>,
    expectedBaseHash?: string,
  ): Promise<FormDTO>;
  /** Validates, freezes a new revision, and makes it the published version. Idempotent per revision. */
  publish(orgId: string, formId: string): Promise<PublishFormResult>;
  archive(orgId: string, formId: string): Promise<FormDTO>;
  /** The published form by id (uuid) or slug, with its pinned definition. */
  resolvePublished(orgId: string, idOrSlug: string): Promise<PublishedForm | null>;
  /**
   * The form row by id **or slug, whatever its status** — draft and archived included.
   *
   * `resolvePublished` answers "can this be served as a live form", which is the wrong question for the public
   * render: an archived form must render the operator's closed page (RFC-FORM-003 §5.3) rather than a 404, and a
   * never-published one must answer 409 rather than "not found". The status is the caller's decision, so the row has
   * to reach the caller.
   */
  getBySlugOrId(orgId: string, idOrSlug: string): Promise<FormDTO | null>;
  /** The frozen contract for a submission's `form_version`. */
  resolveVersion(orgId: string, formId: string, revision: number): Promise<FormSnapshot | null>;
  /**
   * The form's saved export presets (RFC-FORM-003 §6). They live on the form document beside the definition — not in
   * it — so saving one is not a new form version and a respondent never sees it.
   */
  readExportPresets(orgId: string, formId: string): Promise<FormExportPreset[]>;
  /**
   * **Upserts one preset by key** and returns the resulting list.
   *
   * Upsert, not "replace the list": the admin's copy of the list can be stale (a failed load, another tab), and a save
   * that replaces the list silently deletes presets the operator never saw. Deleting is its own operation.
   */
  saveExportPreset(
    orgId: string,
    formId: string,
    preset: FormExportPreset,
  ): Promise<FormExportPreset[]>;
  /** Removes one preset by key (idempotent) and returns the resulting list. */
  deleteExportPreset(orgId: string, formId: string, key: string): Promise<FormExportPreset[]>;
}

// ---------------------------------------------------------------------------
// SUBMISSIONS — append-only rows (form_submissions), not documents.
// ---------------------------------------------------------------------------

export type SubmissionStatus =
  | "submitted"
  | "partial"
  | "spam"
  | "deleted"
  /** A form with a payment field: the row exists so the operator can see the payment-step abandonment (§3.3). */
  | "awaiting_payment"
  /** Flipped by the provider's settlement event, never by the browser. */
  | "paid";

/**
 * The settlement state stored beside the answers. **No card data exists anywhere in the form system** — four
 * identifiers and an amount, all of which the server wrote (RFC-FORM-003 §3.3).
 */
export interface SubmissionPayment {
  provider: string | null;
  checkoutId: string | null;
  amountMinor: number | null;
  currency: string | null;
  state: "awaiting_payment" | "paid" | "failed" | "refunded" | null;
  paidAt: Date | null;
  /** Where the visitor was sent to pay (null when no session was created). */
  redirectUrl: string | null;
}

/**
 * What the server believed it rendered, stored beside the answers and **never read back for validation**
 * (RFC-FORM-002 §3.2). It answers "why is this blank" years later without re-running old logic, and it records the
 * ending so an operator can report "which outcome did respondents reach" without a second pass.
 *
 * It lives under the row's `meta.logic` (a jsonb bag) rather than in three new columns: the migration journal is
 * integrator-owned this wave, and `meta->'logic'->>'ending'` is queryable, which is the only reporting need named.
 */
export interface SubmissionLogic {
  visible: string[];
  computed: Record<string, number>;
  ending: string | null;
}

export interface SubmissionDTO {
  id: string;
  orgId: string;
  formId: string;
  formVersion: number;
  status: SubmissionStatus;
  data: Record<string, unknown>;
  meta: Record<string, unknown>;
  /** Derived, non-authoritative record of what the server rendered. Null for a row written before logic existed. */
  logic: SubmissionLogic | null;
  consentAt: Date | null;
  consentVersion: string | null;
  clientKey: string | null;
  retentionUntil: Date | null;
  /**
   * Operator labels on this row (RFC-FORM-003 §6 "add tag"). Canonical lowercase, deduplicated and sorted by
   * `normalizeTags`, so two rows tagged in a different order still compare equal. A label is not a lifecycle change:
   * a paid or archived row carries one and never moves between the counts.
   */
  tags: string[];
  createdAt: Date;
  /** When the row became a completed submission. Equals `createdAt` on the ordinary path; later than it when a partial completed. */
  submittedAt: Date | null;
  /**
   * Double opt-in (RFC-FORM-003 §3.5). Null means "not confirmed", so marketing eligibility is a column the
   * confirmation capability flips — not a label the UI prints.
   */
  confirmedAt: Date | null;
  /** When the confirmation mail went out; a retried submit must not mail the same person twice. */
  confirmationSentAt: Date | null;
  /** Null when the row has no payment or was written before it existed. */
  payment: SubmissionPayment | null;
  deletedAt: Date | null;
}

export interface NewSubmissionInput {
  orgId: string;
  formId: string;
  formVersion: number;
  status: SubmissionStatus;
  data: Record<string, unknown>;
  meta?: Record<string, unknown>;
  logic?: SubmissionLogic | null;
  consentAt?: Date | null;
  consentVersion?: string | null;
  clientKey?: string | null;
  retentionUntil?: Date | null;
  submittedAt?: Date | null;
  confirmedAt?: Date | null;
  payment?: SubmissionPayment | null;
  /** Labels to write with the row; canonicalised by the service. Absent means none. */
  tags?: string[];
}

/** What a settlement writes: the state and the instant, never an amount from the caller (it is compared first). */
export interface PaymentSettlementInput {
  state: NonNullable<SubmissionPayment["state"]>;
  provider: string | null;
  checkoutId: string;
  paidAt: Date | null;
  /** Recorded on the row's meta for the operator's timeline; never contains provider card fields. */
  meta?: Record<string, unknown>;
}

export interface SubmissionListFilters {
  formId?: string;
  status?: SubmissionStatus;
  /**
   * Free-text search over the **answer values** (RFC-FORM-003 §6 "filter + search"). Applied in SQL as one bounded
   * `LIKE` per term against `jsonb_each_text(data)`: answering fields, not field keys or ids, so searching `email`
   * does not match every row that happens to have an `email` column. Empty or whitespace-only means no filter.
   */
  q?: string;
  /** Inclusive lower bound on `created_at` — the operator's "from" date. */
  after?: Date;
  /** Exclusive upper bound on `created_at` — the operator's "to" date, never a pagination cursor. */
  before?: Date;
  /**
   * One tag to filter by (RFC-FORM-003 §6). `tags @> ARRAY[tag]`, which the GIN index serves: "the rows labelled
   * follow-up", not a text search over the label list. Canonical form is applied by the service.
   */
  tag?: string;
}

/**
 * The self-contained keyset position of the submissions list: the exact UTC `createdAt` literal to the
 * microsecond plus the row id. Order is `createdAt DESC, id DESC`, so both parts compare descending.
 */
export type SubmissionCursorPosition = readonly [createdAt: string, id: string];

/** The typed page request a service/adapter receives — never raw ciphertext. */
export interface SubmissionListPageRequest {
  /** Effective limit after endpoint capping. */
  limit: number;
  position: SubmissionCursorPosition | null;
}

/** A store row: the DTO plus the exact sort value the service encodes as the cursor position. */
export interface SubmissionListRow extends SubmissionDTO {
  /** Internal exact-microsecond `created_at`; never projected to the wire. */
  cursorCreatedAt: string;
}

/**
 * A form's retention posture (RFC-FORM-003 §6 "retention + quota panel").
 *
 * `nextPurgeAt` is computed in the adapter because the tombstone grace (how long a soft-deleted row survives before
 * the sweep may remove it) is a storage rule: a service that re-derived it would be a second copy of the constant.
 */
export interface SubmissionRetentionRows {
  rows: number;
  /** Soft-deleted rows still present for this form, inside their grace window. */
  archived: number;
  oldestAt: Date | null;
  /** The earliest instant the sweep could remove one of this form's rows. */
  nextPurgeAt: Date | null;
}

/**
 * The audit sink a bulk operation writes **one row per changed submission** to.
 *
 * Structural on purpose (orgId/action/actor/subject/metadata): the evidence chain's `audit()` satisfies it, and this
 * domain does not import another domain's service type to say so — the same seam `capabilities/audit.ts` uses.
 */
export type FormSubmissionAuditSink = (input: {
  orgId: string;
  action: string;
  actorType: "user" | "service";
  actorId?: string;
  subjectType: string;
  subjectId: string;
  reason?: string;
  metadata?: Record<string, unknown>;
}) => Promise<unknown>;

/**
 * The five bulk operations (RFC-FORM-003 §6). They differ in what happens to the row, so they are named:
 * `spam`/`archive`/`delete` are lifecycle, `tag`/`untag` are labels and move no row between the counts.
 */
export type SubmissionBulkAction = "spam" | "archive" | "delete" | "tag" | "untag";

/**
 * Why an action refuses one row, or null when it may act.
 *
 * `force` is the settlement decision (L19): a `delete` of a paid or awaiting-payment row is refused unless the
 * operator states it, because the row carries an amount and a currency a refund or an audit may need.
 */
export interface BulkRefusalOptions {
  force: boolean;
}

/** What a bulk call asks for. `tags` is required by `tag`/`untag` and refused by the other three (contract-enforced). */
export interface SubmissionBulkInput {
  action: SubmissionBulkAction;
  ids: string[];
  tags?: string[];
  force?: boolean;
}

/** Per-id outcome: a refusal names why, because a bulk call that reports only a count hides the paid row it broke. */
export interface SubmissionBulkOutcome {
  action: SubmissionBulkAction;
  requested: number;
  changed: string[];
  skipped: { id: string; reason: string }[];
  /** Audit rows written; lower than `changed.length` only when no sink is wired or the sink failed (recorded). */
  audited: number;
}

/**
 * Row counts per lifecycle status, for the admin's filter badges (RFC-FORM-003 §6).
 *
 * `partial` is a lifecycle status with a writer since §5.2: an operator must be able to see that 40 halves are
 * waiting before deciding a form is "not working". `deleted` is absent because soft-deleted rows are tombstones the
 * list never shows.
 */
export interface SubmissionCounts {
  total: number;
  submitted: number;
  partial: number;
  spam: number;
  awaiting_payment: number;
  paid: number;
}

/**
 * The server-side half of an export preset: which rows the CSV contains.
 *
 * The status list has three distinct meanings on purpose, because the difference is what leaked rows: **omitted** is
 * the legacy "every row" read the reports export uses, **non-empty** is an explicit selection, and **`[]` matches
 * nothing** — an empty list must never be read as "no clause", which is the same thing as "all". A caller that really
 * wants every row says `allStatuses: true`.
 */
export interface ExportRowFilters {
  /** Every status, explicitly. Only the legacy/reporting read uses this. */
  allStatuses?: boolean;
  /** The statuses to include; `[]` includes none. */
  statuses?: SubmissionStatus[];
  /** Inclusive lower bound on `created_at`. */
  from?: Date;
  /** Exclusive upper bound on `created_at`. */
  to?: Date;
}

export interface FormSubmissionsRepository {
  /** Inserts, or returns the existing row when `clientKey` already exists for this form (one visitor, one submit). */
  insert(input: NewSubmissionInput): Promise<SubmissionDTO>;
  /**
   * Partial capture's writer (RFC-FORM-003 §5.2): one row per browser session, upserted as the visitor moves.
   * It never touches `submitted_at`, `consent_*` or a payment — a partial is not a completed submission.
   */
  savePartial(input: NewSubmissionInput): Promise<SubmissionDTO>;
  /**
   * Completion: **the same row**, updated in place. Distinct from `insert` on purpose — `insert`'s idempotent
   * branch exists for a retried request and returns the stored row unchanged, which after a partial would have
   * left `status='partial'` on a form the visitor actually submitted.
   */
  complete(input: NewSubmissionInput): Promise<SubmissionDTO>;
  findByClientKey(orgId: string, formId: string, clientKey: string): Promise<SubmissionDTO | null>;
  findById(orgId: string, id: string): Promise<SubmissionDTO | null>;
  /**
   * The rows a bulk selection names, in **one** read (`id = ANY(…)` scoped by org). The per-id authorization still
   * happens on each returned row (tenant already applied by the query, form checked in the service); this exists so a
   * 100-id batch is one read rather than a hundred.
   */
  findByIds(orgId: string, ids: string[]): Promise<SubmissionDTO[]>;
  /** The settlement subscriber's lookup: a provider reference is unique per tenant. */
  findByCheckoutId(orgId: string, checkoutId: string): Promise<SubmissionDTO | null>;
  /**
   * Submissions list ordered `createdAt DESC, id DESC`, filtered and keyset-restricted in the store. Returns at
   * most `limit + 1` rows; the service slices and builds the factual `nextCursor`.
   */
  list(
    orgId: string,
    filters: SubmissionListFilters | undefined,
    page: SubmissionListPageRequest,
  ): Promise<SubmissionListRow[]>;
  /**
   * Export path (RFC-REPORTS-001 §6): the same rows, **without the page cap**, bounded by the export
   * cap. `list` clamps at 200, and reusing it made the CSV silently truncate at 200 while reporting
   * "not truncated" — the exact defect the export rules exist to prevent.
   *
   * `filters` is the preset's server-side half (statuses, date window); the adapter applies it in SQL.
   */
  exportRows(
    orgId: string,
    formId: string,
    limit: number,
    filters?: ExportRowFilters,
  ): Promise<SubmissionDTO[]>;
  /** One grouped read for the admin's per-status counts; never N queries. `formId` omitted counts the whole org. */
  countByStatus(orgId: string, formId?: string): Promise<SubmissionCounts>;
  /**
   * The retention panel's one read (RFC-FORM-003 §6): live rows, archived tombstones, the oldest live row and the two
   * scheduling minima. One aggregate over `(org_id, form_id)` — the same index the list uses — not a per-row loop.
   */
  retention(orgId: string, formId: string): Promise<SubmissionRetentionRows>;
  /**
   * Marks an existing row spam (the operator's bulk "mark spam"). **Conditional in the adapter**: it refuses to
   * relabel a settled/paid row, so a mistaken selection cannot turn money into junk. Returns null when nothing
   * matched (another writer moved the row).
   */
  markSpam(orgId: string, id: string, meta: Record<string, unknown>): Promise<SubmissionDTO | null>;
  /** Soft delete; the row stays for the retention sweep and for audit. */
  softDelete(orgId: string, id: string): Promise<SubmissionDTO | null>;
  /**
   * Adds or removes labels on one row **atomically** (RFC-FORM-003 §6 "add tag").
   *
   * Atomic in SQL rather than read-modify-write: two operators tagging the same row from two tabs must both keep
   * their label. `add` unions and sorts, `remove` subtracts and keeps the stored order; both are scoped by org and
   * return the stored row, so the response (and the audit row) describe what is actually there.
   */
  tag(
    orgId: string,
    id: string,
    tags: string[],
    mode: "add" | "remove",
  ): Promise<SubmissionDTO | null>;
  /**
   * Removes the row entirely (the operator's "delete permanently"). Callers delete the objects the answers reference
   * **first** — a row deleted before its bytes are unreachable is a leaked file.
   */
  deleteById(orgId: string, id: string): Promise<boolean>;
  countSubmitted(orgId: string, formId: string): Promise<number>;
  /**
   * Duplicate suppression's read (RFC-FORM-003 §4): completed rows for one form since an instant, newest first.
   * Bounded and indexed on `(org_id, form_id, created_at)` so it is one probe, not a scan.
   */
  recentSubmitted(
    orgId: string,
    formId: string,
    since: Date,
    limit: number,
  ): Promise<SubmissionDTO[]>;
  /**
   * Writes the server-created checkout reference onto a row that already exists (and the answer it implies).
   * **Conditional**: it only applies while the row has no payment state or is still `awaiting_payment`, so a browser
   * retry (or a webhook that won the race) can never un-pay a settled row or null its `paid_at`.
   */
  attachPayment(
    orgId: string,
    id: string,
    payment: SubmissionPayment,
    status: SubmissionStatus,
    dataPatch?: Record<string, unknown>,
  ): Promise<SubmissionDTO | null>;
  /**
   * Idempotent settlement: refuses to move a row backwards, never rewrites the amount, never nulls `paid_at` on a
   * refund, and patches the stored answer so `data[paymentField]` agrees with the columns.
   */
  settlePayment(
    orgId: string,
    id: string,
    settlement: PaymentSettlementInput,
    dataPatch?: Record<string, unknown>,
  ): Promise<SubmissionDTO | null>;
  /** Double opt-in: marks the row confirmed, once. Returns null when it was already confirmed (single use). */
  markConfirmed(orgId: string, id: string, at: Date): Promise<SubmissionDTO | null>;
  markConfirmationSent(orgId: string, id: string, at: Date): Promise<void>;
  /**
   * The rows the retention sweep is about to delete, across tenants. Read before the delete so the caller can
   * remove the objects their answers reference — a purge that leaves the files behind is a data-retention defect.
   */
  listExpired(now: Date, limit: number): Promise<SubmissionDTO[]>;
  /** Hard-deletes rows past `retentionUntil` (or soft-deleted older than the window). Returns the row count. */
  purgeExpired(now: Date, limit: number): Promise<number>;
}
