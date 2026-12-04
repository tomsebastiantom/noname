import { z } from "zod";

/**
 * The forms surface (CON-01): a form's definition, the admin list row, submissions and their pages.
 *
 * Shapes transcribed from `@noname/documents`' form contract — the module the builder, the renderer and the submit handler already share. The contracts package cannot import
 * that one (the dependency runs documents → contracts), so the vocabulary is spelled here and `contract-type-homes` is what keeps the two from drifting.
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
});

export const formSettingsSchema = z.object({
  notifyEmails: z.array(z.string()).optional(),
  confirmationTrigger: z.string().nullable().optional(),
  successMessage: z.string().nullable().optional(),
  successRedirect: z.string().nullable().optional(),
  closeAfter: z.number().int().nonnegative().nullable().optional(),
  closedMessage: z.string().nullable().optional(),
  marketing: z.boolean().optional(),
});

/** The authoring contract. `presentation` is a json-render tree, deliberately untyped here. */
export const formDefinitionSchema = z.object({
  title: z.string(),
  description: z.string().nullable().optional(),
  fields: z.array(formFieldSchema),
  presentation: z.unknown().optional(),
  settings: formSettingsSchema.optional(),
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

export const formSubmissionRowSchema = z.object({
  id: z.string(),
  formId: z.string(),
  formVersion: z.number().int().nonnegative(),
  status: z.string(),
  createdAt: z.string(),
  data: z.record(z.string(), z.unknown()),
  consentVersion: z.string().nullable(),
  clientKey: z.string().nullable(),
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
export type FormAdminFieldDto = z.infer<typeof formFieldSchema>;
export type FormSubmissionRowDto = z.infer<typeof formSubmissionRowSchema>;
export type FormSubmissionPageDto = z.infer<typeof formSubmissionPageSchema>;
