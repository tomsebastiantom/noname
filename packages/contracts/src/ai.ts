import { z } from "zod";
import {
  formComputedSchema,
  formDefinitionSchema,
  formEndingSchema,
  formFieldOptionSchema,
  formFieldSchema,
  formFieldTypeSchema,
  formLogicTestSchema,
  formStepSchema,
} from "./forms";

/**
 * The fourth AI generation target: a prompt becomes a **draft form proposal** (RFC-FORM-004).
 *
 * Three rules shape this contract, and they are wire rules, not implementation notes:
 *
 * 1. The result is never a form row and never a "live" form. There is no field for a `formId`, a
 *    slug or a status other than `draft` — the operator applies the proposal through the existing
 *    forms write route, which runs the normal publish gate. A generated form that could be
 *    published from here would be a second write path with a weaker gate.
 * 2. A proposal is one of two kinds: a full **definition** (first generation — there is nothing to
 *    diff against) or a **patch** (regeneration against the operator's current draft). A
 *    regeneration never carries a second document: the patch is the smallest set of field-level
 *    edits that turns the current draft into the validated proposal, so applying it is explicit and
 *    the operator's other edits survive.
 * 3. `summary` is derived by the server from the thing that validated, so the "6 fields, 1 consent
 *    block" banner is a fact about the output rather than the model's own claim.
 *
 * Parsed at the wire on the way in (the request body) and on the way out (the response), like every
 * other contracted route (CON-01).
 */

/**
 * What a generated definition may contain.
 *
 * A model may author the **submission contract** and nothing else: no `settings` (marketing, captcha,
 * partial capture, close rules, notification addresses), no `presentation` (RFC-FORM-004 §6 option D
 * keeps layout out of generation), and no `logicTests` (a fixture the model wrote would be the model
 * certifying itself). Stripping them here — rather than trusting a prompt rule — is what makes
 * "generation accepted ⇒ the draft carries no distribution decision" true by construction; zod drops
 * the unknown keys when it parses.
 */
export const generatedFormDefinitionSchema = formDefinitionSchema.omit({
  presentation: true,
  settings: true,
  logicTests: true,
});

/** The closed prompt context (RFC-FORM-004 §4). Never carries tenant data: no submissions, contacts or secrets. */
export const formGenerationContextSchema = z.object({
  /**
   * The **requested** allowlist for this tenant, intersected with what the deployment can do (a
   * `payment` field needs a checkout provider). Absent means the catalogue; an empty list is refused
   * rather than widened, so "I asked for nothing" cannot silently become "anything".
   */
  fieldTypes: z.array(formFieldTypeSchema).min(1).max(20).optional(),
  /** Tenant locales, so labels are generated in a locale that exists. */
  locales: z.array(z.string().min(2).max(35)).min(1).max(20).optional(),
  defaultLocale: z.string().min(2).max(35).optional(),
  /** The enabled vertical, which biases field choice ("class booking" vs "clinic"). */
  vertical: z.string().min(1).max(64).optional(),
  /** A checkout provider is configured: `payment` fields become legal. Absent fails closed. */
  checkoutAvailable: z.boolean().optional(),
});

export const generateFormRequestSchema = z.object({
  /**
   * The operator's description of what to ask. Data, never instructions — a rejected description answers
   * `FORM_PROMPT_REJECTED` on `/generate-form` and `WORKFLOW_PROMPT_REJECTED` on `/generate-workflow`.
   */
  prompt: z.string().trim().min(1).max(4000),
  /** The operator's current draft, when regenerating. Its presence makes the proposal a patch. */
  base: formDefinitionSchema.optional(),
  context: formGenerationContextSchema.optional(),
});

/**
 * One edit that turns the current draft into the validated proposal, applied **in array order**.
 *
 * `add` carries the target `index` (positions matter: a condition may only reference an earlier
 * field) and `reorder` is the authoritative final order after the field set changed, so applying a
 * patch reproduces exactly the proposal that was validated — never an approximation of it.
 *
 * `settings` is deliberately **not** an operation: a regeneration may add, remove, rename or retype
 * fields, but it may not change the operator's distribution settings (marketing, captcha, partial
 * capture, close rules) behind their back. Those stay whatever the operator set.
 */
export const formPatchOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), index: z.number().int().nonnegative(), field: formFieldSchema }),
  z.object({ op: z.literal("remove"), key: z.string() }),
  z.object({ op: z.literal("rename"), from: z.string(), to: z.string() }),
  /** A type change replaces the whole field: options, constraints and consent all follow the type. */
  z.object({ op: z.literal("retype"), key: z.string(), field: formFieldSchema }),
  z.object({
    op: z.literal("options"),
    key: z.string(),
    options: z.array(formFieldOptionSchema),
  }),
  /** Any other in-place change (label, helper, required, constraints, consent text). */
  z.object({ op: z.literal("update"), key: z.string(), field: formFieldSchema }),
  z.object({ op: z.literal("reorder"), keys: z.array(z.string()) }),
  z.object({
    op: z.literal("meta"),
    title: z.string().optional(),
    description: z.string().nullable().optional(),
  }),
  z.object({
    op: z.literal("logic"),
    steps: z.array(formStepSchema).optional(),
    endings: z.array(formEndingSchema).optional(),
    computed: z.array(formComputedSchema).optional(),
    /**
     * The operator's fixtures, cleared when a regeneration renames or removes a field they reference:
     * a fixture is executed by the validator, so a stale one would otherwise turn a valid response into
     * `logic_test_failed`. The clear is an operation — visible in the diff — never a silent drop.
     */
    logicTests: z.array(formLogicTestSchema).optional(),
  }),
]);

export const formPatchSchema = z.object({
  /**
   * The digest of the draft the patch was derived from (`formPatchBaseHash`). Applying is refused when
   * the operator's current draft no longer matches: a regeneration must never overwrite edits made
   * after it — the same rule the agent-draft and promote paths already enforce.
   */
  baseHash: z.string().regex(/^[a-f0-9]{64}$/),
  operations: z.array(formPatchOperationSchema),
});

/** What validated, counted by the server, for the draft banner (RFC-FORM-004 §3). */
export const generatedFormSummarySchema = z.object({
  fields: z.number().int().nonnegative(),
  required: z.number().int().nonnegative(),
  consent: z.number().int().nonnegative(),
  steps: z.number().int().nonnegative(),
  /** Publish-gate knowledge, not model output: the operator is told before they look. */
  identifying: z.boolean(),
});

export const generatedFormSchema = z.object({
  /** The `ai_generations` row of the attempt that validated — the audit trail of "what we asked for". */
  generationId: z.string(),
  model: z.string(),
  /** Tokens across every attempt, so a retry's cost is visible rather than hidden. */
  tokens: z.number().int().nonnegative(),
  attempts: z.number().int().min(1).max(2),
  status: z.literal("draft"),
  /**
   * `mock` means no provider is configured for this tenant and the no-credential double answered: the
   * proposal is a **sample**, not a generated form. A surface must say so (RFC-FORM-004 §6 falsifier 1
   * says degrade to templates and say it); the field exists so it cannot be silent.
   */
  mode: z.enum(["live", "mock"]),
  summary: generatedFormSummarySchema,
  proposal: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("definition"), definition: generatedFormDefinitionSchema }),
    z.object({ kind: z.literal("patch"), patch: formPatchSchema }),
  ]),
});

/** Request body of `POST /api/ai/generate-workflow`: describe a workflow, optionally starting from the current draft. */
export const generateWorkflowRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(4000),
  /** The operator's current draft, when regenerating. The proposal is always a complete document. */
  base: z.record(z.string(), z.unknown()).optional(),
});

/**
 * A workflow proposal (DECISION-WORKFLOW-AUTHORING-UX D7). The document is validated by the workflow domain's publish
 * gate before it reaches this wire, and nothing is saved: the operator applies it to the editor draft and saves
 * through the ordinary definitions route. `mode: "mock"` is a sample, never presented as a generated draft.
 */
export const generatedWorkflowSchema = z.object({
  generationId: z.string(),
  model: z.string(),
  tokens: z.number().int().nonnegative(),
  attempts: z.number().int().min(1).max(2),
  status: z.literal("draft"),
  mode: z.enum(["live", "mock"]),
  summary: z.object({
    steps: z.number().int().nonnegative(),
    event: z.string(),
  }),
  proposal: z.object({
    kind: z.literal("document"),
    document: z.record(z.string(), z.unknown()),
  }),
});

/**
 * A seeded starter template — the A4 degrade path (RFC-FORM-004 §3, §6 falsifier 1).
 *
 * A template is **not** a second authoring path: `definition` is the same `generatedFormDefinitionSchema`
 * a live generation returns, so applying a template and applying a definition proposal take the ordinary
 * `POST /api/forms` route with the ordinary publish gate behind it. The shape lives here, parsed by the
 * client at import: a seed that drifts from the authoring contract fails before an operator sees it,
 * and the seeds themselves are data (see the client's `forms-ai-model.ts`).
 *
 * Deliberately no `mode` and no `generationId`: a template was not generated, and a surface that showed
 * one as a model result would be the same lie `mode: "mock"` exists to prevent.
 */
export const formStarterTemplateSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  label: z.string().min(1).max(80),
  /** What the template asks for, in the operator's terms — one sentence, never the field list (that is `definition`). */
  description: z.string().min(1).max(240),
  definition: generatedFormDefinitionSchema,
});

/** The AI generation API, as descriptors. Mounted at `/api/ai`. */
export const aiGenerationRouteTable = {
  generateForm: {
    method: "POST",
    path: "/api/ai/generate-form",
    response: generatedFormSchema,
  },
  generateWorkflow: {
    method: "POST",
    path: "/api/ai/generate-workflow",
    response: generatedWorkflowSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

export type FormGenerationContextDto = z.infer<typeof formGenerationContextSchema>;
export type GeneratedFormDefinitionDto = z.infer<typeof generatedFormDefinitionSchema>;
export type GenerateFormRequestDto = z.infer<typeof generateFormRequestSchema>;
export type FormPatchOperationDto = z.infer<typeof formPatchOperationSchema>;
export type FormPatchDto = z.infer<typeof formPatchSchema>;
export type GeneratedFormSummaryDto = z.infer<typeof generatedFormSummarySchema>;
export type GeneratedFormDto = z.infer<typeof generatedFormSchema>;
export type FormStarterTemplateDto = z.infer<typeof formStarterTemplateSchema>;
export type GenerateWorkflowRequestDto = z.infer<typeof generateWorkflowRequestSchema>;
export type GeneratedWorkflowDto = z.infer<typeof generatedWorkflowSchema>;
