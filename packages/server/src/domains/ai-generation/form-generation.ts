import type { FormDefinitionDto } from "@noname/contracts";
import type { GeneratedFormDefinitionDto } from "@noname/contracts/ai";
import { generatedFormDefinitionSchema } from "@noname/contracts/ai";
import {
  evaluateForm,
  FORM_FIELD_TYPES,
  type FormFieldError,
  validateFormDefinition,
  validatePublishableForm,
} from "@noname/documents";
import { DomainError, ValidationError } from "../../kernel/errors/domain-error";
import type { FormGenerationContext, FormGenerationSummary } from "./ports";
import type { ResolvedFormGenerationContext } from "./prompts/form-system";

/**
 * `generateForm`'s validation half: the same gates the publish path runs, applied to model output.
 *
 * The load-bearing decision is **which** validator: `validateFormDefinition` + `validatePublishableForm`
 * are the exact pair `domains/forms/service.ts` runs on create, update and publish, so "generation
 * accepted it" and "publish will accept it" cannot drift into two grammars. A fourth validator written
 * for the generator would be the second source of truth the operating contract forbids.
 *
 * The order is the publish path's order too — the definition first, then publishability — so the
 * operator sees authoring errors before gate errors, exactly as they would when publishing. Three gates
 * follow that the publish path does not need:
 *
 * 1. the tenant's field allowlist (a `payment` field only where a checkout exists);
 * 2. the **generated-definition** schema, which strips `settings`/`presentation`/`logicTests` so a model
 *    cannot choose a distribution decision or a layout (see `generatedFormDefinitionSchema`);
 * 3. the evaluator probe, so the conditional graph is proven evaluable before an operator opens it.
 *
 * The contract schema is also the last shape gate, which is what stops a model response from becoming
 * a `ContractError` (500) in the route: anything this function accepts is something the client can
 * parse, by construction.
 */

/** A response that passed every gate. `definition` is the thing the operator applies. */
export interface AcceptedGeneration {
  ok: true;
  definition: FormDefinitionDto;
  summary: FormGenerationSummary;
}

export interface RejectedGeneration {
  ok: false;
  errors: FormFieldError[];
}

export type GenerationVerdict = AcceptedGeneration | RejectedGeneration;

/** Stage one's answer: the document itself, before the gates that need a tenant context. */
export type GenerationShape =
  | { ok: true; definition: GeneratedFormDefinitionDto }
  | RejectedGeneration;

/** A response large enough to be a different document than the one asked for is refused, not parsed. */
const MAX_RESPONSE_CHARS = 200_000;
/** The current-draft prompt block is bounded too: a "regeneration" of a huge draft is a different job. */
export const MAX_BASE_CHARS = 60_000;

/**
 * `FORM_GENERATION_INVALID` — the model produced something the validator refuses, twice.
 *
 * A named 422 rather than a 500: the request was well formed and the model answered; the answer is
 * unusable, which is a fact the operator can act on ("try describing the fields you need", RFC §4).
 */
export class FormGenerationError extends DomainError {
  constructor(errors: FormFieldError[], attempts: number) {
    super(
      "the model did not return a valid, publishable form after one retry",
      "FORM_GENERATION_INVALID",
      422,
      { attempts, errors },
    );
  }
}

/**
 * The operator's description tried to instruct the model rather than describe a form or a workflow.
 *
 * The code names the target (`FORM_PROMPT_REJECTED` / `WORKFLOW_PROMPT_REJECTED`) so a client branching on `code`
 * does not read a workflow refusal as a form one. The default keeps existing form callers unchanged.
 */
export class FormPromptRejectedError extends DomainError {
  constructor(reason: string, target: "form" | "workflow" = "form") {
    super(
      `the description was rejected: ${reason}`,
      target === "workflow" ? "WORKFLOW_PROMPT_REJECTED" : "FORM_PROMPT_REJECTED",
      422,
      { reason },
    );
  }
}

/**
 * Applies the tenant policy to the closed context.
 *
 * Two fail-closed rules: an **empty requested allowlist is refused** (it means "nothing", not "the whole
 * catalogue" — widening it would be the opposite of what was asked), and `payment` is allowed only when
 * a checkout provider exists. `capabilities.checkoutAvailable`, when the composition supplies it, is the
 * server's truth and wins over the request's claim: an admin saying `checkoutAvailable: true` cannot
 * conjure a provider, and a form with a payment field that the publish gate would refuse is not a draft
 * the operator can ship.
 */
export function resolveFormGenerationContext(
  context: FormGenerationContext = {},
  capabilities: { checkoutAvailable?: boolean } = {},
): ResolvedFormGenerationContext {
  const requested = context.fieldTypes;
  if (requested !== undefined && requested.length === 0) {
    throw new ValidationError(
      "context.fieldTypes",
      "a requested field allowlist must name at least one field type",
    );
  }
  const catalogue = requested ?? [...FORM_FIELD_TYPES];
  const checkoutAvailable = capabilities.checkoutAvailable ?? context.checkoutAvailable === true;
  return {
    fieldTypes: catalogue.filter((type) => type !== "payment" || checkoutAvailable),
    ...(context.locales ? { locales: context.locales } : {}),
    ...(context.defaultLocale ? { defaultLocale: context.defaultLocale } : {}),
    ...(context.vertical ? { vertical: context.vertical } : {}),
    checkoutAvailable,
  };
}

function summarize(definition: FormDefinitionDto): FormGenerationSummary {
  return {
    fields: definition.fields.length,
    required: definition.fields.filter((field) => field.required === true).length,
    consent: definition.fields.filter((field) => field.type === "consent").length,
    steps: definition.steps?.length ?? 0,
    identifying: definition.fields.some(
      (field) => field.type === "email" || field.type === "phone",
    ),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A response reduced to the sections a model may author — the exact list `generatedFormDefinitionSchema`
 * keeps. Used for the grammar pass so a stripped section cannot influence it.
 */
function authorableSections(response: Record<string, unknown>): Record<string, unknown> {
  return {
    title: response.title,
    description: response.description,
    fields: response.fields,
    steps: response.steps,
    endings: response.endings,
    computed: response.computed,
  };
}

/**
 * Validates one model response. Returns the accepted definition (the only thing `generateForm` will
 * ever put in a result) or the full error list to feed the single retry.
 */
export function validateGeneratedForm(
  response: unknown,
  context: ResolvedFormGenerationContext,
): GenerationVerdict {
  const shape = shapeGeneratedForm(response);
  if (!shape.ok) return shape;
  return gateGeneratedForm(shape.definition, context);
}

/**
 * Stage one: is this response the *document* it claims to be?
 *
 * Split from the gates below because a regeneration must diff a structurally valid proposal before it
 * can validate the thing the operator will actually hold (RFC-FORM-004 §3): diffing a malformed form
 * would produce a patch that cannot apply, so the shape check comes first.
 *
 * The parse uses `generatedFormDefinitionSchema`, not the full definition: the model may author the
 * submission contract and nothing else. `settings` (marketing, captcha, partial capture, close rules,
 * notification addresses), `presentation` (RFC §6 option D keeps layout out) and `logicTests` (a fixture
 * the model wrote would be the model certifying itself) are dropped here, so "accepted" can never mean
 * "accepted with a distribution decision the operator did not make".
 */
export function shapeGeneratedForm(response: unknown): GenerationShape {
  if (!isRecord(response)) {
    return {
      ok: false,
      errors: [
        { field: "", code: "invalid_response", message: "the model did not return a JSON object" },
      ],
    };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(response);
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          field: "",
          code: "invalid_response",
          message: `the model response is not serializable: ${(error as Error).message}`,
        },
      ],
    };
  }
  if (serialized.length > MAX_RESPONSE_CHARS) {
    return {
      ok: false,
      errors: [
        {
          field: "",
          code: "invalid_response",
          message: `the model response is larger than ${MAX_RESPONSE_CHARS} characters`,
        },
      ],
    };
  }

  // The sections a model may not author are removed **before** the grammar runs, not after: the grammar
  // executes declared fixtures (`validateFormLogic`), so a fixture echoed from the operator's draft would
  // be run against the proposal's fields and refuse a response that is otherwise valid. Only the
  // authorable sections reach the validator; the contract parse below is what enforces the rest.
  const authored = authorableSections(response);
  const shape = validateFormDefinition(authored);
  if (!shape.valid) return { ok: false, errors: shape.errors };

  // The contract schema, twice over: it states the *wire shape* the client will parse — so a response
  // that satisfies the grammar but not the contract (an out-of-range `maxRating` is the current example)
  // is a retry, not a `ContractError` — and it is the parse that strips the sections a model may not
  // author.
  const wire = generatedFormDefinitionSchema.safeParse(response);
  if (!wire.success) {
    return {
      ok: false,
      errors: wire.error.issues.map((issue) => ({
        field: issue.path.join("."),
        code: "contract_violation",
        message: issue.message,
      })),
    };
  }

  return { ok: true, definition: wire.data };
}

/**
 * Stage two: would this definition publish? The same gates, in the same order, as
 * `domains/forms/service.ts` (`validateFormDefinition` → `validatePublishableForm`), plus the two
 * rules generation adds: the tenant's field allowlist and the "is the logic evaluable" probe.
 *
 * A regeneration's candidate is composed from the operator's draft, so it *does* carry the operator's
 * settings — that is deliberate (a regeneration may not change them), and this gate checks the composed
 * document as it stands.
 */
export function gateGeneratedForm(
  definition: FormDefinitionDto,
  context: ResolvedFormGenerationContext,
): GenerationVerdict {
  // The definition grammar first: the candidate is composed from two valid definitions (the operator's
  // draft and the model's proposal), and composing is exactly where a reference can stop resolving.
  // Re-running the authority here means "accepted" always means "this document would save", not "each
  // half was fine on its own".
  const grammar = validateFormDefinition(definition);
  if (!grammar.valid) return { ok: false, errors: grammar.errors };

  const notAllowed: FormFieldError[] = [];
  for (const field of definition.fields) {
    if (context.fieldTypes.includes(field.type)) continue;
    notAllowed.push({
      field: field.key,
      code: "field_type_not_allowed",
      message: `'${field.key}' uses '${field.type}', which this tenant's generator may not produce`,
    });
  }
  if (notAllowed.length > 0) return { ok: false, errors: notAllowed };

  // The publish gate, verbatim: a draft the operator can never ship is not a useful draft (§2 rule 2).
  const publishable = validatePublishableForm(definition);
  if (!publishable.valid) return { ok: false, errors: publishable.errors };

  // RFC §2: the conditional graph must be evaluable with an empty answer set before an operator opens
  // it — the same function the submit path runs. Deliberately not wrapped in a catch: `validateFormLogic`
  // above already states every rule the evaluator relies on, so an exception here is a defect in the
  // grammar, and a 500 (with the fixed bug) is better than reporting model output as the culprit.
  evaluateForm({ definition, data: {}, mode: "preview" });

  return { ok: true, definition, summary: summarize(definition) };
}

/** The retry's feedback list: the validator's own field/code/message, one line each. */
export function generationProblems(errors: FormFieldError[]): string[] {
  return errors.map((error) =>
    error.field
      ? `${error.field}: ${error.message} (${error.code})`
      : `${error.message} (${error.code})`,
  );
}
