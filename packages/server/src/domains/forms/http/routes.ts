import { PERMISSIONS } from "@noname/auth";
import { formDistributionSchema, formExportPresetListSchema } from "@noname/contracts";
import type {
  FormComputedValue,
  FormConditionNode,
  FormEnding,
  FormExportPreset,
  FormField,
  FormLogicTestCase,
  FormStep,
} from "@noname/documents";
import { Hono } from "hono";
import { z } from "zod";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { created, notFound, ok } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { parseBody } from "../../../platform/parse-body";
import { requireHumanPermission } from "../../auth/http/middleware";
import { formDistribution } from "../distribution";
import type { CreateFormInput, FormsService, SubmissionStatus, UpdateFormInput } from "../ports";
import { qrSvg } from "../qr";
import type { FormSubmissionsService } from "../submissions.service";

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
    })
    .optional(),
  consent: z
    .object({
      purpose: z.string().min(1).max(64),
      version: z.string().min(1).max(64),
      policyHref: z.string().max(500).optional(),
    })
    .optional(),
  /** `file` policy: the ticket is minted from this, so it is part of the frozen contract (RFC-FORM-003 Â§3.2). */
  file: z
    .object({
      maxBytes: z.number().int().positive().optional(),
      allowedMimes: z.array(z.string().min(1).max(120)).optional(),
    })
    .optional(),
  /** `payment` price in minor units, pinned in the version (RFC-FORM-003 Â§3.3). */
  price: z
    .object({
      amountMinor: z.number().int().nonnegative(),
      currency: z.string().length(3),
      label: z.string().max(100).optional(),
    })
    .optional(),
  /**
   * Logic (Â§3.1 of RFC-FORM-002). Carried as `z.unknown()` on purpose: the grammar (node shapes, operator set,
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
  settings: z
    .object({
      notifyEmails: z.array(z.string().email()).max(10).optional(),
      confirmationTrigger: z.string().max(100).nullable().optional(),
      successMessage: z.string().max(1000).nullable().optional(),
      successRedirect: z.string().max(1000).nullable().optional(),
      closeAfter: z.number().int().min(1).nullable().optional(),
      closedMessage: z.string().max(1000).nullable().optional(),
      marketing: z.boolean().optional(),
      /** What a submit does with an answer to a field the server derived as hidden (RFC-FORM-002 Â§3). */
      hiddenFieldPolicy: z.enum(["reject", "drop"]).optional(),
      /** Partial capture (RFC-FORM-003 Â§5.2): absent or `enabled:false` means off. */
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
    })
    .optional(),
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .optional(),
});

const submissionStatusSchema = z.enum([
  "submitted",
  "partial",
  "spam",
  "deleted",
  "awaiting_payment",
  "paid",
]);

const submissionQuerySchema = z.object({
  status: submissionStatusSchema.optional(),
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/**
 * The export query (RFC-FORM-003 §6). `preset` names a saved definition; the rest are inline overrides so an operator
 * can narrow a preset without saving a new one. Dates are ISO instants; `lastDays` is the rolling shorthand.
 */
const exportQuerySchema = z.object({
  preset: z.string().min(1).max(48).optional(),
  columns: z.enum(["all", "contact"]).optional(),
  /** Comma-separated lifecycle statuses; omitted means the completed set. */
  statuses: z.string().max(200).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  lastDays: z.coerce.number().int().min(1).max(3650).optional(),
  limit: z.coerce.number().int().min(1).max(10_000).optional(),
});

const qrTargetSchema = z.enum(["canonical", "embed", "popup"]);

type FormWriteBody = z.infer<typeof formWriteSchema>;

/**
 * Types the logic sections at the boundary.
 *
 * The wire schema bounds their *count* (`z.unknown()`); their *grammar* is validated by `validateFormDefinition` â†’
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

/** Copies the wire field, typing the two condition members the grammar owns. */
function fieldConditions(fields: FormWriteBody["fields"]): FormField[] {
  return fields.map((field) => ({
    key: field.key,
    type: field.type,
    label: field.label,
    ...(field.required === undefined ? {} : { required: field.required }),
    ...(field.helper === undefined ? {} : { helper: field.helper }),
    ...(field.placeholder === undefined ? {} : { placeholder: field.placeholder }),
    ...(field.options === undefined ? {} : { options: field.options }),
    ...(field.constraints === undefined ? {} : { constraints: field.constraints }),
    ...(field.consent === undefined ? {} : { consent: field.consent }),
    ...(field.visibleIf === undefined ? {} : { visibleIf: field.visibleIf as FormConditionNode }),
    ...(field.requiredIf === undefined
      ? {}
      : { requiredIf: field.requiredIf as FormConditionNode }),
  }));
}

/**
 * Admin routes for forms and their submissions.
 *
 * Form CRUD goes through the forms service (not the generic content API) because publishing has a gate and freezes a
 * revision — the operator's "Publish" must mean the same thing in the admin, in the API and at submit time.
 */
export function createFormsRoutes(forms: FormsService, submissions: FormSubmissionsService): Hono {
  const routes = new Hono();

  routes.get("/", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    return ok(c, await forms.list(orgId));
  });

  routes.post("/", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const body = parseBody(formWriteSchema.safeParse(await c.req.json()), "form");
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    return created(c, await forms.create(orgId, toFormInput(body)));
  });

  routes.get("/submissions/:submissionId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const found = await submissions.get(orgId, c.req.param("submissionId"));
    return found ? ok(c, found) : notFound(c);
  });

  routes.delete("/submissions/:submissionId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const deleted = await submissions.softDelete(orgId, c.req.param("submissionId"));
    return deleted ? ok(c, deleted) : notFound(c);
  });

  routes.get("/:formId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const found = await forms.get(orgId, c.req.param("formId"));
    return found ? ok(c, found) : notFound(c);
  });

  routes.put("/:formId", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const body = parseBody(formWriteSchema.partial().safeParse(await c.req.json()), "form");
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    return ok(c, await forms.update(orgId, c.req.param("formId"), toFormPatch(body)));
  });

  routes.post("/:formId/publish", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_PUBLISH);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    return ok(c, await forms.publish(orgId, c.req.param("formId")));
  });

  routes.post("/:formId/archive", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_PUBLISH);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    return ok(c, await forms.archive(orgId, c.req.param("formId")));
  });

  routes.get("/:formId/submissions", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const query = submissionQuerySchema.parse({
      status: c.req.query("status") ?? undefined,
      before: c.req.query("before") ?? undefined,
      limit: c.req.query("limit") ?? undefined,
    });
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const page = await submissions.list(orgId, {
      formId: c.req.param("formId"),
      status: query.status as SubmissionStatus | undefined,
      before: query.before ? new Date(query.before) : undefined,
      limit: query.limit,
    });
    return ok(c, page);
  });

  routes.get("/:formId/submissions.csv", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    const formId = c.req.param("formId");
    // The query is parsed, not read: a typo in `columns` or an unknown status must be a named refusal, never a
    // silently different file (an operator downloads a CSV expecting one thing and reads another).
    const query = exportQuerySchema.parse({
      preset: c.req.query("preset") ?? undefined,
      columns: c.req.query("columns") ?? undefined,
      statuses: c.req.query("statuses") ?? undefined,
      from: c.req.query("from") ?? undefined,
      to: c.req.query("to") ?? undefined,
      lastDays: c.req.query("lastDays") ?? undefined,
      limit: c.req.query("limit") ?? undefined,
    });
    const statuses: SubmissionStatus[] | undefined = query.statuses
      ?.split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        const parsed = submissionStatusSchema.safeParse(value);
        if (!parsed.success) {
          throw new ValidationError(
            "statuses",
            `unsupported status '${value}' — use submitted, partial, spam, awaiting_payment or paid`,
          );
        }
        return parsed.data as SubmissionStatus;
      });
    const result = await submissions.exportCsv(orgId, formId, {
      ...(query.preset ? { preset: query.preset } : {}),
      ...(query.columns ? { columns: query.columns } : {}),
      ...(statuses ? { statuses } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
      ...(query.lastDays ? { lastDays: query.lastDays } : {}),
      ...(query.limit ? { limit: query.limit } : {}),
    });
    // A file with a hidden missing tail is worse than an error (RFC-REPORTS-001 Â§6).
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
    const suffix = result.preset ? `-${result.preset}` : "";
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

  routes.put("/:formId/export-presets", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org required" }, 400);
    // The wire schema is the contract's own preset schema: a second validator here is how the shape the panel sends
    // and the shape the service stores drift apart.
    const body = parseBody(
      z.object({ presets: formExportPresetListSchema.shape.presets }).safeParse(await c.req.json()),
      "export presets",
    );
    const presets = await forms.saveExportPresets(
      orgId,
      c.req.param("formId"),
      body.presets as FormExportPreset[],
    );
    return ok(c, formExportPresetListSchema.parse({ presets }));
  });

  // --- Distribution (RFC-FORM-003 §5.1) -------------------------------------------------------------

  /**
   * A share link must point at something a stranger can open: a draft has no published revision, so its URL would
   * render the "unavailable" state. Refused by name rather than shipped as a broken link.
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
      origin: new URL(context.req.url).origin,
    };
  }

  routes.get("/:formId/distribution", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const resolved = await publishedForSharing(c, c.req.param("formId"));
    if (resolved.refusal) return resolved.refusal;
    return ok(
      c,
      formDistributionSchema.parse(
        formDistribution({
          formId: resolved.formId,
          slug: resolved.slug,
          revision: resolved.revision,
          origin: resolved.origin,
        }),
      ),
    );
  });

  routes.get("/:formId/distribution/qr.svg", async (c) => {
    const auth = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (auth instanceof Response) return auth;
    const resolved = await publishedForSharing(c, c.req.param("formId"));
    if (resolved.refusal) return resolved.refusal;
    const target = qrTargetSchema.parse(c.req.query("target") ?? "canonical");
    const distribution = formDistribution({
      formId: resolved.formId,
      slug: resolved.slug,
      revision: resolved.revision,
      origin: resolved.origin,
    });
    const url =
      target === "embed"
        ? distribution.embed.url
        : target === "popup"
          ? distribution.popup.url
          : distribution.canonical.url;
    return c.body(qrSvg(url), 200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      // A QR is a snapshot of one slug: caching it past a slug change would keep an old code alive. The SVG carries
      // no script, and `default-src 'none'` makes that a property of the response rather than of the generator.
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "X-Content-Type-Options": "nosniff",
    });
  });

  return routes;
}
