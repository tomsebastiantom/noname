import { PERMISSIONS } from "@noname/auth";
import { ValidationError } from "../../kernel/errors/domain-error";
import { csvValue } from "../../platform/utils/csv";
import type { ReportDataset, ReportSpec } from "./ports";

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

/**
 * `forms.submissions` — the existing forms export, now an export object (RFC-REPORTS-001 §5).
 *
 * The filter set is closed on purpose: `formId` (required) and `status` (optional). No user-written
 * filter, no column list from the client; the labels come from the form revision itself, exactly as
 * the synchronous endpoint did.
 */
export function createFormsSubmissionsDataset(source: SubmissionRowSource): ReportDataset {
  return {
    key: "forms.submissions",
    title: "Form submissions",
    permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    pii: "high",
    maxRows: 10_000,
    async resolve(orgId, filters) {
      const formId = typeof filters?.formId === "string" ? filters.formId.trim() : "";
      if (!formId) throw new ValidationError("filters.formId", "is required");
      const status = filters?.status;
      if (status !== undefined && status !== "submitted" && status !== "spam") {
        throw new ValidationError("filters.status", 'must be "submitted" or "spam"');
      }
      const form = await source.form(orgId, formId);
      if (!form) throw new ValidationError("filters.formId", "does not name a form in this org");
      return {
        dataset: "forms.submissions",
        filters: status ? { formId, status } : { formId },
        range: {},
        columns: ["id", "created_at", "status", ...form.fields.map((field) => field.key)],
        timezone: "UTC",
      };
    },
    async rows(orgId, spec, limit) {
      const formId = spec.filters.formId ?? "";
      const form = await source.form(orgId, formId);
      if (!form) throw new ValidationError("filters.formId", "does not name a form in this org");
      const all = await source.rows(orgId, formId, limit);
      const rows = spec.filters.status
        ? all.filter((row) => row.status === spec.filters.status)
        : all;
      return {
        headers: ["id", "created_at", "status", ...form.fields.map((field) => field.label)],
        rows: rows.map((row) => [
          row.id,
          row.createdAt.toISOString(),
          row.status,
          ...form.fields.map((field) => csvValue(row.data[field.key])),
        ]),
      };
    },
  };
}

export function createDatasetRegistry(datasets: ReportDataset[]): {
  get(key: string): ReportDataset | undefined;
  list(): ReportDataset[];
} {
  const byKey = new Map(datasets.map((dataset) => [dataset.key, dataset]));
  return { get: (key) => byKey.get(key), list: () => [...byKey.values()] };
}

export type { ReportSpec };
