import {
  BULK_SUBMISSION_MAX,
  type CursorPage,
  normalizeSubmissionTag,
  SUBMISSION_TAGS_MAX,
} from "@noname/contracts";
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
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../kernel/http/pagination";
import { noteSwallowed } from "../../platform/swallowed";
import { csvDocument, csvValue } from "../../platform/utils/csv";
import { FormLogicError } from "./errors";
import {
  formAccessClaims,
  formAccessFingerprint,
  formAccessSatisfied,
  verifyFormPassword,
} from "./password";
import { type FormPaymentsService, paymentAnswer } from "./payments";
import type {
  BulkRefusalOptions,
  FormRateCounter,
  FormSubmissionAuditSink,
  FormSubmissionsRepository,
  FormsService,
  PublishedForm,
  SubmissionBulkAction,
  SubmissionBulkInput,
  SubmissionBulkOutcome,
  SubmissionCounts,
  SubmissionCursorPosition,
  SubmissionDTO,
  SubmissionListFilters,
  SubmissionListPageRequest,
  SubmissionLogic,
  SubmissionPayment,
  SubmissionStatus,
} from "./ports";
import { SEARCH_TERM_MAX, SEARCH_TERMS_MAX, searchTerms } from "./search";
import { redactDefinition } from "./service";
import {
  DUPLICATE_SCAN_LIMIT,
  DUPLICATE_WINDOW_MS,
  evaluateSpam,
  type FormCaptchaVerifier,
  isDuplicateAddress,
  MIN_FILL_MS,
} from "./spam";
import { requireTags, tagsOverflow } from "./tags";
import { signFormAccessToken, verifyCaptureToken } from "./tokens";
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
  /**
   * Password attempts per form per address per window (RFC-FORM-003 §5.3).
   *
   * A scrypt digest makes an *offline* attack expensive; it does nothing about an online guess against a public
   * route. Ten attempts per five minutes is generous for a human who mistyped and useless for a dictionary.
   */
  passwordPerWindow: number;
  passwordWindowMs: number;
}

export const DEFAULT_FORM_RATE_LIMITS: FormRateLimits = {
  tenantPerWindow: 50,
  addressPerWindow: 10,
  windowMs: 1_000,
  addressWindowMs: 60_000,
  partialPerWindow: 40,
  partialWindowMs: 60_000,
  passwordPerWindow: 10,
  passwordWindowMs: 5 * 60_000,
};

/** A partial is a handful of answers: 64 KB is generous for text and cannot become a document store. */
export const PARTIAL_MAX_BYTES = 64 * 1024;

/** Re-exported: the timing floor is part of this service's contract and lives with the stack that uses it. */
export { MIN_FILL_MS };

export const DEFAULT_RETENTION_DAYS = 365;

/**
 * The closed page a form with **no** configured `closedMessage` shows (RFC-FORM-003 §5.3).
 *
 * Two defaults, not one: "the operator paused this form" and "this form reached its response cap" are different
 * facts, and a visitor (or a support call) should not have to guess which one they are looking at.
 */
export const DEFAULT_CLOSED_MESSAGE = "This form is no longer accepting responses.";
export const DEFAULT_ARCHIVED_MESSAGE = "This form has been closed.";
/**
 * What a gated form's page says before the password is given (RFC-FORM-003 §5.3).
 *
 * Deliberately says nothing about the form: a gated link may be forwarded, and the point of the gate is that a
 * stranger holding it learns only that a password is required.
 */
export const DEFAULT_PASSWORD_MESSAGE =
  "This form is password-protected. Enter the password to continue.";

/** The stored gate's type, named once so the three helpers that carry it agree. */
export type FormPasswordGateSecret = NonNullable<
  NonNullable<FormDefinition["settings"]>["password"]
>;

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
  | {
      closed: true;
      message: string | null;
      /**
       * §5.3's three answers that are not "here is the form": the cap/date rule (`closeAfter`), the operator's manual
       * pause (`archived`) and the password gate (`password`). The page is the same shape and the visitor sees the
       * operator's message either way; naming the reason is what stops "archived" from being answered as a 404, lets
       * the surface render a password form instead of a sentence, and lets the walk tell them apart.
       */
      reason: "closeAfter" | "archived" | "password";
    };

/** One successful unlock: the token the capability calls carry, and when it stops working. */
export interface FormAccessGrant {
  accessToken: string;
  expiresAt: string;
}

export interface SubmitFormPayload {
  formId: string;
  formVersion: number;
  answers: Record<string, unknown>;
  control: { honeypot: string; elapsedMs: number; clientKey: string; captchaToken?: string };
  meta?: Record<string, unknown>;
  /** The password gate's access token (§5.3). Absent for an ungated form, refused when the form is gated. */
  access?: string;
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

/** The submissions list's cursor binding; HTTP and service share these declarations. */
export const FORM_SUBMISSION_LIST_CURSOR_KIND = "forms.submissions";
export const FORM_SUBMISSION_LIST_SORT = "createdAt:desc,id:desc";

/** Canonical binding of the submissions filters (never `limit` or the cursor itself). */
export function formSubmissionListFingerprint(filters: SubmissionListFilters): string {
  const q = filters.q === undefined ? null : normalizeSearch(filters.q);
  const tag = filters.tag === undefined ? null : requireListTag(filters.tag);
  return pageCursorFingerprint({
    filters: {
      formId: filters.formId ?? null,
      status: filters.status ?? null,
      q,
      tag,
      after: filters.after?.toISOString() ?? null,
      before: filters.before?.toISOString() ?? null,
    },
    sort: FORM_SUBMISSION_LIST_SORT,
  });
}

let processSubmissionCursorCodec: CursorCodec | null = null;

/** The deployment codec for submission cursors; memoised so encode and decode use the same key set. */
export function formSubmissionCursorCodec(): CursorCodec {
  if (!processSubmissionCursorCodec) processSubmissionCursorCodec = cursorCodecFromEnv();
  return processSubmissionCursorCodec;
}

const SUBMISSION_CURSOR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const SUBMISSION_CURSOR_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate the decoded position tuple. The codec authenticates but treats positions as opaque primitives;
 * this collection owns the meaning `[createdAtLiteral, id]` and refuses anything else as malformed.
 */
export function assertFormSubmissionCursorPosition(
  raw: readonly unknown[],
): SubmissionCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !SUBMISSION_CURSOR_TIMESTAMP_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !SUBMISSION_CURSOR_UUID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export interface SubmissionPage extends CursorPage<SubmissionDTO> {
  /**
   * Row counts per lifecycle status for the form being listed (or the org, when no form is named). One grouped read,
   * not one query per badge: a count that disagrees with the list it filters is worse than no count.
   */
  counts: SubmissionCounts;
  /**
   * The form's retention posture (RFC-FORM-003 §6): live/archived rows, the oldest live row, when the sweep starts,
   * and the window the form declared. It travels with the page because the panel that shows it is the page.
   */
  retention: {
    rows: number;
    archived: number;
    oldestAt: string | null;
    nextPurgeAt: string | null;
    retentionDays: number | null;
  };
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
  /** The password gate's access token (§5.3): a gated form accepts no half-finished write without it either. */
  access?: string;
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
  /**
   * The public render. `accessToken` is the password gate's proof (§5.3): a gated form without one answers the gate
   * page and **never** the definition, its fields or its settings.
   */
  render(
    orgId: string,
    slug: string,
    locale?: string,
    accessToken?: string,
  ): Promise<RenderFormResult>;
  /** Exchanges the password for a short-lived signed access token. Throttled per form per address. */
  unlockWithPassword(
    orgId: string,
    slug: string,
    password: string,
    context?: { ipHash?: string },
  ): Promise<FormAccessGrant>;
  /**
   * Re-declares an existing access token (the browser's cookie) so a reload inside the TTL does not re-prompt.
   * Returns null when the token is not valid for this form — the caller then asks for the password.
   */
  resumeAccess(orgId: string, slug: string, token: string): Promise<FormAccessGrant | null>;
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
  /**
   * One cursor page of submissions, newest first (`createdAt DESC, id DESC`). `filters` are the operator's
   * filters; `page.position` is the decoded keyset position, never raw ciphertext.
   */
  list(
    orgId: string,
    filters: SubmissionListFilters,
    page: SubmissionListPageRequest,
  ): Promise<SubmissionPage>;
  get(orgId: string, submissionId: string): Promise<SubmissionDTO | null>;
  /**
   * The permanent delete (RFC-FORM-003 §6): the row **and** the objects its answers reference, gone now. Distinct from
   * `archive`, which is the tombstone that keeps its bytes until the retention window closes — "delete" means delete,
   * and that is what the single-row `DELETE` and the bulk `delete` action both run.
   *
   * A paid or awaiting-payment row is **settled money** and is refused unless `force` (the single-row `?force=true`,
   * the bulk `force: true`): removing it is a settlement decision, and the forced call records the amount and the
   * currency in the audit trail.
   */
  remove(
    orgId: string,
    submissionId: string,
    options?: {
      force?: boolean;
      /**
       * Who deleted it. The trail names a person, exactly as the bulk action's per-row rows do — a delete that cannot
       * say who asked for it is not evidence.
       */
      actor?: { actorType: "user" | "service"; actorId?: string };
    },
  ): Promise<SubmissionDTO | null>;
  /**
   * Bulk spam/archive/delete/tag/untag over an explicit selection (RFC-FORM-003 §6). One route, **per-id
   * authorization** (each row must belong to this org *and* the form in the path), a bounded batch, and one audit row
   * per changed submission. Returns per-id outcomes so a partial batch is never silent.
   */
  bulk(
    orgId: string,
    formId: string,
    input: SubmissionBulkInput,
    actor: { actorType: "user" | "service"; actorId?: string },
  ): Promise<SubmissionBulkOutcome>;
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
  /**
   * Where a bulk operation records **one audit row per changed submission**. Absent means the operation still
   * happens and the outcome reports `audited: 0` — an unwired sink is visible in the response, never a silent "the
   * trail says we did it" (the composition supplies `evidence.service.audit`).
   */
  audit?: FormSubmissionAuditSink;
  /**
   * The shared opaque-cursor codec. Composition may inject it; tests inject a fixed key. Absent, the process
   * resolves `cursorCodecFromEnv()` lazily on the first page that actually has a next cursor.
   */
  cursorCodec?: CursorCodec;
}): FormSubmissionsService {
  const { forms, submissions } = deps;
  const limits = { ...DEFAULT_FORM_RATE_LIMITS, ...deps.limits };
  const now = deps.now ?? (() => new Date());
  const retentionDays = deps.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const partialRetentionDays = deps.partialRetentionDays ?? DEFAULT_PARTIAL_RETENTION_DAYS;
  const resolveCursorCodec = () => deps.cursorCodec ?? formSubmissionCursorCodec();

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

  /**
   * Is this form gated **now**?
   *
   * The password is a close condition of the *form* (RFC-FORM-003 §5.3), not a property of one frozen revision — so a
   * tab that was opened at the pre-gate revision `r1` and submits after `r2` published the gate must still prove the
   * password. Checking only the client-named revision was a **bypass**: publish a gated `r2`, keep a tab at `r1`, send
   * `formVersion: 1`, and `definitionForVersion` hands back a contract with no `password` in its settings.
   *
   * The live row's `revision` is the published revision (`publish` writes it before flipping the status), so the gate
   * is read from that snapshot — never from the live draft, which may carry a password the operator has not published
   * and would otherwise gate a form the operator has not gated. A form that has never been published has no public
   * submit path anyway (the render answers 409), so there is nothing to gate.
   *
   * One extra document read per write, on the authenticated-free path: it is the same read `render` already does, and
   * a bypass is not a cost to trade against a lookup.
   */
  async function publishedGate(
    orgId: string,
    form: { id: string; revision: number },
  ): Promise<FormPasswordGateSecret | undefined> {
    if (form.revision < 1) return undefined;
    const snapshot = await forms.resolveVersion(orgId, form.id, form.revision);
    return snapshot?.definition.settings?.password;
  }

  /**
   * Does this request pass the form's password gate (RFC-FORM-003 §5.3)?
   *
   * `true` when neither the revision the answers were validated against nor the **current published revision** is
   * gated, or when the token is a valid claim for this org and this form. Either gate is enough to require the token:
   * a stale tab must not be a way around a password the operator has since published.
   *
   * A stored secret that cannot be verified answers "no" (the verifier is fail-closed): presence of the setting is the
   * gate, and verification is the only thing that opens it — so a corrupted row locks the form rather than publishing
   * it.
   */
  function accessAllowed(
    definition: FormDefinition,
    published: FormPasswordGateSecret | undefined,
    token: string | undefined,
    orgId: string,
    formId: string,
  ): boolean {
    const gate = definition.settings?.password ?? published;
    return formAccessSatisfied(gate, token, { orgId, formId, now: now() });
  }

  /**
   * The gate's page: the closed shape with `reason: "password"`, so the client renders a password form where the
   * definition would have been. It carries no title, no field and no setting — a stranger holding a forwarded link
   * learns only that a password is required.
   */
  function passwordPage(): Extract<RenderFormResult, { closed: true }> {
    return { closed: true, reason: "password", message: DEFAULT_PASSWORD_MESSAGE };
  }

  /**
   * Resolve the form a password attempt names, with the revision a visitor would actually be served: the frozen
   * snapshot's settings decide the gate, exactly as they decide the closed page. The live row is the fallback for a
   * form that has no published revision yet (the gate would then be unreachable anyway — a draft is 409).
   */
  async function gatedForm(
    orgId: string,
    slug: string,
  ): Promise<{ formId: string; secret: FormPasswordGateSecret }> {
    const row = await forms.getBySlugOrId(orgId, slug);
    if (!row) throw new NotFoundError("Form", slug);
    const snapshot =
      row.revision >= 1 ? await forms.resolveVersion(orgId, row.id, row.revision) : null;
    const definition = snapshot?.definition ?? row.definition;
    const secret = definition.settings?.password;
    if (!secret) {
      // Not "forbidden": the form is open, and telling the caller beats a client that shows a password box forever.
      throw new ValidationError("password", "this form is not password-protected");
    }
    return { formId: row.id, secret };
  }

  /**
   * The closed page (RFC-FORM-003 §5.3), one rule for the two operator-facing conditions:
   *
   * - **the date/time window** (`closeAt`): once the instant passes, the form is closed. No query is needed; the
   *   check is a comparison against the clock, which is why it is first.
   * - **the response cap** (`closeAfter`): counts **completed** submissions, never partials.
   *
   * Both answer with the operator's `closedMessage` and the same reason, because §5.3 gives them the same behaviour
   * ("closed page with a custom message"). `archived` is a different answer (the manual pause) and is not here.
   */
  async function closedPage(
    orgId: string,
    form: { id: string; definition: FormDefinition },
  ): Promise<Extract<RenderFormResult, { closed: true }> | null> {
    const settings = form.definition.settings;
    const closeAt = settings?.closeAt ?? null;
    if (closeAt !== null) {
      const at = Date.parse(closeAt);
      // A stored value the authoring gate would have refused is ignored rather than treated as "closed now": one bad
      // row must not take a form offline silently.
      if (!Number.isNaN(at) && now().getTime() >= at) {
        return {
          closed: true,
          reason: "closeAfter",
          message: settings?.closedMessage ?? DEFAULT_CLOSED_MESSAGE,
        };
      }
    }
    const limit = settings?.closeAfter ?? null;
    if (limit === null || limit <= 0) return null;
    const count = await submissions.countSubmitted(orgId, form.id);
    if (count < limit) return null;
    return {
      closed: true,
      reason: "closeAfter",
      message: settings?.closedMessage ?? DEFAULT_CLOSED_MESSAGE,
    };
  }

  /**
   * The manual pause (RFC-FORM-003 §5.3): an archived form still exists and keeps its submissions, so its public
   * URL must render the operator's closed page — the "410-style" answer, not a 404 that reads as "there was never a
   * form here". The message comes from the **published revision** when one exists (the frozen contract the visitor
   * would have seen), else from the live row (a form archived before it was ever published).
   */
  async function archivedPage(
    orgId: string,
    form: { id: string; revision: number; definition: FormDefinition },
  ): Promise<Extract<RenderFormResult, { closed: true }>> {
    let settings = form.definition.settings;
    if (form.revision >= 1) {
      const frozen = await forms.resolveVersion(orgId, form.id, form.revision);
      // A missing snapshot is not an error here: the form is closed either way, and falling back to the live row's
      // message is better than a 404 for a form the operator deliberately paused.
      if (frozen) settings = frozen.definition.settings ?? settings;
    }
    return {
      closed: true,
      reason: "archived",
      message: settings?.closedMessage ?? DEFAULT_ARCHIVED_MESSAGE,
    };
  }

  /**
   * The public entry point's resolution, in the order the three answers matter.
   *
   * It used to be one call to `resolvePublished`, which only knows about `published` rows — so an archived form was
   * indistinguishable from a slug that never existed, and a never-published draft was a 404 instead of a conflict.
   * §5.3 names both outcomes, so the status of the row decides which answer the visitor gets, and only a row that
   * does not exist at all is a 404.
   *
   * **One read of the tenant's forms.** Resolving the row and then asking `resolvePublished` for the same form listed
   * the tenant's forms twice on every public page view; the frozen revision is fetched here directly from the row we
   * already have, which is the same pair `resolvePublished` returns.
   */
  async function resolveEntry(
    orgId: string,
    slug: string,
  ): Promise<
    | { kind: "closed"; page: Extract<RenderFormResult, { closed: true }> }
    | { kind: "open"; published: PublishedForm }
  > {
    const row = await forms.getBySlugOrId(orgId, slug);
    if (!row) throw new NotFoundError("Form", slug);
    if (row.status === "archived") {
      return { kind: "closed", page: await archivedPage(orgId, row) };
    }
    if (row.status !== "published") {
      // A draft has no published revision to serve: the visitor's link points at a form that was never live. That is
      // a conflict ("this resource exists but is not in a state to answer") rather than a missing URL, and saying so
      // is what tells an operator who shared the link too early apart from a typo'd slug.
      throw new DomainError(
        `form '${slug}' has not been published — the link points at a draft`,
        "FORM_NOT_PUBLISHED",
        409,
        { formId: row.id, status: row.status },
      );
    }
    const snapshot =
      row.revision >= 1 ? await forms.resolveVersion(orgId, row.id, row.revision) : null;
    if (!snapshot) {
      // A published row with no frozen revision cannot be served honestly: the visitor's answers could not be
      // validated against the same contract they saw (the same refusal `resolvePublished` makes).
      throw new DomainError(
        `form ${row.id} is published at revision ${row.revision} but that revision has no frozen contract — publish it again`,
        "FORM_VERSION_UNRESOLVED",
        409,
        { formId: row.id, revision: row.revision },
      );
    }
    return { kind: "open", published: { form: row, definition: snapshot.definition } };
  }

  /**
   * Deletes one submission for good: its objects first, then the row.
   *
   * Order is the rule, and it is the same one the retention sweep follows: a row removed before its bytes are
   * unreachable leaves an orphan nobody can name. The tombstone goes in first (a concurrent read stops listing the
   * row), the objects are deleted, and only then is the row removed — so a failure halfway leaves a tombstone the
   * sweep will finish, never a live row whose files are already gone.
   */
  async function removeSubmission(orgId: string, row: SubmissionDTO): Promise<boolean> {
    await submissions.softDelete(orgId, row.id);
    if (deps.uploads) await deps.uploads.purgeForSubmission(orgId, row.data);
    return submissions.deleteById(orgId, row.id);
  }

  return {
    async render(orgId, slug, locale, accessToken) {
      const entry = await resolveEntry(orgId, slug);
      if (entry.kind === "closed") return entry.page;
      const { published } = entry;

      const closed = await closedPage(orgId, {
        id: published.form.id,
        definition: published.definition,
      });
      if (closed !== null) return closed;

      // §5.3's password gate, after the close conditions and before the definition leaves the server: a closed form
      // reveals nothing, so asking for a password to read "the workshop is full" would be theatre — while a gate that
      // shipped `fields` in the payload would not be a gate at all. `published.definition` *is* the published
      // revision's contract here, so one gate read covers both halves of the check.
      if (
        !accessAllowed(
          published.definition,
          published.definition.settings?.password,
          accessToken,
          orgId,
          published.form.id,
        )
      ) {
        return passwordPage();
      }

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
          // The gate's hash must not ride along with the fields it protects: the projection is applied at the same
          // boundary as the admin DTO (one rule, `redactDefinition`), so no surface can ship the credential.
          definition: redactDefinition(definition),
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
      if (!current) throw new NotFoundError("Form", payload.formId);
      // §5.3's manual pause: the form exists and its rows are preserved, so a submit lands on "gone" (410) rather
      // than "this id never existed" (404), which is the answer that made an archived form look deleted.
      if (current.status === "archived") {
        throw new DomainError(
          "this form has been archived — it is not accepting submissions",
          "FORM_ARCHIVED",
          410,
          { formId: payload.formId },
        );
      }

      const definition = await definitionForVersion(orgId, payload.formId, payload.formVersion);

      // The close rule is enforced here as well as in `render`: a browser that was loaded before the limit was
      // reached must not slip a row in after it (RFC-FORM-003 §5.3).
      const closed = await closedPage(orgId, { id: payload.formId, definition });
      if (closed !== null) {
        throw new ValidationError("submit", closed.message ?? DEFAULT_CLOSED_MESSAGE);
      }

      // §5.3's password gate, before any write. A gated form is not "missing" — 403 with its own code, so the client
      // shows the password box rather than "this form does not exist", and a stale tab that skipped the gate is
      // refused instead of writing a row.
      //
      // The gate is read from **both** revisions: the one these answers were validated against and the one published
      // now. A tab loaded before the gate was published must not be the way around it (see `publishedGate`).
      const gate = await publishedGate(orgId, { id: payload.formId, revision: current.revision });
      if (!accessAllowed(definition, gate, payload.access, orgId, payload.formId)) {
        throw new DomainError(DEFAULT_PASSWORD_MESSAGE, "FORM_PASSWORD_REQUIRED", 403, {
          formId: payload.formId,
        });
      }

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
        // The form's own window when it declared one (RFC-FORM-003 §5.2 rule 4, §6): the setting is part of the
        // frozen revision the row was validated against, so a later change cannot shorten a promise already made.
        // It is stamped here, once — the purge reads the column, never the current definition.
        retentionUntil: addDays(now(), definition.settings?.retentionDays ?? retentionDays),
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
      if (!current) throw new NotFoundError("Form", input.formId);
      // Same pause rule as `submit`: a half-finished save is a write, and an archived form accepts none.
      if (current.status === "archived") {
        throw new DomainError(
          "this form has been archived — it is not accepting submissions",
          "FORM_ARCHIVED",
          410,
          { formId: input.formId },
        );
      }
      const definition = await definitionForVersion(orgId, input.formId, input.formVersion);
      if (definition.settings?.partialCapture?.enabled !== true) {
        // Off by default is a decision, not an accident: a form that did not opt in must not store half-finished
        // answers, and saying so is better than a silent no-op the client would treat as success.
        throw new ValidationError("partial", "partial capture is off for this form");
      }
      const closed = await closedPage(orgId, { id: input.formId, definition });
      if (closed !== null) {
        throw new ValidationError("partial", closed.message ?? DEFAULT_CLOSED_MESSAGE);
      }
      // The gate covers the partial write too: an unlocked browser is the only one that may store half-finished
      // answers, because a partial *is* the respondent's data (§5.3, §5.2 rule 1) — and it is read from the same two
      // revisions as `submit`, so an old tab cannot store partials for a form that has since been gated.
      const gate = await publishedGate(orgId, { id: input.formId, revision: current.revision });
      if (!accessAllowed(definition, gate, input.access, orgId, input.formId)) {
        throw new DomainError(DEFAULT_PASSWORD_MESSAGE, "FORM_PASSWORD_REQUIRED", 403, {
          formId: input.formId,
        });
      }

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
        // The resume link is itself the credential (§5.2 rule 6: it is emailed to the visitor, single-purpose and
        // signed), so it reopens the form without the gate's token — but it is still a *read*, so the password hash is
        // projected out here exactly as it is for the admin and the public render.
        definition: definition ? redactDefinition(definition.definition) : null,
      };
    },

    async unlockWithPassword(orgId, slug, password, context = {}) {
      const { formId, secret } = await gatedForm(orgId, slug);
      // Online guessing is the attack a scrypt digest does not stop: bound attempts per form per address, in the same
      // fixed-window counter the submit path uses. A refusal is a 429 with its own code, never a silent 403 loop.
      //
      // The address is unknown behind a proxy that does not stamp one: a **shared** ten-guess bucket would let one
      // stranger lock the form for every visitor, so that bucket is twenty times looser — still a bound, not a
      // lockout. Where the edge stamps `x-client-address` (production) the tighter per-address bucket applies.
      const addressed = context.ipHash !== undefined;
      const allowed = await allow(
        addressed
          ? `forms:pw:${orgId}:${formId}:${context.ipHash}`
          : `forms:pw:${orgId}:${formId}:shared`,
        addressed ? limits.passwordPerWindow : limits.passwordPerWindow * 20,
        limits.passwordWindowMs,
      );
      if (!allowed) {
        throw new DomainError(
          "too many password attempts — try again in a few minutes",
          "FORM_PASSWORD_THROTTLED",
          429,
        );
      }
      if (!verifyFormPassword(secret, password)) {
        // One sentence, identical for a wrong password and an unverifiable row: the caller learns "not this", and the
        // submitted value is not echoed anywhere (no log line, no error detail, no audit metadata).
        throw new DomainError("that password is not correct", "FORM_PASSWORD_INVALID", 403, {
          formId,
        });
      }
      const minted = signFormAccessToken(
        { orgId, formId, fingerprint: formAccessFingerprint(secret) },
        { now: now() },
      );
      return { accessToken: minted.token, expiresAt: minted.expiresAt.toISOString() };
    },

    async resumeAccess(orgId, slug, token) {
      const row = await forms.getBySlugOrId(orgId, slug);
      if (!row) throw new NotFoundError("Form", slug);
      const snapshot =
        row.revision >= 1 ? await forms.resolveVersion(orgId, row.id, row.revision) : null;
      const definition = snapshot?.definition ?? row.definition;
      const secret = definition.settings?.password;
      if (!secret) return null;
      const claims = formAccessClaims(secret, token, { orgId, formId: row.id, now: now() });
      if (!claims) return null;
      // Re-declare, **never extend**. The cookie is re-issued with the deadline the token already carried, so the
      // window stays absolute from the moment the password was given: a leaked cookie cannot be kept alive by polling
      // this endpoint. (`signFormAccessToken` with `expiresAt` re-signs the same instant rather than a fresh TTL.)
      const minted = signFormAccessToken(
        { orgId, formId: row.id, fingerprint: formAccessFingerprint(secret) },
        { now: now(), expiresAt: new Date(claims.exp * 1000) },
      );
      return { accessToken: minted.token, expiresAt: minted.expiresAt.toISOString() };
    },

    async list(orgId, filters, pageRequest) {
      const position =
        pageRequest.position === null
          ? null
          : assertFormSubmissionCursorPosition(pageRequest.position);
      // Search, the date window and the label are part of the query, not a post-filter of the page: filtering after
      // the read returns a page that is short for a reason nobody can see, and a "no results" that is false.
      const tag = filters.tag === undefined ? undefined : requireListTag(filters.tag);
      const q = filters.q === undefined ? undefined : normalizeSearch(filters.q);
      const rows = await submissions.list(orgId, {
        ...filters,
        ...(tag === undefined ? {} : { tag }),
        ...(q === undefined ? {} : { q }),
      }, { limit: pageRequest.limit, position });
      // The store returned at most `limit + 1` rows. Only the first `limit` are serialized; the continuation
      // is encoded from the last returned row only when the extra row exists. Final/short/empty pages do not
      // need a cursor, so they must not force cursor-key provisioning.
      const page =
        rows.length <= pageRequest.limit
          ? { items: rows, nextCursor: null }
          : pageFromRows(rows, pageRequest.limit, (row) => [row.cursorCreatedAt, row.id] as const, {
              codec: resolveCursorCodec(),
              kind: FORM_SUBMISSION_LIST_CURSOR_KIND,
              fingerprint: formSubmissionListFingerprint(filters),
            });
      // Drop the internal exact sort key before any DTO leaves the domain.
      const items: SubmissionDTO[] = page.items.map(({ cursorCreatedAt: _cursor, ...row }) => row);

      // Resolve the definition each page row was validated against. One lookup per (form, revision), not per row.
      const definitions: SubmissionPage["definitions"] = {};
      const versions = new Map<string, { formId: string; version: number }>();
      for (const row of items) {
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

      // The retention figure and the row counts are for the **form**, never the filtered page: "40 partials exist"
      // and "this filter matched 3" are different questions, and the panel exists to answer the first.
      const retention = filters.formId
        ? await submissions.retention(orgId, filters.formId)
        : { rows: 0, archived: 0, oldestAt: null, nextPurgeAt: null };
      // The declared window is read from the current row (the same place the editor writes it). It is a per-form
      // setting, not a per-submission fact, so the panel shows the value that would apply to the next publish.
      const form = filters.formId ? await forms.get(orgId, filters.formId) : null;
      const declaredDays = form?.definition.settings?.retentionDays;

      return {
        items,
        nextCursor: page.nextCursor,
        // Counts are always for the whole form, never for the filtered page: a badge that counted "this page" would
        // read 50 no matter how many rows exist, which is the number the operator is trying to see past.
        counts: await submissions.countByStatus(orgId, filters.formId),
        retention: {
          rows: retention.rows,
          archived: retention.archived,
          oldestAt: retention.oldestAt?.toISOString() ?? null,
          nextPurgeAt: retention.nextPurgeAt?.toISOString() ?? null,
          retentionDays: typeof declaredDays === "number" ? declaredDays : null,
        },
        definitions,
      };
    },

    get: (orgId, submissionId) => submissions.findById(orgId, submissionId),

    counts: (orgId, formId) => submissions.countByStatus(orgId, formId),

    async bulk(orgId, formId, input, actor) {
      // Bounded here as well as at the route: the ceiling is a property of the operation, not of one caller.
      if (input.ids.length > BULK_SUBMISSION_MAX) {
        throw new ValidationError(
          "ids",
          `a bulk operation may act on at most ${BULK_SUBMISSION_MAX} submissions — narrow the selection`,
        );
      }
      // The labels a tag operation applies, canonicalised once for the whole batch: the same value reaches the SQL and
      // the audit row, and an impossible tag is refused before the first write rather than mid-batch.
      const tagging = input.action === "tag" || input.action === "untag";
      const tags = tagging ? requireTags(input.tags ?? []) : [];
      const refusalOptions: BulkRefusalOptions = { force: input.force === true };
      // A duplicate id in the selection is one row and one audit row, not two: the batch is a set.
      const ids = [...new Set(input.ids)];
      const changed: string[] = [];
      const skipped: { id: string; reason: string }[] = [];
      let audited = 0;

      // **One read for the whole selection.** Per-id authorization is a decision about each row, not a query per row:
      // a 100-id batch was a hundred `findById`s. The adapter applies the tenant clause; the form check below is the
      // second half of the authorization.
      const byId = new Map((await submissions.findByIds(orgId, ids)).map((row) => [row.id, row]));

      for (const id of ids) {
        const row = byId.get(id);
        if (!row) {
          skipped.push({ id, reason: "not found in this workspace" });
          continue;
        }
        if (row.formId !== formId) {
          skipped.push({ id, reason: "belongs to another form" });
          continue;
        }

        const refusal = bulkRefusal(input.action, row, refusalOptions);
        if (refusal !== null) {
          skipped.push({ id, reason: refusal });
          continue;
        }
        // Captured before the write: the row object is the one the repository mutates in place (and the SQL update
        // swaps the stored status), so reading it afterwards would audit the *new* state as if it were the old one.
        const previousStatus = row.status;
        const auditInput = (metadata: Record<string, unknown>) => ({
          orgId,
          action: `forms.submission.${input.action}`,
          actorType: actor.actorType,
          ...(actor.actorId === undefined ? {} : { actorId: actor.actorId }),
          subjectType: "form_submission",
          subjectId: id,
          metadata,
        });

        // **A delete is audited before it is performed.** The row and its files are the only other place the money
        // evidence exists, so an audit written afterwards can be lost by exactly the failure it is meant to describe
        // (a crash or a sink outage between the delete and the write). Ordering is the guarantee: the trail holds the
        // intent first, and a sink that refuses means nothing was removed.
        if (input.action === "delete") {
          const metadata = {
            formId,
            from: previousStatus,
            permanent: true,
            force: refusalOptions.force,
            ...(row.payment === null
              ? {}
              : { amountMinor: row.payment.amountMinor, currency: row.payment.currency }),
          };
          if (!deps.audit) {
            // A forced delete erases a settlement record; with nowhere to record it, the operation must not happen.
            // An ordinary delete keeps working, exactly as before, and the response's `audited: 0` says so.
            if (refusalOptions.force) {
              skipped.push({
                id,
                reason:
                  "a forced delete needs an audit sink — the settlement record cannot be written, so nothing was removed",
              });
              continue;
            }
          } else {
            try {
              await deps.audit(auditInput(metadata));
              audited += 1;
            } catch (cause) {
              noteSwallowed("forms.submissions.bulk-audit", cause);
              skipped.push({
                id,
                reason: "the audit trail refused the delete — nothing was removed",
              });
              continue;
            }
          }
        }

        // Each id is isolated: a purge or a storage failure halfway through a batch must not turn the accumulated
        // outcome into a bare 500 that hides the ids that *did* change. The failure is reported against its id.
        try {
          if (input.action === "spam") {
            const updated = await submissions.markSpam(orgId, id, {
              spamReason: "operator",
              spamMarkedAt: now().toISOString(),
              ...(actor.actorId === undefined ? {} : { spamMarkedBy: actor.actorId }),
            });
            if (!updated) {
              skipped.push({ id, reason: "changed since the page was loaded" });
              continue;
            }
          } else if (input.action === "archive") {
            const archived = await submissions.softDelete(orgId, id);
            if (!archived) {
              skipped.push({ id, reason: "changed since the page was loaded" });
              continue;
            }
          } else if (tagging) {
            // The per-row bound is checked before the write: a row already carrying ten labels must refuse the
            // eleventh with a reason, not silently store eleven (the array is rendered next to every submission).
            if (input.action === "tag" && tagsOverflow(row.tags, tags)) {
              skipped.push({
                id,
                reason: `a submission may carry at most ${SUBMISSION_TAGS_MAX} tags`,
              });
              continue;
            }
            const relabelled = await submissions.tag(
              orgId,
              id,
              tags,
              input.action === "tag" ? "add" : "remove",
            );
            if (!relabelled) {
              skipped.push({ id, reason: "changed since the page was loaded" });
              continue;
            }
          } else if (!(await removeSubmission(orgId, row))) {
            skipped.push({ id, reason: "changed since the page was loaded" });
            continue;
          }
        } catch (cause) {
          // A write that threw may still have changed the row (the purge runs before the delete): the message is
          // reported against the id so the operator can look, and the batch keeps going.
          noteSwallowed("forms.submissions.bulk", cause);
          skipped.push({
            id,
            reason: cause instanceof Error ? `failed: ${cause.message}` : "failed",
          });
          continue;
        }

        // A reversal that is not a delete is audited after it succeeded (the row still exists, so a lost trail row
        // describes a state the operator can see). One audit row per changed submission, whatever the batch size: the
        // trail answers "who marked this row spam" per row, not "somebody ran a bulk call".
        if (input.action !== "delete") {
          changed.push(id);
          if (deps.audit) {
            try {
              await deps.audit(
                auditInput({ formId, from: previousStatus, ...(tagging ? { tags } : {}) }),
              );
              audited += 1;
            } catch (cause) {
              noteSwallowed("forms.submissions.bulk-audit", cause);
            }
          }
          continue;
        }
        changed.push(id);
      }

      return { action: input.action, requested: ids.length, changed, skipped, audited };
    },

    async remove(orgId, submissionId, options = {}) {
      const row = await submissions.findById(orgId, submissionId);
      if (!row) return null;
      // The same money rule as the bulk action, on the single-row route: one word, one operation, one guard. A forced
      // delete is allowed — and named in the refusal so the caller knows the escape hatch exists.
      const force = options.force === true;
      const refusal = bulkRefusal("delete", row, { force });
      if (refusal !== null) {
        throw new DomainError(refusal, "FORM_SETTLEMENT_REQUIRED", 409, {
          submissionId,
          status: row.status,
          ...(row.payment === null
            ? {}
            : { amountMinor: row.payment.amountMinor, currency: row.payment.currency }),
          forceable: true,
        });
      }
      if (!row.formId) return null;
      // The single-row delete is the same operation as the bulk one, so it writes the same evidence — **before** the
      // row and its files go, and with the actor. Without a sink the row is still deleted (the caller's response says
      // `audited` nothing, since this route's answer is the row); with a forced delete and no sink it is refused:
      // erasing a settlement record with nowhere to record it is the defect the forced flag exists to prevent.
      {
        const actor = options.actor;
        if (!deps.audit && force) {
          throw new DomainError(
            "a forced delete needs an audit sink — the settlement record cannot be written, so nothing was removed",
            "FORM_SETTLEMENT_REQUIRED",
            409,
            { submissionId, forceable: false },
          );
        }
        if (deps.audit) {
          try {
            await deps.audit({
              orgId,
              action: "forms.submission.delete",
              actorType: actor?.actorType ?? "user",
              ...(actor?.actorId === undefined ? {} : { actorId: actor.actorId }),
              subjectType: "form_submission",
              subjectId: submissionId,
              metadata: {
                formId: row.formId,
                from: row.status,
                permanent: true,
                force,
                ...(row.payment === null
                  ? {}
                  : { amountMinor: row.payment.amountMinor, currency: row.payment.currency }),
              },
            });
          } catch (cause) {
            noteSwallowed("forms.submissions.remove-audit", cause);
            throw new DomainError(
              "the audit trail refused the delete — nothing was removed",
              "FORM_SETTLEMENT_REQUIRED",
              409,
              { submissionId },
            );
          }
        }
      }
      return (await removeSubmission(orgId, row)) ? row : null;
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

/**
 * Is this row money? A settled (`paid`) or in-flight (`awaiting_payment`) status **or a payment reference** — the
 * reference is the stronger test: a row whose status a later writer moved (a refund keeps `paid`, an operator relabel
 * cannot) still carries the amount and the currency a refund or an audit may need, and erasing it is the same act.
 */
function isSettledRow(row: SubmissionDTO): boolean {
  return row.status === "paid" || row.status === "awaiting_payment" || row.payment !== null;
}

/**
 * Why a bulk action refuses one row, or null when it may act.
 *
 * The rules are per action and by name, because each is a different reason an operator should see:
 * - `spam`: a paid (or awaiting-payment) submission is **money**, not junk — relabelling it spam would remove a
 *   settled row from the revenue view and from the "responses" export. A deleted row is already gone from the list.
 * - `archive`: a deleted row is already archived (idempotent, not an error worth an audit row).
 * - `delete`: the same money rule, **unless the operator forced it**. A settled row carries a settlement reference a
 *   refund or an audit may need, so removing it is a settlement decision: `force: true` states it (the message names
 *   it, so an operator who needs to delete does not conclude the platform cannot), and the audit metadata then records
 *   the amount, the currency and the flag. A tombstone *is* deletable: that is how an operator removes a row they
 *   archived earlier.
 * - `tag`/`untag`: labels, so money is irrelevant — a paid row can carry "follow-up". A tombstone is hidden from the
 *   list, so labelling it would be a write nobody can see; it is refused with the same "already archived" wording.
 */
function bulkRefusal(
  action: SubmissionBulkAction,
  row: SubmissionDTO,
  options: BulkRefusalOptions,
): string | null {
  if (action === "delete") {
    if (!options.force && isSettledRow(row)) {
      return "a settled or awaiting-payment submission is money — archive it instead, or force the delete to record the settlement";
    }
    return null;
  }
  if (row.status === "deleted") {
    return action === "spam" ? "already deleted" : "already archived";
  }
  if (action === "spam" && isSettledRow(row)) {
    return "a paid submission is not spam";
  }
  if (action === "spam" && row.status === "spam") return "already marked spam";
  return null;
}

/**
 * Canonicalise the list's `?tag=` filter, or refuse it by name.
 *
 * A filter the query cannot express ("q4/2026") must be a 400 rather than an empty page: "no rows" is an answer an
 * operator acts on, and answering it for a malformed label is a lie about the data.
 */
function requireListTag(value: string): string {
  const normalized = normalizeSubmissionTag(value);
  if (normalized === null) {
    throw new ValidationError(
      "tag",
      "a tag filter is lowercase letters, digits and . _ - (whitespace becomes -), at most 40 characters",
    );
  }
  return normalized;
}

/**
 * The list query's search, refused by name when it is too large to be a search rather than a scan.
 *
 * Both checks run over **every** split term, before anything is dropped: a term past the fifth used to disappear
 * silently, and because the terms are ANDed that made the query return *more* rows than the operator asked for — a
 * search that answers a different question is worse than one that refuses. A long term is refused for the same
 * reason the pattern is bounded.
 */
function normalizeSearch(query: string): string {
  const terms = searchTerms(query);
  if (terms.length > SEARCH_TERMS_MAX) {
    throw new ValidationError(
      "q",
      `a search may use at most ${SEARCH_TERMS_MAX} words — narrow it (each word must appear in an answer)`,
    );
  }
  const tooLong = terms.find((term) => term.length > SEARCH_TERM_MAX);
  if (tooLong !== undefined) {
    throw new ValidationError("q", `each search term may be at most ${SEARCH_TERM_MAX} characters`);
  }
  return terms.join(" ");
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
