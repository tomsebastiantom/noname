import { PERMISSIONS } from "@noname/auth";
import { DomainError, ValidationError } from "../../kernel/errors/domain-error";
import { csvValue } from "../../platform/utils/csv";
import type { AudienceMemberRowSource } from "../audiences/read-audience-member-rows";
import type { OrderRowSource } from "../commerce/read-order-rows";
import type { DeliveryRowSource } from "../notifications/read-delivery-rows";
import { createAudienceMembersDataset } from "./dataset-audience-members";
import { createCommerceOrdersDataset } from "./dataset-commerce-orders";
import { createCommsDeliveriesDataset } from "./dataset-comms-deliveries";
import { readClosedFilters } from "./dataset-filters";
import { EXPORT_TIMEZONE, formatInstant } from "./instant";
import type { DatasetRegistry, ReportDataset, ReportSpec } from "./ports";

/** The submission rows a dataset may read; injected at composition so reports does not own forms SQL. */
export interface SubmissionRowSource {
  form(
    orgId: string,
    formId: string,
  ): Promise<{ fields: Array<{ key: string; label: string }> } | null>;
  rows(
    orgId: string,
    formId: string,
    limit: number,
  ): Promise<Array<{ id: string; createdAt: Date; status: string; data: Record<string, unknown> }>>;
}

export const FORMS_SUBMISSIONS_DATASET = "forms.submissions";

const FORMS_MAX_ROWS = 10_000;

/**
 * What an operator can do about the forms cap, in one string used by **both** refusals this dataset can produce.
 *
 * Unlike the other datasets there is no narrowing axis here: no range, and the `status` filter cannot be pushed into the
 * source query until forms' repository takes one. "Narrow the range or add a filter" would be advice this dataset cannot
 * follow, so the service's 413 and this dataset's own 409 both end with this sentence.
 */
const FORMS_CAP_HINT =
  "this dataset has no filter that narrows the set yet, so the only routes are the form's own submissions export " +
  "or a raised cap (a composition change)";

/**
 * `forms.submissions` — the existing forms export, now an export object (RFC-REPORTS-001 §5).
 *
 * The filter set is closed on purpose: `formId` (required) and `status` (optional). No user-written filter, no column list
 * from the client; the labels come from the form revision itself, exactly as the synchronous endpoint did.
 */
export function createFormsSubmissionsDataset(source: SubmissionRowSource): ReportDataset {
  return {
    key: FORMS_SUBMISSIONS_DATASET,
    title: "Form submissions",
    permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    pii: "high",
    maxRows: FORMS_MAX_ROWS,
    // The same sentence the 409 uses below: one dataset, one explanation of why the cap cannot be narrowed around.
    capHint: FORMS_CAP_HINT,
    async resolve(orgId, filters) {
      const reader = readClosedFilters(FORMS_SUBMISSIONS_DATASET, ["formId", "status"], filters);
      const formId = reader.text("formId");
      if (!formId) throw new ValidationError("filters.formId", "is required");
      const status = reader.oneOf("status", ["submitted", "spam"] as const, "the submission state");
      const form = await source.form(orgId, formId);
      if (!form) throw new ValidationError("filters.formId", "does not name a form in this org");
      return {
        dataset: FORMS_SUBMISSIONS_DATASET,
        filters: status ? { formId, status } : { formId },
        range: {},
        columns: ["id", "created_at", "status", ...form.fields.map((field) => field.key)],
        timezone: EXPORT_TIMEZONE,
      };
    },
    async rows(orgId, spec, limit) {
      const formId = spec.filters.formId ?? "";
      const form = await source.form(orgId, formId);
      if (!form) throw new ValidationError("filters.formId", "does not name a form in this org");
      const all = await source.rows(orgId, formId, limit);
      const status = spec.filters.status;
      const rows = status ? all.filter((row) => row.status === status) : all;
      // The row bound was spent before the filter ran, so a full page plus a filter means the file could be missing
      // matching rows that sit past the bound. RFC §6: a file with a hidden missing tail is worse than an error. The
      // real fix is to push `status` into the source query (`forms` owns that repository — the handoff carries the
      // change); until then this refuses instead of shipping a short file.
      if (status && all.length >= limit && rows.length < all.length) {
        throw new DomainError(
          `The ${status} filter cannot be applied within the ${FORMS_MAX_ROWS} row cap: this form has more submissions ` +
            `than the cap, so rows beyond it cannot be filtered. ${FORMS_CAP_HINT}.`,
          "EXPORT_FILTER_INCOMPLETE",
          409,
          { dataset: FORMS_SUBMISSIONS_DATASET, status, maxRows: FORMS_MAX_ROWS },
        );
      }
      return {
        headers: ["id", "created_at", "status", ...form.fields.map((field) => field.label)],
        rows: rows.map((row) => [
          row.id,
          formatInstant(row.createdAt, spec.timezone),
          row.status,
          ...form.fields.map((field) => csvValue(row.data[field.key])),
        ]),
      };
    },
  };
}

/** Everything the registry needs from the rest of the system, injected at composition. */
export interface DatasetSources {
  submissions: SubmissionRowSource;
  /** Absent until composition wires the read port; the dataset then refuses with 503 instead of vanishing. */
  orders?: OrderRowSource | null;
  audienceMembers?: AudienceMemberRowSource | null;
  deliveries?: DeliveryRowSource | null;
  /** Injected clock for the membership `asOf` comparison, so an export is reproducible in a test. */
  now?: () => Date;
}

/**
 * The whole registry, in one place (RFC §5 and its open decision 6: "one registry, because the permission table must be
 * readable in one place"). A reviewer reads this function and has seen every way tenant data can leave the system.
 */
export function createDefaultDatasetRegistry(sources: DatasetSources): DatasetRegistry {
  return createDatasetRegistry([
    createFormsSubmissionsDataset(sources.submissions),
    createCommerceOrdersDataset(sources.orders ?? null),
    createAudienceMembersDataset(sources.audienceMembers ?? null, { now: sources.now }),
    createCommsDeliveriesDataset(sources.deliveries ?? null),
  ]);
}

export function createDatasetRegistry(datasets: ReportDataset[]): {
  get(key: string): ReportDataset | undefined;
  list(): ReportDataset[];
} {
  const byKey = new Map(datasets.map((dataset) => [dataset.key, dataset]));
  return { get: (key) => byKey.get(key), list: () => [...byKey.values()] };
}

export type { ReportSpec };
