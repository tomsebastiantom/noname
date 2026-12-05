import type {
  FormComputedValue,
  FormDefinition,
  FormEnding,
  FormLogicTestCase,
  FormStep,
} from "@noname/documents";
import type { DocumentStatus } from "../../kernel/documents/ports";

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
  list(orgId: string): Promise<FormDTO[]>;
  get(orgId: string, formId: string): Promise<FormDTO | null>;
  create(orgId: string, input: CreateFormInput): Promise<FormDTO>;
  update(orgId: string, formId: string, patch: UpdateFormInput): Promise<FormDTO>;
  /** Validates, freezes a new revision, and makes it the published version. Idempotent per revision. */
  publish(orgId: string, formId: string): Promise<PublishFormResult>;
  archive(orgId: string, formId: string): Promise<FormDTO>;
  /** The published form by id (uuid) or slug, with its pinned definition. */
  resolvePublished(orgId: string, idOrSlug: string): Promise<PublishedForm | null>;
  /** The frozen contract for a submission's `form_version`. */
  resolveVersion(orgId: string, formId: string, revision: number): Promise<FormSnapshot | null>;
}

// ---------------------------------------------------------------------------
// SUBMISSIONS — append-only rows (form_submissions), not documents.
// ---------------------------------------------------------------------------

export type SubmissionStatus = "submitted" | "partial" | "spam" | "deleted";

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
  createdAt: Date;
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
}

export interface SubmissionListFilters {
  formId?: string;
  status?: SubmissionStatus;
  /** Keyset pagination: return rows created strictly before this instant. */
  before?: Date;
  limit?: number;
}

export interface FormSubmissionsRepository {
  /** Inserts, or returns the existing row when `clientKey` already exists for this form (one visitor, one submit). */
  insert(input: NewSubmissionInput): Promise<SubmissionDTO>;
  findByClientKey(orgId: string, formId: string, clientKey: string): Promise<SubmissionDTO | null>;
  findById(orgId: string, id: string): Promise<SubmissionDTO | null>;
  list(orgId: string, filters?: SubmissionListFilters): Promise<SubmissionDTO[]>;
  /**
   * Export path (RFC-REPORTS-001 §6): the same rows, **without the page cap**, bounded by the export
   * cap. `list` clamps at 200, and reusing it made the CSV silently truncate at 200 while reporting
   * "not truncated" — the exact defect the export rules exist to prevent.
   */
  exportRows(orgId: string, formId: string, limit: number): Promise<SubmissionDTO[]>;
  /** Soft delete; the row stays for the retention sweep and for audit. */
  softDelete(orgId: string, id: string): Promise<SubmissionDTO | null>;
  countSubmitted(orgId: string, formId: string): Promise<number>;
  /** Hard-deletes rows past `retentionUntil` (or soft-deleted older than the window). Returns the row count. */
  purgeExpired(now: Date, limit: number): Promise<number>;
}
