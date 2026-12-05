import {
  CONTACT_EXPORT_STATUSES,
  CONTACT_FIELD_TYPES,
  consentAnswers,
  DEFAULT_EXPORT_STATUSES,
  DEFAULT_PARTIAL_RETENTION_DAYS,
  evaluateForm,
  exportStatusesOf,
  FORM_EXPORT_STATUSES,
  type FormDefinition,
  type FormExportColumns,
  type FormExportPreset,
  type FormExportRange,
  type FormFieldError,
  type FormFieldType,
  type FormFileAnswer,
  labelOf,
  resolveFieldLabel,
  validateFormSubmission,
  visibleAnswers,
} from "@noname/documents";
import {
  DomainError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import { csvDocument, csvValue } from "../../platform/utils/csv";
import { FormLogicError } from "./errors";
import { type FormPaymentsService, paymentAnswer } from "./payments";
import type {
  FormRateCounter,
  FormSubmissionsRepository,
  FormsService,
  SubmissionCounts,
  SubmissionDTO,
  SubmissionListFilters,
  SubmissionLogic,
  SubmissionPayment,
  SubmissionStatus,
} from "./ports";
import {
  DUPLICATE_SCAN_LIMIT,
  DUPLICATE_WINDOW_MS,
  evaluateSpam,
  type FormCaptchaVerifier,
  isDuplicateAddress,
  MIN_FILL_MS,
} from "./spam";
import { verifyCaptureToken } from "./tokens";
import type { FormUploadsService } from "./uploads";

/**
 * Submissions — the collection half of the form builder.
 *
 * `render` hands the browser the published definition (the client renders from it, and validates with the same
 * contract this service enforces). `submit` is the one choke point: rate limit → spam stack → resolve the pinned
 * form revision → validate → finalize any upload references → write the row (completing a partial in place) →
 * create a checkout when the form carries a price. Every later feature (imports, payments, partials) writes
 * through this path.
 */

export interface FormRateLimits {
  /** Submissions per tenant per window. Protects Postgres and the event bus from one tenant. */
  tenantPerWindow: number;
  /** Submissions per form per address per window. */
  addressPerWindow: number;
  windowMs: number;
  /** Address window is longer than the tenant window (per-minute, not per-second). */
  addressWindowMs: number;
  /** Partial saves per browser session per window — a save-per-keystroke client must not become a write amplifier. */
  partialPerWindow: number;
  partialWindowMs: number;
}

export const DEFAULT_FORM_RATE_LIMITS: FormRateLimits = {
  tenantPerWindow: 50,
  addressPerWindow: 10,
  windowMs: 1_000,
  addressWindowMs: 60_000,
  partialPerWindow: 40,
  partialWindowMs: 60_000,
};

/** A partial is a handful of answers: 64 KB is generous for text and cannot become a document store. */
export const PARTIAL_MAX_BYTES = 64 * 1024;

/** Re-exported: the timing floor is part of this service's contract and lives with the stack that uses it. */
export { MIN_FILL_MS };

export const DEFAULT_RETENTION_DAYS = 365;

/** The export cap (RFC-REPORTS-001 §6): above it the export fails rather than dropping a tail. */
export const EXPORT_ROW_CAP = 10_000;

export interface RenderCaptureSettings {
  /** Present only when the form opted in: the renderer prints the notice (§5.2 rule 1). */
  partial: { enabled: boolean; notice: string | null; retentionDays: number };
  /** Present only when the form turned a captcha on; the site key is public by design. */
  captcha: { provider: "turnstile" | "recaptcha"; siteKey: string | null } | null;
}

export type RenderFormResult =
  | {
      closed: false;
      form: {
        formId: string;
        version: number;
        definition: FormDefinition;
        presentation: unknown;
      };
      capture: RenderCaptureSettings;
    }
  | { closed: true; message: string | null };

export interface SubmitFormPayload {
  formId: string;
  formVersion: number;
  answers: Record<string, unknown>;
  control: { honeypot: string; elapsedMs: number; clientKey: string; captchaToken?: string };
  meta?: Record<string, unknown>;
}

export interface SubmitPaymentResult {
  provider: string | null;
  checkoutId: string | null;
  amountMinor: number;
  currency: string;
  /** Where the browser goes next. Null when the provider could not be reached; the row still exists. */
  redirectUrl: string | null;
}

export interface SubmitFormResult {
  submissionId: string;
  status: Extract<SubmissionStatus, "submitted" | "spam" | "awaiting_payment">;
  /**
   * The authoritative ending and computed values for this submission. The client shows the ending it derived while
   * the visitor typed; the server wins, and returning them is how "if they disagree, the server wins" becomes
   * observable (RFC-FORM-002 §4.1). Present even on the spam path so a bot learns nothing from a shape change.
   */
  ending: string | null;
  computed: Record<string, number>;
  /** Present only for a form with a payment field (RFC-FORM-003 §3.3). */
  payment?: SubmitPaymentResult;
  /** True when the form requires double opt-in: the visitor is not marketing-eligible until they confirm. */
  confirmationRequired?: boolean;
}

export interface SubmissionPage {
  items: SubmissionDTO[];
  /** Pass back as `before` for the next page. */
  nextBefore: string | null;
  /**
   * Row counts per lifecycle status for the form being listed (or the org, when no form is named). One grouped read,
   * not one query per badge: a count that disagrees with the list it filters is worse than no count.
   */
  counts: SubmissionCounts;
  /**
   * Field labels per form revision, for the submissions on this page, keyed `${formId}:${formVersion}`. A submission
   * is labelled with the definition it was validated against, so renaming a field later does not relabel old answers.
   */
  definitions: Record<
    string,
    { title: string; fields: { key: string; label: string; type: string }[] }
  >;
}

/**
 * What an export request selects (RFC-FORM-003 §6). Every field is optional: a named preset supplies them, an inline
 * parameter overrides one, and an empty request is the historical "everything that came back" export.
 */
export interface ExportCsvOptions {
  /** A saved preset key. An unknown key is a named refusal, never a silent fallback to "all". */
  preset?: string;
  /** `all` = every field column; `contact` = the identifying fields only. */
  columns?: FormExportColumns;
  statuses?: SubmissionStatus[];
  from?: Date;
  to?: Date;
  /** Rolling window; ignored when `from` is given. */
  lastDays?: number;
  limit?: number;
}

export interface CsvExport {
  csv: string;
  truncated: boolean;
  rowCount: number;
  cap: number;
  /** The preset applied, echoed so the route can name the file and a test can assert the resolution. */
  preset: string | null;
  columns: FormExportColumns;
}

export interface SavePartialInput {
  formId: string;
  formVersion: number;
  answers: Record<string, unknown>;
  control: { clientKey: string };
  /** The step the visitor is on, for the resume link and the drop-off report. */
  step?: number;
  meta?: Record<string, unknown>;
}

export interface PartialResult {
  submissionId: string;
  status: "partial";
  lastStep: number | null;
  savedAt: string;
}

export interface ResumeResult {
  formId: string;
  formVersion: number;
  submissionId: string;
  clientKey: string | null;
  data: Record<string, unknown>;
  lastStep: number | null;
  definition: FormDefinition | null;
}

export interface FormSubmissionsService {
  render(orgId: string, slug: string, locale?: string): Promise<RenderFormResult>;
  submit(
    orgId: string,
    payload: SubmitFormPayload,
    context: { idempotencyKey: string; ipHash?: string },
  ): Promise<SubmitFormResult>;
  /**
   * Partial capture (RFC-FORM-003 §5.2). Off unless the **published revision** turned it on: a tenant decision, not
   * a platform default, and refused with a validation error rather than silently ignored.
   */
  savePartial(orgId: string, input: SavePartialInput): Promise<PartialResult>;
  /** Cross-session resume: a signed token, the row it names, and the definition to reopen the form with. */
  resume(orgId: string, token: string): Promise<ResumeResult>;
  list(orgId: string, filters: SubmissionListFilters): Promise<SubmissionPage>;
  get(orgId: string, submissionId: string): Promise<SubmissionDTO | null>;
  softDelete(orgId: string, submissionId: string): Promise<SubmissionDTO | null>;
  /** Per-status counts for one form, for the admin's filter badges. */
  counts(orgId: string, formId?: string): Promise<SubmissionCounts>;
  /** CSV with the field labels of the submission's own form revision as headers, filtered by an export preset. */
  exportCsv(orgId: string, formId: string, options?: ExportCsvOptions): Promise<CsvExport>;
  purgeExpired(limit?: number): Promise<number>;
}

export function createFormSubmissionsService(deps: {
  forms: FormsService;
  submissions: FormSubmissionsRepository;
  counter?: FormRateCounter;
  limits?: Partial<FormRateLimits>;
  now?: () => Date;
  retentionDays?: number;
  partialRetentionDays?: number;
  /** Finalizes upload references; absent means this composition accepts no file answers. */
  uploads?: FormUploadsService;
  /** Creates the checkout for a form with a price; absent means a paid form cannot be submitted. */
  payments?: FormPaymentsService;
  /** Captcha verification (server-side); absent means a captcha-toggled form cannot verify and refuses. */
  captcha?: FormCaptchaVerifier;
}): FormSubmissionsService {
  const { forms, submissions } = deps;
  const limits = { ...DEFAULT_FORM_RATE_LIMITS, ...deps.limits };
  const now = deps.now ?? (() => new Date());
  const retentionDays = deps.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const partialRetentionDays = deps.partialRetentionDays ?? DEFAULT_PARTIAL_RETENTION_DAYS;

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

  /** The closed page (RFC-FORM-003 §5.3). `closeAfter` counts **completed** submissions, never partials. */
  /**
   * The answer a spam verdict sends.
   *
   * One helper, so the pre-validation path (honeypot/timing/captcha/heuristics) and the post-validation one
   * (duplicate) cannot drift into two different shapes. It is the ordinary success response: the ending the
   * definition derives for these answers, the computed values, and for a paid form the "awaiting payment, no
   * session" shape a submit gets when the provider is briefly unreachable. The row itself stays `status='spam'`,
   * which is the operator's filter and never the bot's signal.
   */
  function spamResponse(
    definition: FormDefinition,
    evaluation: { ending: string | null; computed: Record<string, number> },
    submissionId: string,
  ): SubmitFormResult {
    const paidFields = definition.fields.filter((field) => field.type === "payment");
    const price = paidFields.length > 0 ? (deps.payments?.priceOf(definition) ?? null) : null;
    return {
      submissionId,
      status: price ? "awaiting_payment" : "submitted",
      ending: evaluation.ending,
      computed: evaluation.computed,
      ...(price
        ? {
            payment: {
              provider: null,
              checkoutId: null,
              amountMinor: price.amountMinor,
              currency: price.currency,
              redirectUrl: null,
            },
          }
        : {}),
    };
  }

  async function closedMessage(
    orgId: string,
    form: { id: string; definition: FormDefinition },
  ): Promise<string | null> {
    const limit = form.definition.settings?.closeAfter ?? null;
    if (limit === null || limit <= 0) return null;
    const count = await submissions.countSubmitted(orgId, form.id);
    if (count < limit) return null;
    return form.definition.settings?.closedMessage ?? "This form is no longer accepting responses.";
  }

  return {
    async render(orgId, slug, locale) {
      const published = await forms.resolvePublished(orgId, slug);
      if (!published) throw new NotFoundError("Form", slug);

      const closed = await closedMessage(orgId, {
        id: published.form.id,
        definition: published.definition,
      });
      if (closed !== null) return { closed: true, message: closed };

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
      const captureSettings = published.definition.settings?.partialCapture;
      const captcha = published.definition.settings?.captcha;
      return {
        closed: false,
        form: {
          formId: published.form.id,
          version: published.form.revision,
          definition,
          presentation: definition.presentation ?? null,
        },
        capture: {
          partial: {
            enabled: captureSettings?.enabled === true,
            notice: captureSettings?.notice
              ? resolveFieldLabel(captureSettings.notice, locale)
              : null,
            retentionDays: captureSettings?.retentionDays ?? partialRetentionDays,
          },
          captcha: captcha
            ? { provider: captcha.provider, siteKey: captcha.siteKey ?? null }
            : null,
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

      const definition = await definitionForVersion(orgId, payload.formId, payload.formVersion);

      // The close rule is enforced here as well as in `render`: a browser that was loaded before the limit was
      // reached must not slip a row in after it (RFC-FORM-003 §5.3).
      const closed = await closedMessage(orgId, { id: payload.formId, definition });
      if (closed !== null) throw new ValidationError("submit", closed);

      // Transport control keys (`__hp`, `__clientKey`, …) are not answers: they ride along in the browser's form state
      // because that is where the submit action reads it from. Dropping them here is the choke point every writer
      // passes through, so an empty honeypot can never be mistaken for an unknown field and a typed one still lands
      // on the spam path below.
      const answers = stripControlKeys(payload.answers);

      // The stack is evaluated after the form exists (so a bogus id cannot probe) and before validation (a bot
      // should not learn which field it got wrong). A tripped layer stores the row as spam and returns the same
      // success shape — the operator filters it out; the bot learns nothing.
      const captchaSettings = definition.settings?.captcha;
      if (captchaSettings && !deps.captcha) {
        // A form that demands a captcha cannot be submitted where none is configured. Accepting the row would be
        // the exact "checkbox that verifies nothing" the RFC refuses.
        throw new ValidationError(
          "submit",
          "this form requires a captcha and this deployment has no verifier configured",
        );
      }
      const recent = await submissions.recentSubmitted(
        orgId,
        payload.formId,
        new Date(now().getTime() - DUPLICATE_WINDOW_MS),
        DUPLICATE_SCAN_LIMIT,
      );
      const verdict = await evaluateSpam({
        definition,
        data: answers,
        control,
        heuristicMode: definition.settings?.spamHeuristics ?? "log",
        ...(captchaSettings && deps.captcha
          ? {
              captcha: {
                token: control.captchaToken,
                verify: (token: string) =>
                  deps.captcha!.verify({
                    orgId,
                    provider: captchaSettings.provider,
                    token,
                    ...(context.ipHash === undefined ? {} : { ipHash: context.ipHash }),
                  }),
              },
            }
          : {}),
        now: now(),
      });

      if (verdict.reason) {
        const row = await submissions.insert({
          orgId,
          formId: payload.formId,
          formVersion: payload.formVersion,
          status: "spam",
          data: sanitizeAnswers(answers, definition),
          meta: {
            ...payload.meta,
            spamReason: verdict.reason,
            ...(verdict.signals.length > 0 ? { spamSignals: verdict.signals } : {}),
            ipHash: context.ipHash,
            idempotencyKey: context.idempotencyKey,
          },
          clientKey: control.clientKey,
          retentionUntil: addDays(now(), 30),
        });
        // The response must be the **same success shape** a real submission gets (RFC-FORM-003 §4). The first
        // version answered `status:"spam", ending:null` — a bot could read that off the wire and the whole stack
        // became a checklist. The row keeps `status='spam'`; the visitor (and the bot) sees what a respondent sees:
        // the ending the definition produces for these answers, the computed values, and for a paid form the same
        // "awaiting payment, no session yet" shape a submit gets when the provider is briefly unreachable.
        return spamResponse(
          definition,
          evaluateForm({ definition, data: answers, mode: "preview" }),
          row.id,
        );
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

      // Duplicate suppression runs **after** validation (RFC-FORM-003 §4): a payload that failed validation must fail
      // with the field named, and only an otherwise-valid second submission from the same address is stored as spam.
      // It is still stored and the response is the ordinary success shape — a filter, never a silent drop.
      if (isDuplicateAddress(definition, validation.data, recent)) {
        const row = await submissions.insert({
          orgId,
          formId: payload.formId,
          formVersion: payload.formVersion,
          status: "spam",
          data: sanitizeAnswers(answers, definition),
          meta: {
            ...payload.meta,
            spamReason: "duplicate",
            spamSignals: ["duplicate"],
            ipHash: context.ipHash,
            idempotencyKey: context.idempotencyKey,
          },
          clientKey: control.clientKey,
          retentionUntil: addDays(now(), 30),
        });
        // Same success shape as every other spam verdict: the row says spam, the wire says what a respondent sees.
        return spamResponse(definition, evaluation, row.id);
      }

      // Files: the browser sent ticket keys; this is where they become **references**. Nothing is accepted on the
      // client's word — size, type and single use are re-checked against the object that actually arrived.
      const data: Record<string, unknown> = { ...validation.data };
      const fileClaims = Object.fromEntries(
        Object.entries(data).filter(([key]) => {
          const field = visibleDefinition.fields.find((candidate) => candidate.key === key);
          return field?.type === "file";
        }),
      );
      if (Object.keys(fileClaims).length > 0) {
        if (!deps.uploads) {
          throw new ValidationError(
            "answers",
            "this deployment cannot accept file uploads — the file fields cannot be submitted here",
          );
        }
        const finalized: Record<string, FormFileAnswer> = await deps.uploads.finalize(orgId, {
          formId: payload.formId,
          formVersion: payload.formVersion,
          claims: fileClaims,
          definition: visibleDefinition,
        });
        for (const [key, answer] of Object.entries(finalized)) data[key] = answer;
      }

      // Money: the price is read from the frozen contract and the checkout is created by the server. The row exists
      // either way, so the operator can see the abandonment at the payment step (RFC-FORM-003 §3.3).
      //
      // The payment fields are detected from the **definition**, not from the wired service: a composition without
      // `payments` must refuse the submit, because storing a "submitted" row for a form that charges money would be
      // a free pass through a paid form (and the row would claim a payment state nobody created).
      const paymentFields = visibleDefinition.fields.filter((field) => field.type === "payment");
      if (paymentFields.length > 0 && !deps.payments) {
        throw new ServiceUnavailableError(
          "this form takes payment and this deployment has no checkout provider configured — the submission was not stored",
        );
      }
      const price = paymentFields.length > 0 ? deps.payments?.priceOf(visibleDefinition) : null;
      const pendingPayment: SubmissionPayment | null = price
        ? {
            provider: null,
            checkoutId: null,
            amountMinor: price.amountMinor,
            currency: price.currency,
            state: "awaiting_payment",
            paidAt: null,
            redirectUrl: null,
          }
        : null;
      if (pendingPayment) {
        const answer = paymentAnswer(pendingPayment);
        for (const field of paymentFields) data[field.key] = answer;
      }

      const logic: SubmissionLogic = {
        visible: evaluation.visible,
        computed: evaluation.computed,
        ending: evaluation.ending,
      };

      const consents = consentAnswers(visibleDefinition, validation.data);
      const firstConsent = consents[0];
      const status: SubmissionStatus = pendingPayment ? "awaiting_payment" : "submitted";
      // `complete` rather than `insert`: when this browser saved a partial, **the same row** is finished — the
      // RFC's rule, and the reason `insert`'s idempotent branch was not reused (it returns the partial unchanged).
      const row = await submissions.complete({
        orgId,
        formId: payload.formId,
        formVersion: payload.formVersion,
        status,
        data,
        meta: { ...payload.meta, ipHash: context.ipHash },
        logic,
        consentAt: firstConsent?.at ? new Date(firstConsent.at) : null,
        consentVersion: firstConsent?.version ?? null,
        clientKey: control.clientKey,
        retentionUntil: addDays(now(), retentionDays),
        submittedAt: now(),
        payment: pendingPayment,
      });

      // Money, from the **stored row** — not from the payload and not from the price table.
      //
      // A retried submit returns the row `complete` found, which may already be paid or awaiting a provider; driving
      // from `row.payment` is what stops a browser retry from re-attaching `awaiting_payment` to a settled row. A
      // checkout is created only when the row has none.
      let payment: SubmitPaymentResult | undefined;
      if (pendingPayment && deps.payments) {
        const stored = row.payment;
        let current: SubmissionPayment | null = stored;
        let redirectUrl: string | null = stored?.redirectUrl ?? null;
        const needsCheckout =
          !stored || (stored.checkoutId === null && stored.state === "awaiting_payment");
        if (needsCheckout && stored?.state !== "paid") {
          try {
            const created = await deps.payments.createForSubmission({
              orgId,
              formId: payload.formId,
              formVersion: payload.formVersion,
              submissionId: row.id,
              definition: visibleDefinition,
              row,
              idempotencyKey: `form:${row.id}:checkout`,
              ...(typeof definition.settings?.successRedirect === "string"
                ? { successUrl: definition.settings.successRedirect }
                : {}),
            });
            if (created) {
              const attached = await submissions.attachPayment(
                orgId,
                row.id,
                created.payment,
                "awaiting_payment",
                paymentDataPatch(
                  paymentFields.map((field) => field.key),
                  created.payment,
                ),
              );
              // `attachPayment` is conditional: a settled row is not overwritten, so the attached row (or the
              // stored one) is the truth.
              current = attached?.payment ?? created.payment;
              redirectUrl = created.redirectUrl;
            }
          } catch (cause) {
            // The row keeps the amount and an `awaiting_payment` state plus the recorded cause: the visitor can retry
            // (same client key, same row, provider idempotency) and the operator sees the stall.
            noteSwallowed("forms.submissions.checkout", cause);
          }
        }
        payment = {
          provider: current?.provider ?? null,
          checkoutId: current?.checkoutId ?? null,
          amountMinor: current?.amountMinor ?? price?.amountMinor ?? 0,
          currency: current?.currency ?? price?.currency ?? "",
          redirectUrl: current?.state === "paid" ? null : redirectUrl,
        };
      }

      return {
        submissionId: row.id,
        // A paid row re-submitted by a stale tab is still "awaiting payment" from the browser's point of view; the
        // row's own status is the authority and the client only needs to know whether to send the visitor to pay.
        status: (row.status === "spam" ? "spam" : status) as SubmitFormResult["status"],
        // The row is the record: on an idempotent replay (same client key) the stored derivation is returned, not a
        // fresh calculation over a payload that may have drifted.
        ending: row.logic?.ending ?? logic.ending,
        computed: row.logic?.computed ?? logic.computed,
        ...(payment === undefined ? {} : { payment }),
        ...(definition.settings?.doubleOptIn === true ? { confirmationRequired: true } : {}),
      };
    },

    async savePartial(orgId, input) {
      const current = await forms.get(orgId, input.formId);
      if (!current || current.status === "archived") throw new NotFoundError("Form", input.formId);
      const definition = await definitionForVersion(orgId, input.formId, input.formVersion);
      if (definition.settings?.partialCapture?.enabled !== true) {
        // Off by default is a decision, not an accident: a form that did not opt in must not store half-finished
        // answers, and saying so is better than a silent no-op the client would treat as success.
        throw new ValidationError("partial", "partial capture is off for this form");
      }
      const closed = await closedMessage(orgId, { id: input.formId, definition });
      if (closed !== null) throw new ValidationError("partial", closed);

      // A partial is a write on a public path, so it gets the same two guards as a submit: a bucket per browser
      // session (a save-per-keystroke client must not become a write amplifier) and a byte ceiling (a partial is a
      // few answers, not a document store — the RFC's data-shape rule is why bytes never travel here).
      const partialOk = await allow(
        `forms:partial:${orgId}:${input.control.clientKey}`,
        limits.partialPerWindow,
        limits.partialWindowMs,
      );
      if (!partialOk) throw new ValidationError("partial", "too many saves — slow down");

      const answers = stripControlKeys(input.answers);
      const payloadBytes = Buffer.byteLength(JSON.stringify(answers), "utf8");
      if (payloadBytes > PARTIAL_MAX_BYTES) {
        throw new ValidationError(
          "answers",
          `a partial may hold at most ${PARTIAL_MAX_BYTES} bytes of answers`,
        );
      }
      // "Type and known keys only" (§5.2 rule 3) means an unknown key is still refused: a partial is not a licence
      // to write arbitrary JSON beside the answers. `evaluateForm` in preview mode reports no errors by design, so
      // this check is explicit rather than inherited.
      const knownFields = new Set(definition.fields.map((field) => field.key));
      const unknownKeys = Object.keys(answers).filter((key) => !knownFields.has(key));
      if (unknownKeys.length > 0) {
        throw new ValidationError(
          "answers",
          unknownKeys.map((key) => `${key}: not part of this form`).join("; "),
        );
      }
      // Reduced validation (§5.2 rule 3): `required` is stripped rather than checked, so a half-filled page is never
      // reported as an invalid submission.
      const evaluation = evaluateForm({ definition, data: answers, mode: "preview" });
      const visibleSet = new Set(evaluation.visible);
      const partialDefinition: FormDefinition = {
        ...definition,
        fields: definition.fields
          .filter((field) => visibleSet.has(field.key))
          .map((field) => ({ ...field, required: undefined, requiredIf: undefined })),
      };
      const validation = validateFormSubmission(
        partialDefinition,
        visibleAnswers(answers, evaluation.visible),
      );
      if (!validation.valid) {
        throw new ValidationError("answers", errorsToMessage(validation.errors));
      }
      const row = await submissions.savePartial({
        orgId,
        formId: input.formId,
        formVersion: input.formVersion,
        status: "partial",
        data: validation.data,
        meta: {
          ...input.meta,
          // The step is presentation state the resume link reopens the form with; it is never a validation input.
          ...(input.step === undefined ? {} : { lastStep: input.step }),
          partial: true,
        },
        clientKey: input.control.clientKey,
        // The per-form window wins over the platform default: the operator who turned capture on owns how long it
        // is kept (RFC-FORM-003 §5.2 rule 4), and a setting that is stored but never read is a lie.
        retentionUntil: addDays(
          now(),
          definition.settings?.partialCapture?.retentionDays ?? partialRetentionDays,
        ),
      });
      const lastStep =
        typeof row.meta.lastStep === "number" ? row.meta.lastStep : (input.step ?? null);
      return {
        submissionId: row.id,
        status: "partial",
        lastStep,
        savedAt: row.createdAt.toISOString(),
      };
    },

    async resume(orgId, token) {
      const payload = verifyCaptureToken(token, "resume", now());
      if (!payload) throw new ValidationError("token", "this resume link is invalid or expired");
      if (payload.orgId !== orgId) throw new NotFoundError("Submission", payload.submissionId);
      const row = await submissions.findById(orgId, payload.submissionId);
      if (row?.status !== "partial") throw new NotFoundError("Submission", payload.submissionId);
      const definition = await forms.resolveVersion(orgId, row.formId, row.formVersion);
      const lastStep = typeof row.meta.lastStep === "number" ? row.meta.lastStep : null;
      return {
        formId: row.formId,
        formVersion: row.formVersion,
        submissionId: row.id,
        clientKey: row.clientKey,
        data: row.data,
        lastStep,
        definition: definition?.definition ?? null,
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
        // Counts are always for the whole form, never for the filtered page: a badge that counted "this page" would
        // read 50 no matter how many rows exist, which is the number the operator is trying to see past.
        counts: await submissions.countByStatus(orgId, filters.formId),
        definitions,
      };
    },

    get: (orgId, submissionId) => submissions.findById(orgId, submissionId),

    counts: (orgId, formId) => submissions.countByStatus(orgId, formId),

    async softDelete(orgId, submissionId) {
      const deleted = await submissions.softDelete(orgId, submissionId);
      // The row is a tombstone from here on; its files are personal data with no row left to own them, so they go
      // with the delete (a mistaken delete can be re-uploaded, a leaked file cannot be un-leaked).
      if (deleted && deps.uploads) {
        await deps.uploads.purgeForSubmission(orgId, deleted.data);
      }
      return deleted;
    },

    async exportCsv(orgId, formId, options = {}) {
      const form = await forms.get(orgId, formId);
      if (!form) throw new NotFoundError("Form", formId);

      // The preset is resolved from the **live row**, not the frozen revision: presets are operations config, so a
      // saved export applies the moment it is saved (and never requires a republish).
      const presets = await forms.readExportPresets(orgId, formId);
      const preset: FormExportPreset | undefined = options.preset
        ? presets.find((candidate) => candidate.key === options.preset)
        : undefined;
      if (options.preset && !preset) {
        throw new ValidationError(
          "preset",
          presets.length === 0
            ? `this form has no saved export preset named '${options.preset}'`
            : `unknown export preset '${options.preset}' — available: ${presets.map((entry) => entry.key).join(", ")}`,
        );
      }

      const columns: FormExportColumns = options.columns ?? preset?.columns ?? "all";
      // One resolver for the status set: an empty list can never mean "every row" (that is how a contacts export
      // leaked partials and spam). `exportStatusesOf` returns the completed set when the preset names none.
      const requested = options.statuses ?? exportStatusesOf(preset ?? null);
      const statuses: SubmissionStatus[] =
        requested.length > 0 ? requested : [...DEFAULT_EXPORT_STATUSES];
      const exportable = new Set<string>(FORM_EXPORT_STATUSES);
      const unsupported = statuses.filter((status) => !exportable.has(status));
      if (unsupported.length > 0) {
        // `deleted` is a tombstone, not an export status: refusing it by name beats exporting nothing quietly.
        throw new ValidationError(
          "statuses",
          `'${unsupported[0]}' is not an exportable status — use submitted, partial, spam, awaiting_payment or paid`,
        );
      }
      // A hand-built URL must not reach a contact list with half-finished or junk rows: the preset rule is a property
      // of the *selection*, not of the saved document (RFC-FORM-003 §5.2 rule 5).
      if (columns === "contact") {
        const contactSafe = new Set<string>(CONTACT_EXPORT_STATUSES);
        const exposed = statuses.filter((status) => !contactSafe.has(status));
        if (exposed.length > 0) {
          throw new ValidationError(
            "statuses",
            `a contact export cannot include '${exposed[0]}' rows — partials and spam never enter a contact list`,
          );
        }
      }

      const dateWindow = resolveExportWindow(preset?.range, options, now());
      const cap = Math.min(options.limit ?? EXPORT_ROW_CAP, EXPORT_ROW_CAP);
      // The filter is in the query: filtering after the read would report "not truncated" while dropping rows the
      // operator asked for, which is the export defect the cap rules exist to prevent.
      const fetched = await submissions.exportRows(orgId, formId, cap + 1, {
        statuses,
        ...(dateWindow.from ? { from: dateWindow.from } : {}),
        ...(dateWindow.to ? { to: dateWindow.to } : {}),
      });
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
      // `contact` keeps the envelope and the identifying columns and drops everything that is not a way to reach a
      // person: computed values and the ending are form analysis, not contact data.
      const fieldColumns =
        columns === "contact"
          ? columnSet.fields.filter((column) => CONTACT_FIELD_TYPES.includes(column.type))
          : columnSet.fields;

      // `form_version` is appended, not inserted: an export is a file other tools key on by position, so a new
      // column may never shift the ones that already existed.
      const header = [
        "id",
        "created_at",
        "status",
        ...fieldColumns.map((column) => column.label),
        ...(columns === "all" ? ["Ending"] : []),
        ...(columns === "all"
          ? columnSet.computed.map((column) => `Computed: ${column.label}`)
          : []),
        "form_version",
      ];
      const body = rows.map((row) => [
        row.id,
        row.createdAt.toISOString(),
        row.status,
        ...fieldColumns.map((column) => csvValue(row.data[column.key])),
        ...(columns === "all" ? [csvValue(row.logic?.ending ?? "")] : []),
        ...(columns === "all"
          ? columnSet.computed.map((column) => csvValue(row.logic?.computed[column.key]))
          : []),
        String(row.formVersion),
      ]);
      return {
        csv: csvDocument([header, ...body]),
        truncated,
        rowCount: rows.length,
        cap,
        preset: preset?.key ?? null,
        columns,
      };
    },

    async purgeExpired(limit = 1_000) {
      // A file may not outlive the row that holds it (RFC-FORM-003 §3.2 rule 6, §5.2 rule 4, acceptance 8). The
      // rows are read first so their objects can be deleted, then the rows go: a row deleted before its bytes are
      // unreachable is a leaked file.
      if (deps.uploads) {
        const expiring = await submissions.listExpired(now(), limit);
        for (const row of expiring) {
          await deps.uploads.purgeForSubmission(row.orgId, row.data);
        }
      }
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

/** The payment reference as stored, one per payment field (a form may carry more than one price line). */
function paymentDataPatch(
  fieldKeys: string[],
  payment: SubmissionPayment,
): Record<string, unknown> {
  const answer = paymentAnswer(payment);
  return Object.fromEntries(fieldKeys.map((key) => [key, answer]));
}

/**
 * The columns an export needs: the union of the field sets of every version present (in first-appearance order,
 * labelled by the version that introduced the field), plus the union of computed keys. A form with no rows exports
 * its current shape, so an empty export is still a header an operator recognises.
 *
 * `type` travels with each field column because the `contact` preset is defined by type, not by name: a form whose
 * identifying field is `work_email` must select the same column as one whose field is `email`.
 */
function exportColumns(
  current: FormDefinition,
  versions: FormDefinition[],
): {
  fields: { key: string; label: string; type: FormFieldType }[];
  computed: { key: string; label: string }[];
} {
  const fields: { key: string; label: string; type: FormFieldType }[] = [];
  const computed: { key: string; label: string }[] = [];
  const seenFields = new Set<string>();
  const seenComputed = new Set<string>();
  for (const definition of versions.length > 0 ? versions : [current]) {
    for (const field of definition.fields) {
      if (seenFields.has(field.key)) continue;
      seenFields.add(field.key);
      fields.push({ key: field.key, label: labelOf(field), type: field.type });
    }
    for (const entry of definition.computed ?? []) {
      if (seenComputed.has(entry.key)) continue;
      seenComputed.add(entry.key);
      computed.push({ key: entry.key, label: labelOf(entry) });
    }
  }
  return { fields, computed };
}

/**
 * The date window an export applies: an inline `from`/`to` wins over the preset's, and `lastDays` only fills a
 * `from` that is not otherwise set (so "the preset's last 30 days, but ending now" is expressible and a preset's
 * absolute `to` still bounds it). `to` is exclusive — a half-open window cannot double-count a boundary row.
 */
function resolveExportWindow(
  range: FormExportRange | undefined,
  options: ExportCsvOptions,
  now: Date,
): { from?: Date; to?: Date } {
  const from = options.from ?? (range?.from ? new Date(range.from) : undefined) ?? undefined;
  const to = options.to ?? (range?.to ? new Date(range.to) : undefined) ?? undefined;
  const lastDays = options.lastDays ?? range?.lastDays;
  if (from === undefined && lastDays !== undefined) {
    return {
      from: new Date(now.getTime() - lastDays * 86_400_000),
      ...(to === undefined ? {} : { to }),
    };
  }
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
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
