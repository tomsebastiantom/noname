import {
  consentAnswers,
  type FormDefinition,
  type FormFieldError,
  labelOf,
  resolveFieldLabel,
  validateFormSubmission,
} from "@noname/documents";
import { NotFoundError, ValidationError } from "../../shared/domain-error";
import type {
  FormDTO,
  FormSubmissionsRepository,
  FormsService,
  SubmissionDTO,
  SubmissionListFilters,
  SubmissionStatus,
} from "./ports";

/**
 * Submissions — the collection half of the form builder.
 *
 * `render` hands the browser the published definition (the client renders from it, and validates with the same
 * contract this service enforces). `submit` is the one choke point: rate limit → spam signals → resolve the pinned
 * form revision → validate → insert idempotently. Every later feature (partial capture, imports, payments) writes
 * through this path.
 */

/** Fixed-window counter, structurally the notifications admission counter. Fail-open on infrastructure errors. */
export interface FormRateCounter {
  increment(key: string, ttlMs: number): Promise<number>;
}

export interface FormRateLimits {
  /** Submissions per tenant per window. Protects Postgres and the event bus from one tenant. */
  tenantPerWindow: number;
  /** Submissions per form per address per window. */
  addressPerWindow: number;
  windowMs: number;
  /** Address window is longer than the tenant window (per-minute, not per-second). */
  addressWindowMs: number;
}

export const DEFAULT_FORM_RATE_LIMITS: FormRateLimits = {
  tenantPerWindow: 50,
  addressPerWindow: 10,
  windowMs: 1_000,
  addressWindowMs: 60_000,
};

/** A human needs longer than this to fill a form; faster means a script. */
export const MIN_FILL_MS = 800;

export const DEFAULT_RETENTION_DAYS = 365;

/** The export cap (RFC-REPORTS-001 §6): above it the export fails rather than dropping a tail. */
export const EXPORT_ROW_CAP = 10_000;

export interface RenderFormResult {
  closed: false;
  form: { formId: string; version: number; definition: FormDefinition; presentation: unknown };
}

export interface SubmitFormPayload {
  formId: string;
  formVersion: number;
  answers: Record<string, unknown>;
  control: { honeypot: string; elapsedMs: number; clientKey: string };
  meta?: Record<string, unknown>;
}

export interface SubmitFormResult {
  submissionId: string;
  status: Extract<SubmissionStatus, "submitted" | "spam">;
}

export interface SubmissionPage {
  items: SubmissionDTO[];
  /** Pass back as `before` for the next page. */
  nextBefore: string | null;
  /**
   * Field labels per form revision, for the submissions on this page, keyed `${formId}:${formVersion}`. A submission
   * is labelled with the definition it was validated against, so renaming a field later does not relabel old answers.
   */
  definitions: Record<
    string,
    { title: string; fields: { key: string; label: string; type: string }[] }
  >;
}

export interface FormSubmissionsService {
  render(orgId: string, slug: string, locale?: string): Promise<RenderFormResult>;
  submit(
    orgId: string,
    payload: SubmitFormPayload,
    context: { idempotencyKey: string; ipHash?: string },
  ): Promise<SubmitFormResult>;
  list(orgId: string, filters: SubmissionListFilters): Promise<SubmissionPage>;
  get(orgId: string, submissionId: string): Promise<SubmissionDTO | null>;
  softDelete(orgId: string, submissionId: string): Promise<SubmissionDTO | null>;
  /** CSV with the field labels of the submission's own form revision as headers. */
  exportCsv(
    orgId: string,
    formId: string,
    limit?: number,
  ): Promise<{ csv: string; truncated: boolean; rowCount: number; cap: number }>;
  purgeExpired(limit?: number): Promise<number>;
}

export function createFormSubmissionsService(deps: {
  forms: FormsService;
  submissions: FormSubmissionsRepository;
  counter?: FormRateCounter;
  limits?: Partial<FormRateLimits>;
  now?: () => Date;
  retentionDays?: number;
}): FormSubmissionsService {
  const { forms, submissions } = deps;
  const limits = { ...DEFAULT_FORM_RATE_LIMITS, ...deps.limits };
  const now = deps.now ?? (() => new Date());
  const retentionDays = deps.retentionDays ?? DEFAULT_RETENTION_DAYS;

  async function allow(key: string, limit: number, windowMs: number): Promise<boolean> {
    if (!deps.counter) return true;
    try {
      const windowIndex = Math.floor(now().getTime() / windowMs);
      const count = await deps.counter.increment(`${key}:${windowIndex}`, windowMs * 2);
      return count <= limit;
    } catch {
      // Fail open: a rate limiter that fails closed turns a cache outage into a form outage.
      return true;
    }
  }

  async function definitionForVersion(
    orgId: string,
    formId: string,
    formVersion: number,
    current: FormDTO,
  ): Promise<FormDefinition> {
    const snapshot = await forms.resolveVersion(orgId, formId, formVersion);
    if (snapshot) return snapshot.definition;
    // No snapshot for that revision. Only the current revision is salvageable; anything else means the client is
    // posting against a contract we can no longer verify.
    if (current.revision === formVersion) return current.definition;
    throw new ValidationError(
      "formVersion",
      "this form changed since it was opened — reload the page and try again",
    );
  }

  function errorsToMessage(errors: FormFieldError[]): string {
    return errors
      .map((error) => (error.field ? `${error.field}: ${error.message}` : error.message))
      .join("; ");
  }

  return {
    async render(orgId, slug, locale) {
      const published = await forms.resolvePublished(orgId, slug);
      if (!published) throw new NotFoundError("Form", slug);
      // Labels are resolved here, once: the renderer never has to know which locale it is serving.
      const definition: FormDefinition = {
        ...published.definition,
        fields: published.definition.fields.map((field) => ({
          ...field,
          label: resolveFieldLabel(field.label, locale),
        })),
      };
      return {
        closed: false,
        form: {
          formId: published.form.id,
          version: published.form.revision,
          definition,
          presentation: definition.presentation ?? null,
        },
      };
    },

    async submit(orgId, payload, context) {
      const { control } = payload;
      const tenantOk = await allow(`forms:sub:${orgId}`, limits.tenantPerWindow, limits.windowMs);
      if (!tenantOk)
        throw new ValidationError("submit", "too many submissions — try again in a moment");
      if (context.ipHash) {
        const addressOk = await allow(
          `forms:sub:${orgId}:${payload.formId}:${context.ipHash}`,
          limits.addressPerWindow,
          limits.addressWindowMs,
        );
        if (!addressOk)
          throw new ValidationError("submit", "too many submissions — try again in a minute");
      }

      const current = await forms.get(orgId, payload.formId);
      if (!current || current.status === "archived")
        throw new NotFoundError("Form", payload.formId);

      // Spam signals are evaluated after the form exists (so a bogus id cannot probe) and before validation
      // (a bot should not learn which field it got wrong). A tripped signal stores the row as spam and returns
      // the same success shape — the operator filters it out; the bot learns nothing.
      const spamReason = spamSignal(control);
      const definition = await definitionForVersion(
        orgId,
        payload.formId,
        payload.formVersion,
        current,
      );

      if (spamReason) {
        const row = await submissions.insert({
          orgId,
          formId: payload.formId,
          formVersion: payload.formVersion,
          status: "spam",
          data: sanitizeAnswers(payload.answers, definition),
          meta: {
            ...payload.meta,
            spamReason,
            ipHash: context.ipHash,
            idempotencyKey: context.idempotencyKey,
          },
          clientKey: control.clientKey,
          retentionUntil: addDays(now(), 30),
        });
        return { submissionId: row.id, status: "spam" };
      }

      const validation = validateFormSubmission(definition, payload.answers);
      if (!validation.valid) {
        throw new ValidationError("answers", errorsToMessage(validation.errors));
      }

      const consents = consentAnswers(definition, validation.data);
      const firstConsent = consents[0];
      const row = await submissions.insert({
        orgId,
        formId: payload.formId,
        formVersion: payload.formVersion,
        status: "submitted",
        data: validation.data,
        meta: { ...payload.meta, ipHash: context.ipHash },
        consentAt: firstConsent?.at ? new Date(firstConsent.at) : null,
        consentVersion: firstConsent?.version ?? null,
        clientKey: control.clientKey,
        retentionUntil: addDays(now(), retentionDays),
      });

      return { submissionId: row.id, status: row.status === "spam" ? "spam" : "submitted" };
    },

    async list(orgId, filters) {
      const limit = Math.min(filters.limit ?? 50, 200);
      const rows = await submissions.list(orgId, { ...filters, limit: limit + 1 });
      const page = rows.slice(0, limit);

      // Resolve the definition each page row was validated against. One lookup per (form, revision), not per row.
      const definitions: SubmissionPage["definitions"] = {};
      const versions = new Map<string, { formId: string; version: number }>();
      for (const row of page) {
        versions.set(`${row.formId}:${row.formVersion}`, {
          formId: row.formId,
          version: row.formVersion,
        });
      }
      for (const [key, target] of versions) {
        const snapshot = await forms.resolveVersion(orgId, target.formId, target.version);
        if (!snapshot) continue;
        definitions[key] = {
          title: snapshot.definition.title,
          fields: snapshot.definition.fields.map((field) => ({
            key: field.key,
            label: labelOf(field),
            type: field.type,
          })),
        };
      }

      return {
        items: page,
        nextBefore:
          rows.length > limit ? (page[page.length - 1]?.createdAt.toISOString() ?? null) : null,
        definitions,
      };
    },

    get: (orgId, submissionId) => submissions.findById(orgId, submissionId),

    softDelete: (orgId, submissionId) => submissions.softDelete(orgId, submissionId),

    async exportCsv(orgId, formId, limit = EXPORT_ROW_CAP) {
      const form = await forms.get(orgId, formId);
      if (!form) throw new NotFoundError("Form", formId);
      const cap = Math.min(limit, EXPORT_ROW_CAP);
      // Ask for one more than the cap: exactly-cap exports must not be called truncated.
      const fetched = await submissions.exportRows(orgId, formId, cap + 1);
      const truncated = fetched.length > cap;
      const rows = truncated ? fetched.slice(0, cap) : fetched;
      const fields = form.definition.fields;
      const header = ["id", "created_at", "status", ...fields.map((field) => labelOf(field))];
      const lines = [header.map(csvCell).join(",")];
      for (const row of rows) {
        const line = [
          row.id,
          row.createdAt.toISOString(),
          row.status,
          ...fields.map((field) => formatCell(row.data[field.key])),
        ];
        lines.push(line.map(csvCell).join(","));
      }
      // A UTF-8 BOM, or Excel mis-decodes accented content on Windows (REPORTS-001 §6).
      return {
        csv: `\uFEFF${lines.join("\r\n")}`,
        truncated,
        rowCount: rows.length,
        cap,
      };
    },

    async purgeExpired(limit = 1_000) {
      return submissions.purgeExpired(now(), limit);
    },
  };
}

function spamSignal(control: { honeypot: string; elapsedMs: number }): string | null {
  if (control.honeypot.trim() !== "") return "honeypot";
  if (control.elapsedMs >= 0 && control.elapsedMs < MIN_FILL_MS) return "too_fast";
  return null;
}

/** Spam rows keep only known field keys, so a hostile payload cannot bloat the table with arbitrary data. */
function sanitizeAnswers(
  answers: Record<string, unknown>,
  definition: FormDefinition,
): Record<string, unknown> {
  const keys = new Set(definition.fields.map((field) => field.key));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (!keys.has(key)) continue;
    out[key] = typeof value === "string" ? value.slice(0, 500) : value;
  }
  return out;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => String(item)).join("; ");
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.granted === "boolean") return record.granted ? "granted" : "not granted";
    return JSON.stringify(record);
  }
  return String(value);
}

/**
 * RFC 4180 quoting, plus the two rules an export must not get wrong (RFC-REPORTS-001 §6):
 *
 * - **every cell is quoted**, so a value containing a comma, quote or newline cannot shift a column;
 * - a value beginning with a formula character (`= + - @`, tab, CR, LF) is prefixed with a **tab inside
 *   the quotes**. OWASP's warning matters here: the common `'` prefix is stripped by Excel on re-save,
 *   while the tab survives. The tab becomes part of the data for a programmatic consumer — the correct
 *   trade for a file whose destination is a spreadsheet.
 */
const FORMULA_PREFIX = /^[=+\-@\t\r\n]/;

function csvCell(value: string): string {
  const guarded = FORMULA_PREFIX.test(value) ? `\t${value}` : value;
  return `"${guarded.replace(/"/g, '""')}"`;
}
