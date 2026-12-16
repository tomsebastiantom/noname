import { PERMISSIONS } from "@noname/auth";
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  formAdminRowSchema,
  formAdminPageSchema,
  formDistributionSchema,
  formExportPresetListSchema,
  formExportPresetSchema,
  formExportStatusSchema,
  formPasswordUnlockInputSchema,
  formPasswordUnlockResultSchema,
  formSettingsInputSchema,
  formSettingsPatchInputSchema,
  formSubmissionBulkInputSchema,
  formSubmissionBulkResultSchema,
  formSubmissionListQuerySchema,
  formSubmissionPageSchema,
  formSubmissionRowSchema,
  formSubmissionStatusSchema,
  formListQuerySchema,
} from "@noname/contracts";
import type {
  FormComputedValue,
  FormConditionNode,
  FormEnding,
  FormField,
  FormFieldConstraints,
  FormFieldFilePolicy,
  FormFieldPrice,
  FormLogicTestCase,
  FormStep,
} from "@noname/documents";
import { Hono } from "hono";
import { z } from "zod";
import { ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { created, error, notFound, ok } from "../../../kernel/http/respond";
import { publicOrigin } from "../../../platform/http/request-origin";
import { getOrgId } from "../../../platform/org";
import { parseBody, parseQuery } from "../../../platform/parse-body";
import { noteSwallowed } from "../../../platform/swallowed";
import { requireHumanPermission } from "../../auth/http/middleware";
import { hashClientAddress } from "../client-address";
import { formDistribution } from "../distribution";
import { formAccessCookie, formAccessCookieName, readCookie } from "../password";
import {
  assertFormListCursorPosition,
  FORM_LIST_CURSOR_KIND,
  formListFingerprint,
} from "../service";
import type {
  CreateFormInput,
  FormDTO,
  FormSubmissionAuditSink,
  FormsService,
  SubmissionDTO,
  SubmissionListFilters,
  SubmissionStatus,
  UpdateFormInput,
} from "../ports";
import { qrSvg } from "../qr";
import {
  assertFormSubmissionCursorPosition,
  DEFAULT_PASSWORD_MESSAGE,
  FORM_SUBMISSION_LIST_CURSOR_KIND,
  formSubmissionCursorCodec,
  formSubmissionListFingerprint,
  type FormSubmissionsService,
  type SubmissionPage,
} from "../submissions.service";
import { embedScriptSnippet, iframeSnippet, popupSnippet } from "./snippets";

const formFieldSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-zA-Z0-9_]*$/, "field key must be camelCase or snake_case"),
  type: z.enum([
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
  ]),
  // A plain string, or a locale map (`{ "en": "Email", "fr": "Courriel" }`). The form validator rejects empty maps.
  label: z.union([
    z.string().min(1).max(200),
    z.record(z.string().min(2).max(35), z.string().min(1).max(200)),
  ]),
  required: z.boolean().optional(),
  helper: z.string().max(500).optional(),
  placeholder: z.string().max(200).optional(),
  options: z
    .array(z.object({ value: z.string().min(1).max(100), label: z.string().min(1).max(200) }))
    .optional(),
  constraints: z
    .object({
      minLength: z.number().int().min(0).max(10_000).optional(),
      maxLength: z.number().int().min(1).max(10_000).optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      pattern: z.string().max(500).optional(),
      rows: z.number().int().min(1).max(30).optional(),
      maxRating: z.number().int().min(3).max(10).optional(),
      /** `file` only: how many uploads one answer may hold (RFC-FORM-003 §3.2 quota, `DEFAULT_MAX_FILES` when absent). */
      maxFiles: z.number().int().positive().optional(),
    })
    .optional(),
  consent: z
    .object({
      purpose: z.string().min(1).max(64),
      version: z.string().min(1).max(64),
      policyHref: z.string().max(500).optional(),
    })
    .optional(),
  /** `file` policy: the ticket is minted from this, so it is part of the frozen contract (RFC-FORM-003 §3.2). */
  file: z
    .object({
      maxBytes: z.number().int().positive().optional(),
      allowedMimes: z.array(z.string().min(1).max(120)).optional(),
    })
    .optional(),
  /** `payment` price in minor units, pinned in the version (RFC-FORM-003 §3.3). */
  price: z
    .object({
      amountMinor: z.number().int().nonnegative(),
      currency: z.string().length(3),
      label: z.string().max(100).optional(),
    })
    .optional(),
  /**
   * Logic (§3.1 of RFC-FORM-002). Carried as `z.unknown()` on purpose: the grammar (node shapes, operator set,
   * limits, forward references) is owned by `validateFormLogic` in `@noname/documents`, which the service runs on
   * create, update and publish. Spelling it again here would be a second grammar to drift from — and a `z.object`
   * would *strip* the keys silently, which is the one outcome that loses an operator's logic without an error.
   * `z.custom<T>()` was worse than this: it typed the value while validating nothing, which reads as a parse.
   */
  visibleIf: z.unknown().optional(),
  requiredIf: z.unknown().optional(),
});

const formWriteSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  fields: z.array(formFieldSchema).min(1).max(100),
  presentation: z.unknown().optional(),
  /** Steps, endings, computed values and the logic fixtures — bounded here, validated by `validateFormLogic`. */
  steps: z.array(z.unknown()).max(20).optional(),
  endings: z.array(z.unknown()).max(20).optional(),
  computed: z.array(z.unknown()).max(20).optional(),
  logicTests: z.array(z.unknown()).max(25).optional(),
  /**
   * The settings half comes from the **contract** (`formSettingsInputSchema`), not a local copy: `PATCH` merges into
   * the same shape, and two declarations of "what a setting may be" is how a one-key save ends up weaker than the
   * editor's save. The bounds are the ones this route has always enforced.
   */
  settings: formSettingsInputSchema.optional(),
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .optional(),
});

// The contract's own query schema: status vocabulary, search bound, date window, label and the shared
// `limit`/`cursor` fields. Strict on purpose so legacy `offset`/`nextBefore` are refused, not ignored.
const submissionQuerySchema = formSubmissionListQuerySchema;

/**
 * The bulk body is the **contract's** schema, not a copy: the route used to re-declare the same object, which is two
 * definitions of one wire shape (the bound, the action names, the uuid rule) waiting to disagree.
 */
const bulkSchema = formSubmissionBulkInputSchema;

/**
 * The export query (RFC-FORM-003 §6). `preset` names a saved definition; the rest are inline overrides so an operator
 * can narrow a preset without saving a new one. Dates are ISO instants; `lastDays` is the rolling shorthand.
 */
const exportQuerySchema = z.object({
  preset: z.string().min(1).max(48).optional(),
  columns: z.enum(["all", "contact"]).optional(),
  /** Comma-separated lifecycle statuses; omitted means the default response set. */
  statuses: z.string().max(200).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  lastDays: z.coerce.number().int().min(1).max(3650).optional(),
  limit: z.coerce.number().int().min(1).max(10_000).optional(),
});

const qrTargetSchema = z.enum(["canonical", "embed", "popup"]);

const formUpdateSchema = formWriteSchema.partial().extend({
  /** Digest of the draft this save was derived from; a mismatch is a concurrent edit (409 FORM_PATCH_STALE). */
  baseHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

type FormWriteBody = z.infer<typeof formWriteSchema>;

type WireFormField = FormWriteBody["fields"][number];

/**
 * The body schema is the **only** mirror of `FormField` left in this file (see `fieldConditions`), so it is gated
 * against the domain type instead of trusted to a comment.
 *
 * Walk-c D-01 is the reason this exists. The mapping and the schema were two hand-maintained copies of the same member
 * list, and both had lost `file` and `price`: an upload field's policy silently reverted to the defaults on every
 * `POST/PUT /api/forms`, and a payment form could not be created at all — the write dropped the price and the stored
 * definition was then refused with `400 "a payment field needs a positive integer price in minor units"`. Auditing the
 * whole type against the mapping found a third loss a level down: `constraints.maxFiles`, the per-answer upload ceiling
 * the ticket quota is minted from.
 *
 * `Mirrors` resolves to `true` when every domain member is declared on the wire; when one is not, it resolves to a
 * description naming it, and the `true` below stops compiling. That is the point: the gate runs at `pnpm typecheck`,
 * so a member added to `FormField` (or to a shape it carries) cannot be silently stripped by zod on the next save.
 */
type MissingFromWire<TDomain, TWire> = Exclude<keyof TDomain, keyof TWire>;
type Mirrors<T> = [T] extends [never] ? true : { missingFromWire: T };

export const WIRE_FIELD_COVERAGE: {
  field: Mirrors<MissingFromWire<FormField, WireFormField>>;
  constraints: Mirrors<
    MissingFromWire<FormFieldConstraints, NonNullable<WireFormField["constraints"]>>
  >;
  file: Mirrors<MissingFromWire<FormFieldFilePolicy, NonNullable<WireFormField["file"]>>>;
  price: Mirrors<MissingFromWire<FormFieldPrice, NonNullable<WireFormField["price"]>>>;
  /** The other direction: a wire member the domain type does not declare would travel into the stored definition. */
  extras: Mirrors<MissingFromWire<WireFormField, FormField>>;
} = { field: true, constraints: true, file: true, price: true, extras: true };

/**
 * Types the logic sections at the boundary.
 *
 * The wire schema bounds their *count* (`z.unknown()`); their *grammar* is validated by `validateFormDefinition` ->
 * `validateFormLogic` inside the service, which is the only place that can decide forward references, limits and
 * arithmetic. This function is therefore a declaration, not a second parser — and it is one named place rather than
 * a cast per call site.
 */
function toFormInput(body: FormWriteBody): CreateFormInput {
  const { steps, endings, computed, logicTests, fields, ...rest } = body;
  return {
    ...rest,
    fields: fieldConditions(fields),
    ...(steps === undefined ? {} : { steps: steps as FormStep[] }),
    ...(endings === undefined ? {} : { endings: endings as FormEnding[] }),
    ...(computed === undefined ? {} : { computed: computed as FormComputedValue[] }),
    ...(logicTests === undefined ? {} : { logicTests: logicTests as FormLogicTestCase[] }),
  };
}

function toFormPatch(body: Partial<FormWriteBody>): UpdateFormInput {
  const { steps, endings, computed, logicTests, fields, ...rest } = body;
  return {
    ...rest,
    ...(fields === undefined ? {} : { fields: fieldConditions(fields) }),
    ...(steps === undefined ? {} : { steps: steps as FormStep[] }),
    ...(endings === undefined ? {} : { endings: endings as FormEnding[] }),
    ...(computed === undefined ? {} : { computed: computed as FormComputedValue[] }),
    ...(logicTests === undefined ? {} : { logicTests: logicTests as FormLogicTestCase[] }),
  };
}

/**
 * Types the wire field as the domain one, typing the two condition members the grammar owns.
 *
 * This used to rebuild each field from a hand-maintained member list, which is the defect walk-c D-01 recorded: the
 * list was a copy of the `FormField` interface, and the copy had fallen behind it (`file`, `price`, and
 * `constraints.maxFiles` were dropped). Nothing is listed here now — the body schema declares the members and zod has
 * already stripped every key it does not declare, so copying the parsed object through cannot lose a member, and cannot
 * carry an arbitrary key into the stored definition either. `WIRE_FIELD_COVERAGE` is what keeps the schema complete.
 */
function fieldConditions(fields: FormWriteBody["fields"]): FormField[] {
  return fields.map((field) => {
    const { visibleIf, requiredIf, ...rest } = field;
    const parsed: FormField = {
      // Everything the body schema declared, exactly as zod parsed it — no member list to fall behind `FormField`.
      ...rest,
      ...(visibleIf === undefined ? {} : { visibleIf: visibleIf as FormConditionNode }),
      ...(requiredIf === undefined ? {} : { requiredIf: requiredIf as FormConditionNode }),
    };
    return parsed;
  });
}

/**
 * A submission DTO projected onto the wire shape (CON-01).
 *
 * The domain's row holds `Date` objects — the values it reasons about — while the contract carries ISO strings.
 * Parsing the DTO directly made **every list response with at least one row a 500** (zod refuses a `Date` where the
 * schema says string), and the empty-page fixture hid it: the headline surface answered 500 on the demo data. The
 * projection is explicit, not a cast, so the response and the contract describe the same shape; and the payment
 * reference is included only when the row actually holds one (`state` and the amount are part of the contract's
 * shape, and a `null` state belongs to no client).
 */
function submissionRowWire(row: SubmissionDTO): Record<string, unknown> {
  const payment =
    row.payment && row.payment.state !== null && row.payment.amountMinor !== null
      ? {
          checkoutId: row.payment.checkoutId,
          provider: row.payment.provider,
          amountMinor: row.payment.amountMinor,
          currency: row.payment.currency ?? "",
          state: row.payment.state,
        }
      : null;
  return {
    id: row.id,
    formId: row.formId,
    formVersion: row.formVersion,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    submittedAt: row.submittedAt?.toISOString() ?? null,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    data: row.data,
    consentVersion: row.consentVersion,
    clientKey: row.clientKey,
    logic: row.logic,
    // Always present, never null: an untagged row is `[]`, so a client can map over it without a guard.
    tags: row.tags,
    payment,
  };
}

/**
 * Parse a body and, on failure, refuse with **the field and the rule**.
 *
 * `parseBody` answers a stable `Validation failed for body: Invalid form settings`, which is the right shape for a
 * whole-form save (the editor validates before it posts) and the wrong one for the one-key settings route: the panel
 * renders the operator's own value, and "invalid body" does not say that `password` is five characters short or that
 * `closeAfter` must be at least 1. Same status, same code, a message that names the key.
 */
function namedBody<T>(
  result: { success: true; data: T } | { success: false; error: z.ZodError },
  label: string,
): T {
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue?.path.join(".") || label;
  throw new ValidationError(path, issue?.message ?? `Invalid ${label}`);
}

/**
 * A form DTO projected onto the wire shape (CON-01).
 *
 * Same rule, and the same bug behind it, as `submissionRowWire`: the domain row carries a `Date` (`updatedAt`) and the
 * contract carries an ISO string, so parsing the DTO directly would 500 every form response. The projection is
 * explicit and the response is parsed, which is what makes "every route in this file validates its payload" true
 * rather than aspirational.
 */
function formRowWire(row: FormDTO): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    status: row.status,
    revision: row.revision,
    definition: row.definition,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function formRowsWire(rows: FormDTO[]): Record<string, unknown>[] {
  return rows.map(formRowWire);
}

/** The page as the wire carries it: the same rows through `submissionRowWire`, the summary fields already wire-shaped. */
function submissionPageWire(page: SubmissionPage): Record<string, unknown> {
  return { ...page, items: page.items.map(submissionRowWire) };
}

/**
 * Admin routes for forms and their submissions.
 *
 * Form CRUD goes through the forms service (not the generic content API) because publishing has a gate and freezes a
 * revision — the operator's "Publish" must mean the same thing in the admin, in the API and at submit time.
 */
export function createFormsRoutes(
  forms: FormsService,
  submissions: FormSubmissionsService,
  /** The evidence sink for a credential change (set/cleared). Absent, the save still happens and nothing claims a row. */
  options: {
    audit?: FormSubmissionAuditSink;
    /**
     * The shared opaque-cursor codec. Composition may inject it; absent, the same lazy env-configured
     * codec the service uses is resolved on the first page that needs a cursor.
     */
    cursorCodec?: CursorCodec;
  } = {},
): Hono {
  const routes = new Hono();
  const resolveCursorCodec = () => options.cursorCodec ?? formSubmissionCursorCodec();
  const audit = options.audit;

  // --- The public password gate (RFC-FORM-003 §5.3) -------------------------------------------------
  //
  // Registered first and under a **static** first segment (`public`), so no admin pattern can shadow it and this
  // pattern can never be read as a form id. It is the one public route in this file: a visitor has no account, the
  // password is the credential, and the route's job is to trade it for a short-lived signed token while setting the
  // cookie that lets a reload resume the session.
  //
  // Handoff: the edge admits `POST /api/capabilities/…` without a JWT and nothing else, so this path needs an entry in
  // `packages/workers/src/routes/route-manifest.ts` (public, `orgFrom: "host"`) before it is reachable in production.
  // It works locally because the dev server proxies `/api` to the origin.
  routes.post("/public/:slug/password", async (c) => {
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    // An absent body means "resume from the cookie": the client sends `{}` for that, and a bare POST should behave the
    // same rather than 400 as malformed JSON.
    const raw = (await c.req.json().catch(() => ({}))) as unknown;
    const body = parseBody(formPasswordUnlockInputSchema.safeParse(raw), "password unlock");
    const slug = c.req.param("slug");
    // The slug in the path becomes a **cookie name**, so it is validated before it is interpolated into a header: a
    // slug is `[a-z0-9-]` by construction (create/update enforce the pattern), so anything else cannot be a form and
    // is answered as one that does not exist rather than reflected into `Set-Cookie`.
    if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(slug)) return notFound(c);
    const cookieName = formAccessCookieName(slug);
    const ipHash = hashClientAddress(c.req.header("x-client-address")?.trim() || undefined, orgId);
    // `Secure` follows the origin the page was served from, not the deployment's mood: a preview deployment behind
    // https must not hand the token to a plain-http hop.
    const secure = new URL(publicOrigin(c)).protocol === "https:";
    // Two answers that carry a credential are never cached by a shared cache.
    c.header("Cache-Control", "no-store");

    if (body.password !== undefined) {
      const grant = await submissions.unlockWithPassword(orgId, slug, body.password, { ipHash });
      c.header("Set-Cookie", formAccessCookie({ slug, token: grant.accessToken, secure }));
      return ok(c, formPasswordUnlockResultSchema.parse({ unlocked: true, ...grant }));
    }

    const carried = readCookie(c.req.header("cookie"), cookieName);
    if (carried) {
      // Re-declared with the deadline the token already had: the window is absolute from the password, so a leaked
      // cookie cannot be refreshed forever by calling this endpoint (see `resumeAccess`).
      const grant = await submissions.resumeAccess(orgId, slug, carried);
      if (grant) {
        const remaining = Math.max(
          0,
          Math.floor((Date.parse(grant.expiresAt) - Date.now()) / 1000),
        );
        c.header(
          "Set-Cookie",
          formAccessCookie({ slug, token: grant.accessToken, maxAgeSeconds: remaining, secure }),
        );
        return ok(c, formPasswordUnlockResultSchema.parse({ unlocked: true, ...grant }));
      }
    }
    // The same sentence the render's gate page carries: "not unlocked" is not a hint about whether a password exists.
    return error(c, DEFAULT_PASSWORD_MESSAGE, 401, "FORM_PASSWORD_REQUIRED");
  });

  routes.get("/", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const parsed = formListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "forms query",
        issue?.message ?? "Invalid forms query",
      );
    }
    // Resolve the codec only when a cursor is supplied: a first/final page must work without keys.
    let limit = parsed.data.limit;
    let position = null;
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: resolveCursorCodec(),
        kind: FORM_LIST_CURSOR_KIND,
        fingerprint: formListFingerprint(),
        defaultLimit: DEFAULT_PAGE_LIMIT,
        maxLimit: MAX_PAGE_LIMIT,
      });
      limit = request.limit;
      position =
        request.position === null ? null : assertFormListCursorPosition(request.position);
    }
    const page = await forms.list(orgId, { limit, position });
    return ok(
      c,
      formAdminPageSchema.parse({
        items: formRowsWire(page.items),
        nextCursor: page.nextCursor,
      }),
    );
  });

  routes.post("/", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const body = parseBody(formWriteSchema.safeParse(await c.req.json()), "form");
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    return created(
      c,
      formAdminRowSchema.parse(formRowWire(await forms.create(orgId, toFormInput(body)))),
    );
  });

  routes.get("/submissions/:submissionId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const found = await submissions.get(orgId, c.req.param("submissionId"));
    return found ? ok(c, formSubmissionRowSchema.parse(submissionRowWire(found))) : notFound(c);
  });

  routes.delete("/submissions/:submissionId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    // `DELETE` means delete: the row and its objects, gone now. It is the same operation as the bulk `delete`
    // action, so the two cannot drift into "one tombstones and one purges" under the same word — including the
    // settlement guard: a paid row needs `?force=true`, which records the amount and currency in the audit trail.
    const force = parseQuery(
      z.object({ force: z.enum(["true", "false"]).optional() }).safeParse({
        force: c.req.query("force") ?? undefined,
      }),
      "delete options",
    );
    const removed = await submissions.remove(orgId, c.req.param("submissionId"), {
      force: force.force === "true",
      // The same evidence the bulk action writes: the trail names the person who asked for the delete, and — for a
      // settled row — the amount, the currency and the force flag, written *before* the row goes.
      actor: { actorType: "user", actorId: auth.userId },
    });
    return removed ? ok(c, formSubmissionRowSchema.parse(submissionRowWire(removed))) : notFound(c);
  });

  routes.get("/:formId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const found = await forms.get(orgId, c.req.param("formId"));
    return found ? ok(c, formAdminRowSchema.parse(formRowWire(found))) : notFound(c);
  });

  routes.put("/:formId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const body = parseBody(formUpdateSchema.safeParse(await c.req.json()), "form");
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const { baseHash, ...rest } = body;
    const updated = await forms.update(orgId, c.req.param("formId"), toFormPatch(rest), baseHash);
    return ok(c, formAdminRowSchema.parse(formRowWire(updated)));
  });

  /**
   * Merge a settings patch (RFC-FORM-003 §5.3, §6).
   *
   * Only the keys in the body are written; `null` removes one. That is what makes a one-setting save (retention, the
   * closed message, the password) unable to revert a setting another tab saved — the residual L17 recorded as D13 and
   * could only work around by re-reading first. `baseHash` is the digest of the definition the client holds, so a
   * concurrent definition save is still refused with `FORM_PATCH_STALE` (409).
   *
   * The password is the one write-only value here: the body carries the plaintext, `patchSettings` hashes it, and the
   * response (like every read) carries `passwordProtected` instead.
   */
  routes.patch("/:formId/settings", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    // The refusal names the key and the bound (`password: must be at least 8 characters`), not a bare "invalid body":
    // a one-key route is used by controls that show the operator's own value, and "invalid body" is unactionable.
    const body = namedBody(
      formSettingsPatchInputSchema.safeParse(await c.req.json()),
      "form settings",
    );
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const { baseHash, ...patch } = body;
    const formId = c.req.param("formId");
    const updated = await forms.patchSettings(orgId, formId, patch, baseHash);
    // A credential change is an event: who set or cleared the gate, on which form, and when. Never the value, and
    // never the hash — the audit row records the intent, not the secret.
    if (audit && (patch.password !== undefined || patch.password === null)) {
      const cleared = patch.password === null;
      try {
        await audit({
          orgId,
          action: cleared ? "forms.form.password_cleared" : "forms.form.password_set",
          actorType: "user",
          actorId: auth.userId,
          subjectType: "form",
          subjectId: formId,
          metadata: { formId },
        });
      } catch (cause) {
        noteSwallowed("forms.routes.password-audit", cause);
      }
    }
    return ok(c, formAdminRowSchema.parse(formRowWire(updated)));
  });

  routes.post("/:formId/publish", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_PUBLISH);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const published = await forms.publish(orgId, c.req.param("formId"));
    return ok(c, formAdminRowSchema.parse(formRowWire(published.form)));
  });

  routes.post("/:formId/archive", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_PUBLISH);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    return ok(
      c,
      formAdminRowSchema.parse(formRowWire(await forms.archive(orgId, c.req.param("formId")))),
    );
  });

  routes.get("/:formId/submissions", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const parsed = submissionQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      // Invalid limit/cursor keep the shared named 400 codes; unknown legacy fields (for example
      // `offset`/`nextBefore`) and invalid filters are a plain bad request because the query is strict.
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "submissions query",
        issue?.message ?? "Invalid submissions query",
      );
    }
    const query = parsed.data;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const filter: SubmissionListFilters = {
      formId: c.req.param("formId"),
      status: query.status as SubmissionStatus | undefined,
      ...(query.q === undefined ? {} : { q: query.q }),
      ...(query.tag === undefined ? {} : { tag: query.tag }),
      ...(query.after ? { after: new Date(query.after) } : {}),
      ...(query.before ? { before: new Date(query.before) } : {}),
    };
    // Resolve the codec only when a cursor is supplied: a first/final page must work without keys.
    let limit = query.limit;
    let position = null;
    if (query.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: resolveCursorCodec(),
        kind: FORM_SUBMISSION_LIST_CURSOR_KIND,
        fingerprint: formSubmissionListFingerprint(filter),
        defaultLimit: DEFAULT_PAGE_LIMIT,
        maxLimit: MAX_PAGE_LIMIT,
      });
      limit = request.limit;
      position =
        request.position === null ? null : assertFormSubmissionCursorPosition(request.position);
    }
    const page = await submissions.list(orgId, filter, { limit, position });
    return ok(c, formSubmissionPageSchema.parse(submissionPageWire(page)));
  });

  /**
   * Bulk spam/archive/delete (RFC-FORM-003 §6). **One route**, because the three actions share every guard: the
   * operator permission, the org, the form in the path, the batch bound and the per-id check. Three routes would be
   * three chances to forget one.
   *
   * The actor travels into the audit row (who marked this spam), and the response is parsed against the contract so
   * a per-id outcome that lost its reason cannot leave the server.
   */
  routes.post("/:formId/submissions/bulk", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const body = parseBody(bulkSchema.safeParse(await c.req.json()), "bulk operations");
    const result = await submissions.bulk(
      orgId,
      c.req.param("formId"),
      {
        action: body.action,
        ids: body.ids,
        ...(body.tags === undefined ? {} : { tags: body.tags }),
        ...(body.force === undefined ? {} : { force: body.force }),
      },
      // The guard requires a human, so the actor is always a user with an id: the audit row names a person.
      { actorType: "user", actorId: auth.userId },
    );
    return ok(c, formSubmissionBulkResultSchema.parse(result));
  });

  routes.get("/:formId/submissions.csv", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const formId = c.req.param("formId");
    // The query is parsed, not read: a typo in `columns` or an unknown status must be a named refusal, never a
    // silently different file (an operator downloads a CSV expecting one thing and reads another).
    const query = parseQuery(
      exportQuerySchema.safeParse({
        preset: c.req.query("preset") ?? undefined,
        columns: c.req.query("columns") ?? undefined,
        statuses: c.req.query("statuses") ?? undefined,
        from: c.req.query("from") ?? undefined,
        to: c.req.query("to") ?? undefined,
        lastDays: c.req.query("lastDays") ?? undefined,
        limit: c.req.query("limit") ?? undefined,
      }),
      "export query",
    );
    // A present-but-empty `statuses` (`?statuses=` or `?statuses=,`) is a malformed request, not "no filter": letting
    // it through made an empty list mean *every* status downstream, which leaked partials and spam into a contacts
    // export that says it excludes them.
    const statuses: SubmissionStatus[] | undefined =
      query.statuses === undefined
        ? undefined
        : (() => {
            const parsed = query.statuses
              .split(",")
              .map((value) => value.trim())
              .filter(Boolean);
            if (parsed.length === 0) {
              throw new ValidationError(
                "statuses",
                "statuses must name at least one status, or be omitted for the completed set",
              );
            }
            return parsed.map((value) => {
              const status = formExportStatusSchema.safeParse(value);
              if (!status.success) {
                throw new ValidationError(
                  "statuses",
                  `unsupported status '${value}' — use submitted, partial, spam, awaiting_payment or paid`,
                );
              }
              return status.data as SubmissionStatus;
            });
          })();
    const result = await submissions.exportCsv(orgId, formId, {
      ...(query.preset ? { preset: query.preset } : {}),
      ...(query.columns ? { columns: query.columns } : {}),
      ...(statuses ? { statuses } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
      ...(query.lastDays ? { lastDays: query.lastDays } : {}),
      ...(query.limit ? { limit: query.limit } : {}),
    });
    // A file with a hidden missing tail is worse than an error (RFC-REPORTS-001 §6).
    if (result.truncated) {
      return c.json(
        {
          error: `Export exceeds the ${result.cap.toLocaleString()} row cap`,
          cap: result.cap,
          hint: "Narrow the date range or filter by status, then export again.",
        },
        413,
      );
    }
    // The preset name travels in the filename: two exports of the same form must be distinguishable on disk.
    // The key is validated by the storage gate, but a filename is not the place to trust that: strip to the safe set.
    const suffix = result.preset ? `-${result.preset.replace(/[^a-z0-9_-]/g, "")}` : "";
    return c.body(result.csv, 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="form-${formId}${suffix}.csv"`,
    });
  });

  // --- Export presets (RFC-FORM-003 §6) -------------------------------------------------------------

  routes.get("/:formId/export-presets", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const presets = await forms.readExportPresets(orgId, c.req.param("formId"));
    return ok(c, formExportPresetListSchema.parse({ presets }));
  });

  routes.put("/:formId/export-presets/:key", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    // The wire schema is the contract's own preset schema: a second validator here is how the shape the panel sends
    // and the shape the service stores drift apart.
    const body = parseBody(formExportPresetSchema.safeParse(await c.req.json()), "export preset");
    const key = c.req.param("key");
    if (body.key !== key) {
      // The URL names the resource; a body that renames it would upsert one key while the operator thought it was
      // editing another.
      throw new ValidationError("key", "the preset key in the body must match the key in the path");
    }
    const presets = await forms.saveExportPreset(orgId, c.req.param("formId"), body);
    return ok(c, formExportPresetListSchema.parse({ presets }));
  });

  routes.delete("/:formId/export-presets/:key", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const presets = await forms.deleteExportPreset(
      orgId,
      c.req.param("formId"),
      c.req.param("key"),
    );
    return ok(c, formExportPresetListSchema.parse({ presets }));
  });

  // --- Distribution (RFC-FORM-003 §5.1) -------------------------------------------------------------

  /**
   * A share link must point at something a stranger can open: a draft has no published revision, so its URL would
   * render the "unavailable" state, and an archived form has one but is closed on purpose (RFC-FORM-003 §5.3 —
   * `archived` is the "manual pause", answered 410 rather than "never published"). Refused by name, never shipped as a
   * broken link.
   */
  async function publishedForSharing(
    context: Parameters<typeof requireHumanPermission>[0],
    formId: string,
  ): Promise<
    | { refusal: Response }
    | {
        refusal?: undefined;
        orgId: string;
        formId: string;
        slug: string;
        revision: number;
        origin: string;
      }
  > {
    const orgId = getOrgId(context);
    if (!orgId) return { refusal: context.json({ error: "org required" }, 400) };
    const form = await forms.get(orgId, formId);
    if (!form) return { refusal: notFound(context) };
    if (form.status === "archived") {
      return {
        refusal: context.json(
          {
            error:
              "this form is archived — its published revision is closed, so a share link would 410",
            code: "FORM_ARCHIVED",
          },
          410,
        ),
      };
    }
    const published = await forms.resolvePublished(orgId, formId);
    if (!published) {
      return {
        refusal: context.json(
          {
            error:
              "this form has never been published — a share link to a draft would open nothing",
            code: "FORM_NOT_PUBLISHED",
          },
          409,
        ),
      };
    }
    return {
      orgId,
      formId,
      slug: published.form.slug,
      revision: published.form.revision,
      // The **public** origin: behind the edge `new URL(c.req.url).origin` is the internal address, so every share
      // link, embed URL and QR payload would point at a host no visitor can reach.
      origin: publicOrigin(context),
    };
  }

  routes.get("/:formId/distribution", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const resolved = await publishedForSharing(c, c.req.param("formId"));
    if (resolved.refusal) return resolved.refusal;
    const links = formDistribution({
      formId: resolved.formId,
      slug: resolved.slug,
      revision: resolved.revision,
      origin: resolved.origin,
    });
    // The domain composes links; the HTTP layer composes the markup that carries them.
    return ok(
      c,
      formDistributionSchema.parse({
        ...links,
        iframeSnippet: iframeSnippet({
          url: links.embed.url,
          origin: links.origin,
          formId: links.formId,
        }),
        popupSnippet: popupSnippet({
          url: links.popup.url,
          origin: links.origin,
          formId: links.formId,
        }),
        // The RFC's one-line embed. It points at the tenant's public origin, the same one the links use, so a
        // preview deployment's snippet cannot accidentally embed production.
        embedScript: embedScriptSnippet({ origin: links.origin, slug: links.slug }),
      }),
    );
  });

  routes.get("/:formId/distribution/qr.svg", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const resolved = await publishedForSharing(c, c.req.param("formId"));
    if (resolved.refusal) return resolved.refusal;
    const target = parseQuery(
      qrTargetSchema.safeParse(c.req.query("target") ?? "canonical"),
      "qr target",
    );
    const links = formDistribution({
      formId: resolved.formId,
      slug: resolved.slug,
      revision: resolved.revision,
      origin: resolved.origin,
    });
    const url =
      target === "embed"
        ? links.embed.url
        : target === "popup"
          ? links.popup.url
          : links.canonical.url;
    return c.body(qrSvg(url), 200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      // A QR is a snapshot of one slug: caching it past a slug change would keep an old code alive. The SVG carries
      // no script, and `default-src 'none'` makes that a property of the response rather than of the generator.
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'",
      "X-Content-Type-Options": "nosniff",
    });
  });

  return routes;
}
