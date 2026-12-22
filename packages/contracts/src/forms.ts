import { z } from "zod";
import {
  cursorPageSchema,
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  pageQueryFields,
} from "./pagination";

/**
 * The forms surface (CON-01): a form's definition (with its logic), the admin list row, submissions and their pages.
 *
 * Shapes transcribed from `@noname/documents`' form contract — the module the builder, the renderer and the submit
 * handler already share. This package cannot import that one: the dependency runs **documents → contracts**, so the
 * vocabulary is spelled twice. Nothing mechanical compares the two (`contract-type-homes` derives its names from
 * `index.ts` text and cannot see this star-exported barrel), which is why `packages/server/src/domains/forms/
 * grammar-parity.test.ts` pins the property that matters: everything `form-logic.ts` accepts, this file accepts.
 *
 * The condition and expression schemas are recursive mirrors of `form-logic.ts`. They cannot be the authority: the
 * grammar's *rules* (forward references, limits, publish gates) live in the evaluator, and the server validates the
 * definition it stores. What this file guarantees is that a client never reads a definition it cannot type.
 */

export const formFieldTypeSchema = z.enum([
  "text",
  "longText",
  "email",
  "phone",
  "url",
  "number",
  "date",
  "select",
  "multiselect",
  "checkbox",
  "consent",
  "rating",
  "file",
  "payment",
]);

/** Copy that may be localized: one string, or a locale map. */
export const localizedTextSchema = z.union([z.string(), z.record(z.string(), z.string())]);

export const formFieldOptionSchema = z.object({ value: z.string(), label: z.string() });

export const formFieldConstraintsSchema = z.object({
  minLength: z.number().int().nonnegative().optional(),
  maxLength: z.number().int().nonnegative().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  pattern: z.string().optional(),
  rows: z.number().int().positive().optional(),
  maxRating: z.number().int().min(3).max(10).optional(),
  /** `file` only: how many uploads one answer may hold (RFC-FORM-003 §3.2 quota). */
  maxFiles: z.number().int().positive().optional(),
});

/** `file` field policy — what the upload ticket is minted from (RFC-FORM-003 §3.2). */
export const formFieldFilePolicySchema = z.object({
  maxBytes: z.number().int().positive().optional(),
  allowedMimes: z.array(z.string()).optional(),
});

/** `payment` field price in minor units, pinned in the form version (RFC-FORM-003 §3.3). */
export const formFieldPriceSchema = z.object({
  amountMinor: z.number().int().positive(),
  currency: z.string().length(3),
  label: z.string().optional(),
});

/** One finalized upload, as stored on the submission: a reference, never bytes. */
export const formFileReferenceSchema = z.object({
  assetId: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  bytes: z.number().int().nonnegative(),
});

/** The stored answer of a `file` field. */
export const formFileAnswerSchema = z.object({ assets: z.array(formFileReferenceSchema) });

/** The stored answer of a `payment` field — written by the server, never accepted from a request. */
export const formPaymentAnswerSchema = z.object({
  checkoutId: z.string().nullable(),
  provider: z.string().nullable(),
  amountMinor: z.number().int().nonnegative(),
  currency: z.string(),
  state: z.enum(["awaiting_payment", "paid", "failed", "refunded"]),
});

export const formFieldConsentSchema = z.object({
  purpose: z.string(),
  version: z.string(),
  policyHref: z.string().optional(),
});

/** The audience engine's operator set, form-scoped (RFC-FORM-002 §3.1). */
export const formConditionOperatorSchema = z.enum([
  "equals",
  "notEquals",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
  "exists",
]);

export type FormConditionScalarDto = string | number | boolean;

export interface FormConditionClauseDto {
  field: string;
  operator: z.infer<typeof formConditionOperatorSchema>;
  value?: FormConditionScalarDto | FormConditionScalarDto[];
}

export type FormConditionDto =
  | FormConditionClauseDto
  | { all: FormConditionDto[] }
  | { any: FormConditionDto[] };

export const formConditionSchema: z.ZodType<FormConditionDto> = z.lazy(() => {
  const scalar = z.union([z.string(), z.number(), z.boolean()]);
  const clause = z.object({
    field: z.string(),
    operator: formConditionOperatorSchema,
    value: z.union([scalar, z.array(scalar)]).optional(),
  });
  const group = z.union([
    z.object({ all: z.array(formConditionSchema) }),
    z.object({ any: z.array(formConditionSchema) }),
  ]);
  return z.union([group, clause]);
});

/** The closed computed AST. Adding an operator is an RFC change, not a config value (RFC-FORM-002 §4). */
export type FormExpressionDto =
  | number
  | { const: number }
  | { field: string }
  | { add: [FormExpressionDto, FormExpressionDto] }
  | { sub: [FormExpressionDto, FormExpressionDto] }
  | { mul: [FormExpressionDto, FormExpressionDto] }
  | { div: [FormExpressionDto, FormExpressionDto] }
  | { sum: FormExpressionDto[] }
  | { min: FormExpressionDto[] }
  | { max: FormExpressionDto[] }
  | { avg: FormExpressionDto[] }
  | { round: [FormExpressionDto, number] }
  | { count: string }
  | { length: string }
  | { map: { field: string; table: Record<string, number> } }
  | { if: [FormConditionDto, FormExpressionDto, FormExpressionDto] };

export const formExpressionSchema: z.ZodType<FormExpressionDto> = z.lazy(() => {
  const operand = formExpressionSchema;
  const unaryTable = z.record(z.string(), z.number());
  return z.union([
    z.number(),
    z.object({ const: z.number() }),
    z.object({ field: z.string() }),
    z.object({ add: z.tuple([operand, operand]) }),
    z.object({ sub: z.tuple([operand, operand]) }),
    z.object({ mul: z.tuple([operand, operand]) }),
    z.object({ div: z.tuple([operand, operand]) }),
    z.object({ sum: z.array(operand) }),
    z.object({ min: z.array(operand) }),
    z.object({ max: z.array(operand) }),
    z.object({ avg: z.array(operand) }),
    z.object({ round: z.tuple([operand, z.number()]) }),
    z.object({ count: z.string() }),
    z.object({ length: z.string() }),
    z.object({ map: z.object({ field: z.string(), table: unaryTable }) }),
    z.object({ if: z.tuple([formConditionSchema, operand, operand]) }),
  ]);
});

export const formComputedFormatSchema = z.object({
  type: z.enum(["number", "money", "percent"]),
  currencyField: z.string().optional(),
  places: z.number().int().optional(),
});

export const formComputedSchema = z.object({
  key: z.string(),
  label: localizedTextSchema,
  expression: formExpressionSchema,
  format: formComputedFormatSchema.optional(),
  showToRespondent: z.boolean().optional(),
});

export const formStepSchema = z.object({
  key: z.string(),
  title: localizedTextSchema,
  fields: z.array(z.string()),
  visibleIf: formConditionSchema.optional(),
});

export const formEndingSchema = z.object({
  key: z.string(),
  title: localizedTextSchema,
  body: localizedTextSchema.optional(),
  visibleIf: formConditionSchema.optional(),
  default: z.boolean().optional(),
  redirectPath: z.string().optional(),
});

/** A fixture `{data → expected visible/ending}`; add-only, run at publish and in the admin panel. */
export const formLogicTestSchema = z.object({
  name: z.string(),
  data: z.record(z.string(), z.unknown()),
  expect: z.object({
    visible: z.array(z.string()).optional(),
    ending: z.string().nullable().optional(),
    computed: z.record(z.string(), z.number()).optional(),
  }),
});

export const formFieldSchema = z.object({
  key: z.string(),
  type: formFieldTypeSchema,
  label: localizedTextSchema,
  required: z.boolean().optional(),
  helper: z.string().optional(),
  placeholder: z.string().optional(),
  options: z.array(formFieldOptionSchema).optional(),
  constraints: formFieldConstraintsSchema.optional(),
  consent: formFieldConsentSchema.optional(),
  /** `file` only (RFC-FORM-003 §3.2). */
  file: formFieldFilePolicySchema.optional(),
  /** `payment` only: the amount the server charges, read from the frozen version (§3.3). */
  price: formFieldPriceSchema.optional(),
  visibleIf: formConditionSchema.optional(),
  requiredIf: formConditionSchema.optional(),
});

/** Partial capture settings — off unless `enabled` (RFC-FORM-003 §5.2 / D3). */
export const formPartialCaptureSchema = z.object({
  enabled: z.boolean().optional(),
  notice: localizedTextSchema.optional(),
  retentionDays: z.number().int().positive().optional(),
});

/**
 * Export presets (RFC-FORM-003 §6): a named columns+filter pair applied server-side to the submissions CSV.
 *
 * They are operations config, stored on the form document beside its definition — never part of the frozen version,
 * so saving a preset neither bumps a revision nor changes what a respondent sees.
 */
export const formExportColumnsSchema = z.enum(["all", "contact"]);

export const formExportStatusSchema = z.enum([
  "submitted",
  "partial",
  "spam",
  "awaiting_payment",
  "paid",
]);

export const formExportRangeSchema = z
  .object({
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    lastDays: z.number().int().min(1).max(3650).optional(),
  })
  .superRefine((range, context) => {
    // The same rule `validateExportPresets` enforces on write: a rolling window and absolute bounds are two answers to
    // one question, and both surfaces refuse the combination rather than picking one.
    if (range.lastDays !== undefined && (range.from !== undefined || range.to !== undefined)) {
      context.addIssue({
        code: "custom",
        message: "lastDays and from/to are mutually exclusive",
      });
    }
    if (
      range.from !== undefined &&
      range.to !== undefined &&
      Date.parse(range.from) >= Date.parse(range.to)
    ) {
      context.addIssue({ code: "custom", message: "from must be before to" });
    }
  });

export const formExportPresetSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  name: z.string().min(1).max(80),
  columns: formExportColumnsSchema,
  /** Absent means the completed responses (`submitted`, `paid`, `awaiting_payment`). */
  statuses: z.array(formExportStatusSchema).min(1).max(5).optional(),
  range: formExportRangeSchema.optional(),
});

export const formExportPresetListSchema = z.object({
  presets: z.array(formExportPresetSchema).max(10),
});

/** A captcha adapter; off by default, one toggle on (RFC-FORM-003 §4). */
export const formCaptchaSchema = z.object({
  provider: z.enum(["turnstile", "recaptcha"]),
  siteKey: z.string().optional(),
});

/**
 * The password gate's wire bounds (RFC-FORM-003 §5.3).
 *
 * The **minimum** is the only rule the request schema enforces: a shorter secret is refused at the route with the
 * bound named, and the client shows the same number, so the operator is never told "too short" by a 400 that does not
 * say how short. The stored value is a scrypt hash (`@noname/documents`' `FormPasswordSecret`), never this string.
 */
export const FORM_PASSWORD_MIN_LENGTH = 8;
export const FORM_PASSWORD_MAX_LENGTH = 200;

/**
 * The retention window's wire bound: 1…3650 days.
 *
 * The number is the *domain* bound (`@noname/documents`' `MAX_RETENTION_DAYS`), which `documents` exports and the
 * server route and the admin panel import. It is repeated as a literal here only because this package cannot import
 * `documents` (the dependency runs documents → contracts, and `contracts`'s manifest declares `zod` alone), so the
 * two are kept in step by a test rather than by a comment: `routes.test.ts` asserts the contract refuses
 * `MAX_RETENTION_DAYS + 1` and accepts `MAX_RETENTION_DAYS`.
 */
const RETENTION_DAYS_MAX = 3650;

export const formSettingsSchema = z.object({
  notifyEmails: z.array(z.string()).optional(),
  confirmationTrigger: z.string().nullable().optional(),
  successMessage: z.string().nullable().optional(),
  successRedirect: z.string().nullable().optional(),
  closeAfter: z.number().int().nonnegative().nullable().optional(),
  closedMessage: z.string().nullable().optional(),
  /**
   * The date/time close condition (RFC-FORM-003 §5.3's "date/time window"). An ISO instant: once it passes, the
   * public render shows the closed page and a submit is refused, exactly as if the response cap had been reached.
   * Frozen with the revision, like every other setting.
   */
  closeAt: z.string().datetime().nullable().optional(),
  /**
   * How long a completed submission is kept, in days (RFC-FORM-003 §5.2 rule 4, §6). Absent means the deployment
   * default (365). Frozen with the revision like every other setting, so a change applies to submissions received
   * after the next publish — the row's `retentionUntil` is stamped at submit time and never rewritten.
   */
  retentionDays: z.number().int().min(1).max(RETENTION_DAYS_MAX).optional(),
  marketing: z.boolean().optional(),
  hiddenFieldPolicy: z.enum(["reject", "drop"]).optional(),
  partialCapture: formPartialCaptureSchema.optional(),
  captcha: formCaptchaSchema.optional(),
  spamHeuristics: z.enum(["log", "enforce"]).optional(),
  doubleOptIn: z.boolean().optional(),
  resumeTtlDays: z.number().int().positive().optional(),
  /**
   * Whether the form carries a password gate (RFC-FORM-003 §5.3). **A derived flag, not the credential**: the stored
   * value is a scrypt hash, the admin never reads it back, and this is the only thing the client needs in order to
   * show "password protected" and offer to clear it. `PATCH /api/forms/:id/settings` with `password` writes it.
   */
  passwordProtected: z.boolean().optional(),
});

/**
 * The settings **write** shape — the bounds the definition `PUT` has always enforced, named once.
 *
 * It exists because there are now two write paths (`PUT /api/forms/:id` with a whole definition, and
 * `PATCH /api/forms/:id/settings` with one key) and they must refuse the same values. They did not: the patch was
 * derived from `formSettingsSchema` — the **read** shape — whose bounds are deliberately loose, so a patch could store
 * `notifyEmails: ["nope"]`, `closeAfter: 0` or a 50 KB `closedMessage` that the editor's save refused. A write path
 * weaker than another write path on the same field is a validation hole with a route in front of it.
 *
 * The read shape stays loose on purpose: it parses rows written by older, looser versions, and a stored
 * out-of-bounds value is a data problem the list must still be able to show — a strict read would 500 the admin.
 *
 * `formSettingsPatchSchema` is derived from **this** shape, so a future setting cannot be bounded on one path only;
 * `forms.test.ts` proves the parity value by value, and every key must have a sample there (a new setting with no
 * sample fails the coverage assertion).
 */
export const formSettingsInputSchema = z.object({
  notifyEmails: z.array(z.string().email()).max(10).optional(),
  confirmationTrigger: z.string().max(100).nullable().optional(),
  successMessage: z.string().max(1000).nullable().optional(),
  successRedirect: z.string().max(1000).nullable().optional(),
  closeAfter: z.number().int().min(1).nullable().optional(),
  closedMessage: z.string().max(1000).nullable().optional(),
  /** The date/time close condition (§5.3), an ISO instant. Omitted/null means "no date close". */
  closeAt: z.string().datetime().nullable().optional(),
  /** Completed-submission retention (§5.2 rule 4, §6), bounded by the same ceiling the authoring gate enforces. */
  retentionDays: z.number().int().min(1).max(RETENTION_DAYS_MAX).optional(),
  marketing: z.boolean().optional(),
  /** What a submit does with an answer to a field the server derived as hidden (RFC-FORM-002 §3). */
  hiddenFieldPolicy: z.enum(["reject", "drop"]).optional(),
  /** Partial capture (RFC-FORM-003 §5.2): absent or `enabled:false` means off. */
  partialCapture: z
    .object({
      enabled: z.boolean(),
      notice: z.string().max(500).optional(),
      retentionDays: z.number().int().positive().optional(),
    })
    .optional(),
  captcha: z
    .object({
      provider: z.enum(["turnstile", "recaptcha"]),
      siteKey: z.string().optional(),
    })
    .optional(),
  spamHeuristics: z.enum(["log", "enforce"]).optional(),
  doubleOptIn: z.boolean().optional(),
  resumeTtlDays: z.number().int().positive().optional(),
});

/**
 * The settings `PATCH` body (RFC-FORM-003 §5.3, §6).
 *
 * One key per setting, all optional, each **nullable**, because the route merges only what it is given (RFC 7396
 * JSON Merge Patch semantics: a `null` removes the key, an absent key is untouched). That is the shape that fixes the
 * residual L17 recorded — the retention save sent the whole settings map back and could revert a concurrent edit.
 *
 * Derived from `formSettingsInputSchema`, not from the read shape: a patch must be exactly as strict as the editor's
 * save, or the one-key route becomes the way around the editor's validation.
 *
 * `passwordProtected` is deliberately excluded: it is a read projection, not a setting. `password` is the gate's only
 * write and takes the **plaintext**, which the route hashes before it reaches storage; `null` removes the gate.
 *
 * Derived again rather than typed, and `forms.test.ts` asserts every write key is patchable — so a setting added later
 * cannot be silently un-settable, nor bounded on one path only.
 */
export const formSettingsPatchSchema = z.strictObject({
  ...Object.fromEntries(
    Object.entries(formSettingsInputSchema.shape).map(([key, schema]) => [
      key,
      (schema as z.ZodType).nullable().optional(),
    ]),
  ),
  password: z
    .string()
    .min(FORM_PASSWORD_MIN_LENGTH)
    .max(FORM_PASSWORD_MAX_LENGTH)
    .nullable()
    .optional(),
});

/** `baseHash` on a settings patch: the digest the client holds, so a save cannot revert a concurrent one. */
export const formSettingsPatchInputSchema = formSettingsPatchSchema.extend({
  baseHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

/**
 * `POST /api/forms/public/:slug/password` — the gate's two jobs in one route.
 *
 * With `password` it verifies and mints an access token (and the route sets the short-lived signed cookie); with no
 * password it re-declares an existing cookie's session, so a reload within the TTL does not re-prompt. One route
 * because both answers are "is this browser allowed to see this form", and two routes would be two cookie paths.
 */
export const formPasswordUnlockInputSchema = z.object({
  password: z.string().min(1).max(FORM_PASSWORD_MAX_LENGTH).optional(),
});

export const formPasswordUnlockResultSchema = z.object({
  unlocked: z.literal(true),
  /** The signed token the capability calls carry; it expires with the cookie. */
  accessToken: z.string(),
  expiresAt: z.string(),
});

/**
 * A submission tag (RFC-FORM-003 §6 "add tag", §12 Q4).
 *
 * A tag is a **label on a submission**, not an audience attribute: it is operator vocabulary ("vip", "follow-up"),
 * stored on the row, so it survives the row's own lifecycle and needs no second table. Canonical form is lowercase
 * with `-` for whitespace; `normalizeSubmissionTag` is the one function that produces it, used by the client for
 * preview and by the server as the authority.
 */
export const SUBMISSION_TAG_MAX_LENGTH = 40;
/** Tags per row, and per bulk call. Bounded because a tag list is rendered next to every submission. */
export const SUBMISSION_TAGS_MAX = 10;

export const submissionTagSchema = z
  .string()
  .min(1)
  .max(SUBMISSION_TAG_MAX_LENGTH)
  .regex(
    /^[a-z0-9][a-z0-9._-]*$/,
    "a tag is lowercase letters, digits and . _ - (whitespace becomes -)",
  );

/** Canonicalise one operator-typed tag. `null` when it cannot be one (empty, or characters a tag cannot carry). */
export function normalizeSubmissionTag(value: string): string | null {
  const normalized = value.trim().replace(/^#+/, "").trim().toLowerCase().replace(/\s+/g, "-");
  if (normalized.length === 0 || normalized.length > SUBMISSION_TAG_MAX_LENGTH) return null;
  return /^[a-z0-9][a-z0-9._-]*$/.test(normalized) ? normalized : null;
}

/** The authoring contract. `presentation` is a json-render tree, deliberately untyped here. */
export const formDefinitionSchema = z.object({
  title: z.string(),
  description: z.string().nullable().optional(),
  fields: z.array(formFieldSchema),
  presentation: z.unknown().optional(),
  settings: formSettingsSchema.optional(),
  steps: z.array(formStepSchema).optional(),
  endings: z.array(formEndingSchema).optional(),
  computed: z.array(formComputedSchema).optional(),
  logicTests: z.array(formLogicTestSchema).optional(),
});

export const formAdminRowSchema = z.object({
  id: z.string(),
  slug: z.string(),
  status: z.enum(["draft", "published", "archived"]),
  revision: z.number().int().nonnegative(),
  definition: formDefinitionSchema,
  updatedAt: z.string(),
});

/** The admin form list: one standard cursor page ordered `updatedAt DESC, id DESC` (archived forms excluded). */
export const formAdminPageSchema = cursorPageSchema(formAdminRowSchema);
export const formListQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
});

/**
 * The anonymous capability responses.
 *
 * They are parsed on the client (`forms-api.ts`) like every other wire read (CON-01): a render that lost `fields`, or a
 * submit that lost the authoritative `ending`, must fail loudly in the browser rather than render a half-form.
 */
/**
 * The capture settings a render carries (RFC-FORM-003 §4, §5.2).
 *
 * `partial.notice` is the sentence the renderer must print when capture is on: a visitor who cannot see that their
 * half-finished answers are kept has not consented to it.
 */
export const renderCaptureSettingsSchema = z.object({
  partial: z.object({
    enabled: z.boolean(),
    notice: z.string().nullable(),
    retentionDays: z.number().int().positive(),
  }),
  captcha: z
    .object({ provider: z.enum(["turnstile", "recaptcha"]), siteKey: z.string().nullable() })
    .nullable(),
});

export const renderedFormSchema = z.object({
  formId: z.string(),
  version: z.number().int().nonnegative(),
  definition: formDefinitionSchema,
  presentation: z.unknown().optional(),
});

export const renderFormResultSchema = z.union([
  z.object({
    closed: z.literal(false),
    form: renderedFormSchema,
    capture: renderCaptureSettingsSchema,
  }),
  z.object({
    closed: z.literal(true),
    message: z.string().nullable(),
    /**
     * Why the form is not being served (RFC-FORM-003 §5.3):
     *
     * - `closeAfter` — the response cap or the close date ("no longer accepting responses");
     * - `archived` — the operator's manual pause: the form exists, its published revision is simply closed (410
     *   semantics rather than a 404);
     * - `password` — the gate: the form is live but its contract is not served until the visitor proves the
     *   password. The same page slot on purpose (the RFC groups it with the close conditions), but the client renders
     *   a password form instead of a sentence, and the definition, its fields and its settings never leave the server
     *   until the access token arrives.
     *
     * A visitor sees the configured message either way; the reason is what lets a surface (and a walk) tell them
     * apart.
     */
    reason: z.enum(["closeAfter", "archived", "password"]),
  }),
]);

/** The checkout reference a submit returns for a form with a payment field (§3.3). */
export const submitPaymentSchema = z.object({
  provider: z.string().nullable(),
  checkoutId: z.string().nullable(),
  amountMinor: z.number().int().nonnegative(),
  currency: z.string(),
  redirectUrl: z.string().nullable(),
});

export const submitFormResultSchema = z.object({
  submissionId: z.string(),
  status: z.enum(["submitted", "spam", "awaiting_payment"]),
  /** The server's own derivation: the client shows what it derived while typing, the server wins. */
  ending: z.string().nullable(),
  computed: z.record(z.string(), z.number()),
  payment: submitPaymentSchema.optional(),
  /** True when the form requires double opt-in: not marketing-eligible until the visitor confirms (§3.5). */
  confirmationRequired: z.boolean().optional(),
});

/** A signed, single-use upload grant (RFC-FORM-003 §3.2). */
export const uploadTicketGrantSchema = z.object({
  uploadUrl: z.string(),
  assetKey: z.string(),
  expiresAt: z.string(),
  maxBytes: z.number().int().positive(),
  allowedMimes: z.array(z.string()),
});

/** The partial a visitor's browser saved (§5.2). */
export const partialResultSchema = z.object({
  submissionId: z.string(),
  status: z.literal("partial"),
  lastStep: z.number().int().nullable(),
  savedAt: z.string(),
});

/** What a resume link reopens (§5.2 rule 6). */
export const resumeResultSchema = z.object({
  formId: z.string(),
  formVersion: z.number().int().nonnegative(),
  submissionId: z.string(),
  clientKey: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
  lastStep: z.number().int().nullable(),
  definition: formDefinitionSchema.nullable(),
});

/** Double opt-in outcomes (§3.5). `contactConfirmed:false` is the documented degraded mode. */
export const confirmResultSchema = z.object({
  submissionId: z.string(),
  confirmed: z.boolean(),
  alreadyConfirmed: z.boolean(),
  contactConfirmed: z.boolean(),
});

export const optoutResultSchema = z.object({
  submissionId: z.string(),
  withdrawn: z.boolean(),
  suppressed: z.boolean(),
  email: z.string().nullable(),
});

/** A short-lived signed download for an operator (§3.2 rule 4). */
export const uploadDownloadSchema = z.object({
  url: z.string(),
  expiresAt: z.string(),
  fileName: z.string().nullable(),
});

/** The tenant's stored bytes against the cap — the admin's quota panel (§3.2). */
export const uploadUsageSchema = z.object({
  usedBytes: z.number().int().nonnegative(),
  capBytes: z.number().int().positive(),
  files: z.number().int().nonnegative(),
});

/** Whether a resume link was sent, and why not when it was not (§5.2 rule 6). */
export const resumeRequestResultSchema = z.object({
  sent: z.boolean(),
  reason: z.string().optional(),
});

/** What the server believed it rendered — stored with the row, never read back for validation. */
export const submissionLogicSchema = z.object({
  visible: z.array(z.string()),
  computed: z.record(z.string(), z.number()),
  ending: z.string().nullable(),
});

/** Every lifecycle status a row can hold. `partial` is a status with a writer, not a filter value. */
export const formSubmissionStatusSchema = z.enum([
  "submitted",
  "partial",
  "spam",
  "deleted",
  "awaiting_payment",
  "paid",
]);

export const formSubmissionRowSchema = z.object({
  id: z.string(),
  formId: z.string(),
  formVersion: z.number().int().nonnegative(),
  status: formSubmissionStatusSchema,
  createdAt: z.string(),
  /** When the row became a completed submission (later than `createdAt` when a partial completed in place). */
  submittedAt: z.string().nullable().optional(),
  /** Double opt-in: null until the signed link came back (RFC-FORM-003 §3.5). */
  confirmedAt: z.string().nullable().optional(),
  data: z.record(z.string(), z.unknown()),
  consentVersion: z.string().nullable(),
  clientKey: z.string().nullable(),
  logic: submissionLogicSchema.nullable().optional(),
  /** Operator labels on this row (RFC-FORM-003 §6). Canonical lowercase; always present, empty for an untagged row. */
  tags: z.array(submissionTagSchema),
  /** The settlement reference, never card data (§3.3). */
  payment: formPaymentAnswerSchema.nullable().optional(),
});

/**
 * Row counts per lifecycle status for one form, computed in the same query as the page.
 *
 * The admin's status filter needs to say **how many** rows it would show: a filter whose badge is a guess is worse
 * than no badge, and a second round trip is a second chance for the number and the list to disagree. `total` is the
 * non-deleted row count; `deleted` rows are tombstones the list never shows.
 */
export const formSubmissionCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  submitted: z.number().int().nonnegative(),
  partial: z.number().int().nonnegative(),
  spam: z.number().int().nonnegative(),
  awaiting_payment: z.number().int().nonnegative(),
  paid: z.number().int().nonnegative(),
});

/**
 * A form's retention and storage posture (RFC-FORM-003 §6 "retention + quota panel"), computed with the page.
 *
 * It is not a second source of truth: `rows` is the same non-deleted count `total` carries, and `nextPurgeAt` is the
 * earliest instant the sweep would touch a row of this form — the answered "when does data start going" that an
 * operator cannot get from a byte figure alone. `retentionDays` is the form's configured window (`settings.
 * retentionDays`), null when it inherits the deployment default.
 */
export const formSubmissionRetentionSchema = z.object({
  rows: z.number().int().nonnegative(),
  /** Soft-deleted (archived) rows that still exist for this form, purged after their grace window. */
  archived: z.number().int().nonnegative(),
  /** The oldest live row's `created_at`, or null for a form with no rows. */
  oldestAt: z.string().nullable(),
  /** The earliest instant the retention sweep could remove one of this form's rows, or null when none is scheduled. */
  nextPurgeAt: z.string().nullable(),
  /** `settings.retentionDays` as published, or null when the form inherits the deployment default. */
  retentionDays: z.number().int().positive().nullable(),
});

/**
 * Field labels per form revision, keyed `${formId}:${formVersion}` — the contract each row was checked against.
 *
 * The page is the shared cursor page `{items,nextCursor}` over `(createdAt DESC, id DESC)`; the counts and
 * retention posture are whole-form extras beside it. There is no `total`/`nextBefore`/`offset`: the only
 * continuation is the opaque `nextCursor`.
 */
export const formSubmissionPageSchema = cursorPageSchema(formSubmissionRowSchema).extend({
  counts: formSubmissionCountsSchema,
  retention: formSubmissionRetentionSchema,
  definitions: z.record(
    z.string(),
    z.object({
      title: z.string(),
      fields: z.array(z.object({ key: z.string(), label: z.string(), type: z.string() })),
    }),
  ),
});

/** Query string of the submissions list: domain filters + the shared `limit`/`cursor` contract. */
export const formSubmissionListQuerySchema = z.strictObject({
  status: formSubmissionStatusSchema.optional(),
  q: z.string().max(600).optional(),
  after: z.string().datetime().optional(),
  before: z.string().datetime().optional(),
  tag: z.string().max(40).optional(),
  ...pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
});

export type FormSubmissionListQuery = z.infer<typeof formSubmissionListQuerySchema>;

/**
 * Bulk operations (RFC-FORM-003 §6 "select → mark spam / delete / add tag").
 *
 * Five actions, five different consequences, so they are named rather than folded into a status field:
 * - `spam` — the row is junk; it stays, labelled, and never enters an audience or a contact export.
 * - `archive` — the row is hidden from the working list but kept (with its files) for the retention window.
 * - `delete` — the row and the objects its answers reference are removed now (the "delete one person's data"
 *   action of the RFC's acceptance list). Irreversible, which is why the name differs from `archive`.
 * - `tag` / `untag` — labels, added to or removed from each selected row. A label is not a lifecycle change: a paid
 *   or archived row can carry one, and tagging never moves a row between the counts.
 *
 * The batch is bounded (`BULK_SUBMISSION_MAX`), because an unbounded id list is an unbounded number of writes and
 * audit rows behind one request.
 */
export const BULK_SUBMISSION_MAX = 100;

export const formSubmissionBulkActionSchema = z.enum(["spam", "archive", "delete", "tag", "untag"]);

export const formSubmissionBulkInputSchema = z
  .object({
    action: formSubmissionBulkActionSchema,
    /** The rows to act on. Every id is authorized against the form in the path, one row at a time. */
    ids: z.array(z.string().uuid()).min(1).max(BULK_SUBMISSION_MAX),
    /**
     * The tags a `tag`/`untag` call applies. Required for those two actions and refused for the other three: an
     * ignored field is how an operator "tags" a selection and gets nothing (or, worse, deletes one).
     */
    tags: z.array(submissionTagSchema).min(1).max(SUBMISSION_TAGS_MAX).optional(),
    /**
     * Delete a settled row anyway (RFC-FORM-003 §6, the settlement decision of L19).
     *
     * Off by default and never implied by a selection: a paid row carries an amount and a currency a refund or an
     * audit may need, so removing it is a settlement decision the operator must state. When it is `true` the audit
     * metadata records the amount, the currency and the flag, which is the condition the commerce owner set.
     */
    force: z.boolean().optional(),
  })
  .superRefine((input, context) => {
    const tagging = input.action === "tag" || input.action === "untag";
    if (tagging && (input.tags === undefined || input.tags.length === 0)) {
      context.addIssue({
        code: "custom",
        path: ["tags"],
        message: `'${input.action}' needs at least one tag`,
      });
    }
    if (!tagging && input.tags !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["tags"],
        message: `tags only apply to 'tag' and 'untag', not '${input.action}'`,
      });
    }
    if (input.force === true && input.action !== "delete") {
      context.addIssue({
        code: "custom",
        path: ["force"],
        message: "force only applies to 'delete'",
      });
    }
  });

/**
 * What a bulk call did, per id. A single `changed: 20` would hide the row that was a paid submission or another
 * form's row, so every refusal is returned with its reason.
 */
export const formSubmissionBulkResultSchema = z.object({
  action: formSubmissionBulkActionSchema,
  requested: z.number().int().nonnegative(),
  changed: z.array(z.string()),
  skipped: z.array(z.object({ id: z.string(), reason: z.string() })),
  /** Audit rows written. Lower than `changed.length` only when the audit sink is unwired or refused. */
  audited: z.number().int().nonnegative(),
});

/**
 * Distribution entry points (RFC-FORM-003 §5.1) for a **published** form.
 *
 * Three ways in, one contract: the canonical page, the embeddable iframe variant and the popup variant all resolve the
 * same slug → the same published revision, so a form cannot be "shared at revision 3 and embedded at revision 5". The
 * URLs are absolute because they are pasted into sites and encoded into QR codes; the snippets are composed
 * server-side so the admin never hand-assembles an iframe.
 */
export const formDistributionEntrySchema = z.object({
  /** Absolute URL an operator can paste or encode. */
  url: z.string(),
  /** Site-relative path, for same-origin links and debugging. */
  path: z.string(),
});

export const formDistributionSchema = z.object({
  formId: z.string(),
  slug: z.string(),
  /** The published revision every entry point resolves to. Distribution of a draft is refused. */
  revision: z.number().int().min(1),
  canonical: formDistributionEntrySchema,
  embed: formDistributionEntrySchema,
  popup: formDistributionEntrySchema,
  /** `<iframe …>` for the inline embed; `loading="lazy"` and no fixed height the form would clip. */
  iframeSnippet: z.string(),
  /** The popup variant's `window.open` call, with a named window so re-triggers reuse one popup. */
  popupSnippet: z.string(),
  /**
   * The RFC's inline embed (`<script src="/embed.js" data-form="slug">`), absolute on the tenant's public origin.
   * The script injects the same iframe and forwards `noname.form.redirect`, so a site owner pastes one line instead
   * of hand-assembling an iframe and its listener. Serving `/embed.js` is the edge/static handoff named in the
   * lane's doc.
   */
  embedScript: z.string(),
  /** Absolute `image/svg+xml` URLs that render the QR for each entry point. */
  qr: z.object({
    canonical: z.string(),
    embed: z.string(),
    popup: z.string(),
  }),
});

export const FORM_CSV_ROUTE = {
  method: "GET",
  path: "/api/forms/:formId/submissions.csv",
} as const;

/** The forms API, as descriptors. */
export const formsRouteTable = {
  list: {
    method: "GET",
    path: "/api/forms",
    query: formListQuerySchema,
    response: formAdminPageSchema,
  },
  create: { method: "POST", path: "/api/forms", response: formAdminRowSchema },
  get: { method: "GET", path: "/api/forms/:formId", response: formAdminRowSchema },
  update: { method: "PUT", path: "/api/forms/:formId", response: formAdminRowSchema },
  /**
   * The settings merge (RFC-FORM-003 §5.3, §6): only the supplied keys are written, `null` removes one. Separate from
   * `PUT` because the whole-definition save is a different intent — an editor shipping a draft — and because a
   * one-setting save must not be able to revert the others.
   */
  patchSettings: {
    method: "PATCH",
    path: "/api/forms/:formId/settings",
    response: formAdminRowSchema,
  },
  publish: { method: "POST", path: "/api/forms/:formId/publish", response: formAdminRowSchema },
  archive: { method: "POST", path: "/api/forms/:formId/archive", response: formAdminRowSchema },
  /**
   * The password gate (RFC-FORM-003 §5.3). Public: a visitor has no account, and the password is the credential. It
   * sets the short-lived signed cookie and answers the token the capability calls carry.
   */
  unlockPassword: {
    method: "POST",
    path: "/api/forms/public/:slug/password",
    response: formPasswordUnlockResultSchema,
  },
  submissions: {
    method: "GET",
    path: "/api/forms/:formId/submissions",
    response: formSubmissionPageSchema,
  },
  submission: {
    method: "GET",
    path: "/api/forms/submissions/:submissionId",
    response: formSubmissionRowSchema,
  },
  deleteSubmission: {
    method: "DELETE",
    path: "/api/forms/submissions/:submissionId",
    response: formSubmissionRowSchema,
  },
  /**
   * One route for the three bulk operations: the selection is the body, the intent is the `action`, and every id is
   * authorized against the form in the path. A per-action route would be three chances to miss a check.
   */
  bulkSubmissions: {
    method: "POST",
    path: "/api/forms/:formId/submissions/bulk",
    response: formSubmissionBulkResultSchema,
  },
  csv: FORM_CSV_ROUTE,
  exportPresets: {
    method: "GET",
    path: "/api/forms/:formId/export-presets",
    response: formExportPresetListSchema,
  },
  /**
   * One preset at a time, by key: an upsert cannot delete the presets a failed list load never showed the operator
   * (the bulk `PUT` that could is not a route).
   */
  saveExportPreset: {
    method: "PUT",
    path: "/api/forms/:formId/export-presets/:key",
    response: formExportPresetListSchema,
  },
  deleteExportPreset: {
    method: "DELETE",
    path: "/api/forms/:formId/export-presets/:key",
    response: formExportPresetListSchema,
  },
  distribution: {
    method: "GET",
    path: "/api/forms/:formId/distribution",
    response: formDistributionSchema,
  },
  /** `image/svg+xml`, not JSON: the QR is an image the share panel and a printed page both use. */
  distributionQr: {
    method: "GET",
    path: "/api/forms/:formId/distribution/qr.svg",
  },
} as const;

/** Fill a forms path's parameters, encoding each. */
export function formsPath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}

export type FormAdminRowDto = z.infer<typeof formAdminRowSchema>;
export type FormDefinitionDto = z.infer<typeof formDefinitionSchema>;
export type FormAdminFieldDto = z.infer<typeof formFieldSchema>;
export type FormStepDto = z.infer<typeof formStepSchema>;
export type FormEndingDto = z.infer<typeof formEndingSchema>;
export type FormComputedDto = z.infer<typeof formComputedSchema>;
export type FormLogicTestDto = z.infer<typeof formLogicTestSchema>;
export type FormSettingsDto = z.infer<typeof formSettingsSchema>;
export type FormSettingsPatchDto = z.infer<typeof formSettingsPatchSchema>;
export type FormPasswordUnlockInputDto = z.infer<typeof formPasswordUnlockInputSchema>;
export type FormPasswordUnlockResultDto = z.infer<typeof formPasswordUnlockResultSchema>;
export type FormFieldFilePolicyDto = z.infer<typeof formFieldFilePolicySchema>;
export type FormFieldPriceDto = z.infer<typeof formFieldPriceSchema>;
export type FormFileReferenceDto = z.infer<typeof formFileReferenceSchema>;
export type FormFileAnswerDto = z.infer<typeof formFileAnswerSchema>;
export type FormPaymentAnswerDto = z.infer<typeof formPaymentAnswerSchema>;
export type RenderedFormDto = z.infer<typeof renderedFormSchema>;
export type RenderCaptureSettingsDto = z.infer<typeof renderCaptureSettingsSchema>;
export type RenderFormResultDto = z.infer<typeof renderFormResultSchema>;
export type SubmitPaymentDto = z.infer<typeof submitPaymentSchema>;
export type SubmitFormResultDto = z.infer<typeof submitFormResultSchema>;
export type SubmissionLogicDto = z.infer<typeof submissionLogicSchema>;
export type FormSubmissionRowDto = z.infer<typeof formSubmissionRowSchema>;
export type FormSubmissionPageDto = z.infer<typeof formSubmissionPageSchema>;
export type FormSubmissionCountsDto = z.infer<typeof formSubmissionCountsSchema>;
export type FormSubmissionRetentionDto = z.infer<typeof formSubmissionRetentionSchema>;
export type FormSubmissionBulkActionDto = z.infer<typeof formSubmissionBulkActionSchema>;
export type FormSubmissionBulkInputDto = z.infer<typeof formSubmissionBulkInputSchema>;
export type FormSubmissionBulkResultDto = z.infer<typeof formSubmissionBulkResultSchema>;
export type FormExportColumnsDto = z.infer<typeof formExportColumnsSchema>;
export type FormExportStatusDto = z.infer<typeof formExportStatusSchema>;
export type FormExportPresetDto = z.infer<typeof formExportPresetSchema>;
export type FormExportPresetListDto = z.infer<typeof formExportPresetListSchema>;
export type FormDistributionEntryDto = z.infer<typeof formDistributionEntrySchema>;
export type FormDistributionDto = z.infer<typeof formDistributionSchema>;
export type UploadTicketGrantDto = z.infer<typeof uploadTicketGrantSchema>;
export type PartialResultDto = z.infer<typeof partialResultSchema>;
export type ResumeResultDto = z.infer<typeof resumeResultSchema>;
export type ConfirmResultDto = z.infer<typeof confirmResultSchema>;
export type OptoutResultDto = z.infer<typeof optoutResultSchema>;
export type UploadDownloadDto = z.infer<typeof uploadDownloadSchema>;
export type UploadUsageDto = z.infer<typeof uploadUsageSchema>;
export type ResumeRequestResultDto = z.infer<typeof resumeRequestResultSchema>;
