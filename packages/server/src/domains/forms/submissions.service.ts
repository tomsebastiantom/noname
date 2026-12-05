import {
  consentAnswers,
  evaluateForm,
  type FormDefinition,
  type FormFieldError,
  labelOf,
  resolveFieldLabel,
  validateFormSubmission,
  visibleAnswers,
} from "@noname/documents";
import { DomainError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import { csvDocument, csvValue } from "../../platform/utils/csv";
import { FormLogicError } from "./errors";
import type {
  FormSubmissionsRepository,
  FormsService,
  SubmissionDTO,
  SubmissionListFilters,
  SubmissionLogic,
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
  /**
   * The authoritative ending and computed values for this submission. The client shows the ending it derived while
   * the visitor typed; the server wins, and returning them is how "if they disagree, the server wins" becomes
   * observable (RFC-FORM-002 §4.1). Present even on the spam path so a bot learns nothing from a shape change.
   */
  ending: string | null;
  computed: Record<string, number>;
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
    } catch (cause) {
      noteSwallowed("forms.submissions.service", cause);
      // Fail open: a rate limiter that fails closed turns a cache outage into a form outage.
      return true;
    }
  }

  async function definitionForVersion(
    orgId: string,
    formId: string,
    formVersion: number,
  ): Promise<FormDefinition> {
    const snapshot = await forms.resolveVersion(orgId, formId, formVersion);
    // No live-row fallback, even for the current revision: the row may have been edited since it was published, so
    // validating against it would judge the answers by a contract the respondent never saw. The frozen revision is
    // the only honest source, and when it is missing the client is told to reload.
    if (snapshot) return snapshot.definition;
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
      // `published.definition` is the frozen contract of the published revision — the same revision `version` stamps
      // and the same one `submit` validates against, so a draft edit cannot be shown to a respondent and then
      // rejected by the pinned validation. Labels (fields, steps, endings, computed values) are resolved here, once:
      // the renderer never has to know which locale it is serving.
      //
      // `presentation` is the **only** part that may change without a new version (RFC-FORM-001 §13.3). Everything
      // else a visitor sees — including `settings.successMessage`, `successRedirect` and `closeAfter`, which reach
      // them after the submit — comes from the snapshot, so editing those settings on a published form also needs a
      // republish before respondents see them.
      const definition: FormDefinition = {
        ...published.definition,
        // `presentation` is the one part that may change without a version bump (RFC-FORM-001 §13.3), so it comes
        // from the live row; everything a submission is validated against comes from the snapshot.
        presentation: published.form.definition.presentation,
        fields: published.definition.fields.map((field) => ({
          ...field,
          label: resolveFieldLabel(field.label, locale),
        })),
        steps: published.definition.steps?.map((step) => ({
          ...step,
          title: resolveFieldLabel(step.title, locale),
        })),
        endings: published.definition.endings?.map((ending) => ({
          ...ending,
          title: resolveFieldLabel(ending.title, locale),
          ...(ending.body === undefined ? {} : { body: resolveFieldLabel(ending.body, locale) }),
        })),
        computed: published.definition.computed?.map((entry) => ({
          ...entry,
          label: resolveFieldLabel(entry.label, locale),
        })),
        // The fixtures are authoring material (sample answers), never part of what a stranger's browser receives.
        logicTests: undefined,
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
      const definition = await definitionForVersion(orgId, payload.formId, payload.formVersion);

      // Transport control keys (`__hp`, `__clientKey`, …) are not answers: they ride along in the browser's form state
      // because that is where the submit action reads it from. Dropping them here is the choke point every writer
      // passes through, so an empty honeypot can never be mistaken for an unknown field and a typed one still lands
      // on the spam path below.
      const answers = stripControlKeys(payload.answers);

      if (spamReason) {
        const row = await submissions.insert({
          orgId,
          formId: payload.formId,
          formVersion: payload.formVersion,
          status: "spam",
          data: sanitizeAnswers(answers, definition),
          meta: {
            ...payload.meta,
            spamReason,
            ipHash: context.ipHash,
            idempotencyKey: context.idempotencyKey,
          },
          clientKey: control.clientKey,
          retentionUntil: addDays(now(), 30),
        });
        return {
          submissionId: row.id,
          status: "spam",
          ending: null,
          computed: {},
        };
      }

      // Visibility is re-derived from the submitted data — never echoed by the client. This is the authority:
      // an answer to a field the server's own derivation says was not on screen is rejected (or dropped by the
      // form's recorded policy), and `required` is enforced only for fields that were on screen.
      const evaluation = evaluateForm({ definition, data: answers, mode: "validate" });
      const hiddenAnswers = evaluation.errors
        .filter((error) => error.code === "hidden_field_answered")
        .map((error) => error.field);
      if (hiddenAnswers.length > 0) {
        throw FormLogicError.hiddenFieldAnswered(hiddenAnswers);
      }
      // Everything else the derivation refuses — a missing answer to a visible required field, or an answer to a
      // question that is not part of this version — is an ordinary validation failure with the field named.
      const blocking = evaluation.errors.filter(
        (error) => error.code === "required" || error.code === "unknown_field",
      );
      if (blocking.length > 0) {
        throw new ValidationError("answers", errorsToMessage(blocking));
      }
      if (evaluation.errors.length > 0) {
        throw new ValidationError("answers", errorsToMessage(evaluation.errors));
      }

      // The field-value half runs against the *visible* definition and the *visible* answers, so it can never
      // resurrect a hidden field's required rule or accept a value for one.
      const visibleSet = new Set(evaluation.visible);
      const visibleDefinition: FormDefinition = {
        ...definition,
        fields: definition.fields.filter((field) => visibleSet.has(field.key)),
      };
      const visibleOnly = visibleAnswers(answers, evaluation.visible);
      const validation = validateFormSubmission(visibleDefinition, visibleOnly);
      if (!validation.valid) {
        throw new ValidationError("answers", errorsToMessage(validation.errors));
      }

      const logic: SubmissionLogic = {
        visible: evaluation.visible,
        computed: evaluation.computed,
        ending: evaluation.ending,
      };

      const consents = consentAnswers(visibleDefinition, validation.data);
      const firstConsent = consents[0];
      const row = await submissions.insert({
        orgId,
        formId: payload.formId,
        formVersion: payload.formVersion,
        status: "submitted",
        data: validation.data,
        meta: { ...payload.meta, ipHash: context.ipHash },
        logic,
        consentAt: firstConsent?.at ? new Date(firstConsent.at) : null,
        consentVersion: firstConsent?.version ?? null,
        clientKey: control.clientKey,
        retentionUntil: addDays(now(), retentionDays),
      });

      return {
        submissionId: row.id,
        status: row.status === "spam" ? "spam" : "submitted",
        // The row is the record: on an idempotent replay (same client key) the stored derivation is returned, not a
        // fresh calculation over a payload that may have drifted.
        ending: row.logic?.ending ?? logic.ending,
        computed: row.logic?.computed ?? logic.computed,
      };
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

      // Every row is exported against the contract it was validated against, not the form's current one: a field
      // added after a response must not relabel the earlier answers, and a removed one must not vanish from the
      // export (RFC-FORM-001 acceptance 8, RFC-FORM-002 acceptance 6).
      //
      // A missing snapshot is **refused**, not papered over with the current definition: a file whose older rows
      // were silently labelled with a contract they were never validated against is worse than an error (the same
      // rule the export cap follows).
      const definitions = new Map<number, FormDefinition>();
      for (const row of rows) {
        if (definitions.has(row.formVersion)) continue;
        const snapshot = await forms.resolveVersion(orgId, formId, row.formVersion);
        if (!snapshot) {
          throw new DomainError(
            `submission ${row.id} was validated against form revision ${row.formVersion}, which has no frozen contract — the export would mislabel it`,
            "FORM_VERSION_UNRESOLVED",
            409,
            { formId, revision: row.formVersion, submissionId: row.id },
          );
        }
        definitions.set(row.formVersion, snapshot.definition);
      }
      const columnSet = exportColumns(form.definition, [...definitions.values()]);

      // `form_version` is appended, not inserted: an export is a file other tools key on by position, so a new
      // column may never shift the ones that already existed.
      const header = [
        "id",
        "created_at",
        "status",
        ...columnSet.fields.map((column) => column.label),
        "Ending",
        ...columnSet.computed.map((column) => `Computed: ${column.label}`),
        "form_version",
      ];
      const body = rows.map((row) => [
        row.id,
        row.createdAt.toISOString(),
        row.status,
        ...columnSet.fields.map((column) => csvValue(row.data[column.key])),
        csvValue(row.logic?.ending ?? ""),
        ...columnSet.computed.map((column) => csvValue(row.logic?.computed[column.key])),
        String(row.formVersion),
      ]);
      return {
        csv: csvDocument([header, ...body]),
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

/** Control keys the form state carries next to the answers. They are never answers and never stored. */
function stripControlKeys(answers: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (key.startsWith("__")) continue;
    out[key] = value;
  }
  return out;
}

/**
 * The columns an export needs: the union of the field sets of every version present (in first-appearance order,
 * labelled by the version that introduced the field), plus the union of computed keys. A form with no rows exports
 * its current shape, so an empty export is still a header an operator recognises.
 */
function exportColumns(
  current: FormDefinition,
  versions: FormDefinition[],
): {
  fields: { key: string; label: string }[];
  computed: { key: string; label: string }[];
} {
  const fields: { key: string; label: string }[] = [];
  const computed: { key: string; label: string }[] = [];
  const seenFields = new Set<string>();
  const seenComputed = new Set<string>();
  for (const definition of versions.length > 0 ? versions : [current]) {
    for (const field of definition.fields) {
      if (seenFields.has(field.key)) continue;
      seenFields.add(field.key);
      fields.push({ key: field.key, label: labelOf(field) });
    }
    for (const entry of definition.computed ?? []) {
      if (seenComputed.has(entry.key)) continue;
      seenComputed.add(entry.key);
      computed.push({ key: entry.key, label: labelOf(entry) });
    }
  }
  return { fields, computed };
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
