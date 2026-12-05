import { type FormDefinitionDto, formDefinitionSchema } from "@noname/contracts";
import {
  evaluateForm,
  FORM_FIELD_TYPES,
  type FormFieldError,
  validateFormDefinition,
  validatePublishableForm,
} from "@noname/documents";
import { DomainError } from "../../kernel/errors/domain-error";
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
 * operator sees authoring errors before gate errors, exactly as they would when publishing. Two gates
 * follow that the publish path does not need: the tenant's field allowlist, and the contract schema
 * itself. The second is what stops a model response from becoming a `ContractError` (500) in the route:
 * the wire schema is the last validator, so anything this function accepts is something the client can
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
export type GenerationShape = { ok: true; definition: FormDefinitionDto } | RejectedGeneration;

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

/** `FORM_PROMPT_REJECTED` — the description tried to instruct the model rather than describe a form. */
export class FormPromptRejectedError extends DomainError {
  constructor(reason: string) {
    super(`the description was rejected: ${reason}`, "FORM_PROMPT_REJECTED", 422, { reason });
  }
}

/**
 * `AI_PROVIDER_UNAVAILABLE` — the provider itself failed (no credentials, network, an HTTP error).
 *
 * Distinct from `FORM_GENERATION_INVALID` on purpose: "the model cannot be reached" is an operational
 * condition, not the operator's description being wrong, and RFC §6's falsifier 1 says the surface
 * must degrade to templates and say so. A 500 would say "we broke"; this says which half broke.
 */
export class AIProviderUnavailableError extends DomainError {
  constructor(message: string) {
    super(message, "AI_PROVIDER_UNAVAILABLE", 503);
  }
}

/**
 * Applies the tenant policy to the closed context: the catalogue is the default, and `payment` is
 * allowed only when a checkout provider exists. Failing closed matters — a generated payment field on
 * a tenant without a provider produces a form that cannot publish (the forms gate refuses it), so
 * accepting it at generation time would show the operator a draft they can never ship.
 */
export function resolveFormGenerationContext(
  context: FormGenerationContext = {},
): ResolvedFormGenerationContext {
  const requested = context.fieldTypes?.length ? context.fieldTypes : [...FORM_FIELD_TYPES];
  const checkoutAvailable = context.checkoutAvailable === true;
  return {
    fieldTypes: requested.filter((type) => type !== "payment" || checkoutAvailable),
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
  } catch {
    return {
      ok: false,
      errors: [
        { field: "", code: "invalid_response", message: "the model response is not serializable" },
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

  const shape = validateFormDefinition(response);
  if (!shape.valid) return { ok: false, errors: shape.errors };

  // The contract schema is the last shape gate, not the first: the publish validator states the
  // *grammar* (and gives the operator a readable error list), the contract states the *wire shape* the
  // client will parse. A model response that satisfies one but not the other — an out-of-range
  // `maxRating` is the current example — must be a retry, not a `ContractError` in the route.
  const wire = formDefinitionSchema.safeParse(response);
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
 */
export function gateGeneratedForm(
  definition: FormDefinitionDto,
  context: ResolvedFormGenerationContext,
): GenerationVerdict {
  // The definition grammar first: a regeneration's candidate is composed from two valid definitions
  // (the operator's draft and the model's proposal), and composing is exactly where a reference can
  // stop resolving. Re-running the authority here means "accepted" always means "this document would
  // save", not "each half was fine on its own".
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
  // it — the same function the submit path runs. A fixture-less form is checked here for the first time.
  try {
    evaluateForm({ definition, data: {}, mode: "preview" });
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          field: "",
          code: "logic_not_evaluable",
          message: `the generated logic could not be evaluated: ${(error as Error).message}`,
        },
      ],
    };
  }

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
