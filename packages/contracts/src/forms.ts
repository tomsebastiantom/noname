import { z } from "zod";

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
  visibleIf: formConditionSchema.optional(),
  requiredIf: formConditionSchema.optional(),
});

export const formSettingsSchema = z.object({
  notifyEmails: z.array(z.string()).optional(),
  confirmationTrigger: z.string().nullable().optional(),
  successMessage: z.string().nullable().optional(),
  successRedirect: z.string().nullable().optional(),
  closeAfter: z.number().int().nonnegative().nullable().optional(),
  closedMessage: z.string().nullable().optional(),
  marketing: z.boolean().optional(),
  hiddenFieldPolicy: z.enum(["reject", "drop"]).optional(),
});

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

export const formAdminRowsSchema = z.array(formAdminRowSchema);

/**
 * The anonymous capability responses.
 *
 * They are parsed on the client (`forms-api.ts`) like every other wire read (CON-01): a render that lost `fields`, or a
 * submit that lost the authoritative `ending`, must fail loudly in the browser rather than render a half-form.
 */
export const renderedFormSchema = z.object({
  formId: z.string(),
  version: z.number().int().nonnegative(),
  definition: formDefinitionSchema,
  presentation: z.unknown().optional(),
});

export const renderFormResultSchema = z.union([
  z.object({ closed: z.literal(false), form: renderedFormSchema }),
  z.object({ closed: z.literal(true), message: z.string().nullable() }),
]);

export const submitFormResultSchema = z.object({
  submissionId: z.string(),
  status: z.enum(["submitted", "spam"]),
  /** The server's own derivation: the client shows what it derived while typing, the server wins. */
  ending: z.string().nullable(),
  computed: z.record(z.string(), z.number()),
});

/** What the server believed it rendered — stored with the row, never read back for validation. */
export const submissionLogicSchema = z.object({
  visible: z.array(z.string()),
  computed: z.record(z.string(), z.number()),
  ending: z.string().nullable(),
});

export const formSubmissionRowSchema = z.object({
  id: z.string(),
  formId: z.string(),
  formVersion: z.number().int().nonnegative(),
  status: z.string(),
  createdAt: z.string(),
  data: z.record(z.string(), z.unknown()),
  consentVersion: z.string().nullable(),
  clientKey: z.string().nullable(),
  logic: submissionLogicSchema.nullable().optional(),
});

/** Field labels per form revision, keyed `${formId}:${formVersion}` — the contract each row was checked against. */
export const formSubmissionPageSchema = z.object({
  items: z.array(formSubmissionRowSchema),
  nextBefore: z.string().nullable(),
  definitions: z.record(
    z.string(),
    z.object({
      title: z.string(),
      fields: z.array(z.object({ key: z.string(), label: z.string(), type: z.string() })),
    }),
  ),
});

export const FORM_CSV_ROUTE = {
  method: "GET",
  path: "/api/forms/:formId/submissions.csv",
} as const;

/** The forms API, as descriptors. */
export const formsRouteTable = {
  list: { method: "GET", path: "/api/forms", response: formAdminRowsSchema },
  create: { method: "POST", path: "/api/forms", response: formAdminRowSchema },
  get: { method: "GET", path: "/api/forms/:formId", response: formAdminRowSchema },
  update: { method: "PUT", path: "/api/forms/:formId", response: formAdminRowSchema },
  publish: { method: "POST", path: "/api/forms/:formId/publish", response: formAdminRowSchema },
  archive: { method: "POST", path: "/api/forms/:formId/archive", response: formAdminRowSchema },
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
    response: z.object({}),
  },
  csv: FORM_CSV_ROUTE,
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
export type RenderedFormDto = z.infer<typeof renderedFormSchema>;
export type RenderFormResultDto = z.infer<typeof renderFormResultSchema>;
export type SubmitFormResultDto = z.infer<typeof submitFormResultSchema>;
export type SubmissionLogicDto = z.infer<typeof submissionLogicSchema>;
export type FormSubmissionRowDto = z.infer<typeof formSubmissionRowSchema>;
export type FormSubmissionPageDto = z.infer<typeof formSubmissionPageSchema>;
