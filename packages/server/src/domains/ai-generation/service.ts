import { type FormDefinitionDto, formDefinitionSchema } from "@noname/contracts";
import { type FormPatchDto, formPatchSchema } from "@noname/contracts/ai";
import type { FormFieldError } from "@noname/documents";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { ValidationError } from "../../kernel/errors/domain-error";
import type { AIGenerationStorage } from "./adapters/postgres";
import {
  AgentGenerationInvalidError,
  AIProviderUnavailableError,
  ContentParseError,
} from "./errors";
import {
  FormGenerationError,
  FormPromptRejectedError,
  gateGeneratedForm,
  generationProblems,
  MAX_BASE_CHARS,
  resolveFormGenerationContext,
  shapeGeneratedForm,
} from "./form-generation";
import { applyFormPatch, deriveFormPatch } from "./form-patch";
import type {
  AgentGenerationActor,
  AIGenerationCapabilities,
  AIPipeline,
  AISpecDTO,
  FormGenerationInput,
  FormGenerationResult,
  LLMProvider,
  WorkflowDraftContext,
  WorkflowGenerationResult,
} from "./ports";
import {
  detectPromptInjection,
  formGenerationPrompt,
  formGenerationRepairPrompt,
  formGenerationSystemPrompt,
  type ResolvedFormGenerationContext,
} from "./prompts/form-system";
import type { AIGenerationTarget } from "./targets";

const tracer = trace.getTracer("ai-generation");

/** A retry, not a loop: RFC-FORM-004 §2 rule 2 says "one bounded retry" and §4 rule 4 says once. */
const FORM_GENERATION_ATTEMPTS = 2;

/**
 * The same bound for every draft-producing agent tool (F4 D4).
 *
 * One retry, not a loop: a model that produced an un-applyable proposal once is worth exactly one more call, and a
 * second refusal is a fact about the request, not about persistence.
 */
const AGENT_GENERATION_ATTEMPTS = 2;

/** One provider call: the persisted row, and whether a configured provider answered it. */
interface GenerationCall {
  spec: AISpecDTO;
  mode: "live" | "mock";
}

type ProposalVerdict =
  | {
      ok: true;
      result: Omit<FormGenerationResult, "generationId" | "model" | "tokens" | "attempts" | "mode">;
    }
  | { ok: false; errors: FormFieldError[] };

/**
 * Turns one model response into a validated proposal — the only place a form is accepted.
 *
 * A pure function on purpose: acceptance does not depend on the provider, the storage or the
 * tenant's credentials, so it is testable (and reviewable) without a pipeline. Regeneration is the
 * interesting half: the model returns a complete form, the server derives the field-level patch from
 * the operator's current draft, and **validates what applying that patch produces** rather than the
 * raw response. That is what makes the returned patch true: the thing the server accepted is exactly
 * the document the operator will hold.
 */
function proposeForm(
  response: unknown,
  base: FormGenerationInput["base"],
  context: ResolvedFormGenerationContext,
): ProposalVerdict {
  const shape = shapeGeneratedForm(response);
  if (!shape.ok) return { ok: false, errors: shape.errors };

  if (!base) {
    const verdict = gateGeneratedForm(shape.definition, context);
    if (!verdict.ok) return { ok: false, errors: verdict.errors };
    return {
      ok: true,
      result: {
        status: "draft",
        summary: verdict.summary,
        proposal: { kind: "definition", definition: verdict.definition },
      },
    };
  }

  // A field the operator's fixtures reference may be renamed or removed by the proposal. A fixture is
  // *executed* by the validator, so a stale one refuses a response that is otherwise fine — which is a
  // 422 about the model when the problem is the fixture. Re-derive with the fixtures cleared, which puts
  // the clear in the patch (`logic { logicTests: [] }`) so the operator sees it instead of losing them
  // silently.
  // The model may not author fixtures (they are stripped), so absent means "unchanged", not "delete":
  // the operator's fixtures ride into the candidate and are cleared only when they actually break.
  const proposal: FormDefinitionDto = {
    ...shape.definition,
    ...(base.logicTests ? { logicTests: base.logicTests } : {}),
  };
  const attempted = composePatch(base, proposal);
  let verdict = gateGeneratedForm(attempted.candidate, context);
  let composition = attempted;
  if (!verdict.ok && onlyFixtureProblems(verdict.errors) && (base.logicTests?.length ?? 0) > 0) {
    composition = composePatch(base, { ...proposal, logicTests: [] });
    verdict = gateGeneratedForm(composition.candidate, context);
  }
  if (!verdict.ok) return { ok: false, errors: verdict.errors };

  // The last check before the wire: a derive/applier disagreement must be a named 422 the retry can
  // act on, not a `ContractError` 500 when the route parses the response.
  const patchWire = formPatchSchema.safeParse(composition.patch);
  if (!patchWire.success) return { ok: false, errors: contractErrors(patchWire.error) };
  const candidateWire = formDefinitionSchema.safeParse(composition.candidate);
  if (!candidateWire.success) return { ok: false, errors: contractErrors(candidateWire.error) };

  return {
    ok: true,
    result: {
      status: "draft",
      summary: verdict.summary,
      proposal: { kind: "patch", patch: composition.patch },
    },
  };
}

/** Derives the patch and the document applying it produces — the thing the gate judges. */
function composePatch(
  base: NonNullable<FormGenerationInput["base"]>,
  next: FormDefinitionDto,
): { patch: FormPatchDto; candidate: FormDefinitionDto } {
  const patch = deriveFormPatch(base, next);
  return { patch, candidate: applyFormPatch(base, patch) };
}

/** Fixture errors are about the operator's fixtures, not about the model's proposal. */
function onlyFixtureProblems(errors: FormFieldError[]): boolean {
  return (
    errors.length > 0 &&
    errors.every(
      (error) =>
        error.code === "logic_test_failed" ||
        error.code === "invalid_logic_test" ||
        error.field.startsWith("logicTests"),
    )
  );
}

function contractErrors(error: { issues: Array<{ path: PropertyKey[]; message: string }> }) {
  return error.issues.map((issue) => ({
    field: issue.path.join("."),
    code: "contract_violation",
    message: issue.message,
  }));
}

export function createAIPipeline(
  deps: {
    storage?: AIGenerationStorage;
    /**
     * The provider that answers generation calls. Composition builds it over the `llm` domain (or a
     * per-org resolver); tests inject an explicit fake or the mock double. There is no env/mock
     * fallback: with neither wired, generation fails with `AI_PROVIDER_UNAVAILABLE` (503).
     */
    provider?: LLMProvider;
    resolveProvider?: (orgId: string, actor?: AgentGenerationActor) => Promise<LLMProvider>;
    /** The deployment's truth for availability predicates; see `AIGenerationCapabilities`. */
    capabilities?: AIGenerationCapabilities;
  } = {},
): AIPipeline {
  const storage = deps.storage;

  async function providerFor(orgId: string, actor?: AgentGenerationActor): Promise<LLMProvider> {
    if (deps.resolveProvider) return deps.resolveProvider(orgId, actor);
    if (deps.provider) return deps.provider;
    throw new AIProviderUnavailableError("No LLM provider is configured for generation");
  }

  async function callLLM(
    orgId: string,
    prompt: string,
    targetType: AIGenerationTarget,
    context: Record<string, unknown>,
    systemPrompt?: string,
    actor?: AgentGenerationActor,
  ): Promise<GenerationCall> {
    return tracer.startActiveSpan(`ai.${targetType}`, async (span) => {
      try {
        span.setAttribute("ai.org_id", orgId);
        span.setAttribute("ai.operation", targetType);
        span.setAttribute("ai.prompt_length", prompt.length);

        const id = crypto.randomUUID();
        const provider = await providerFor(orgId, actor);
        const mode: "live" | "mock" = provider.kind === "mock" ? "mock" : "live";
        const result = await provider.generate({
          prompt,
          targetType,
          context,
          ...(systemPrompt ? { systemPrompt } : {}),
        });

        span.setAttribute("ai.model", result.model);
        span.setAttribute("ai.tokens", result.tokens);

        const row: AISpecDTO = {
          id,
          orgId,
          prompt,
          response: result.response,
          model: result.model,
          tokens: result.tokens,
          createdAt: new Date(),
        };

        if (storage) {
          await storage.insert({
            id,
            orgId,
            prompt,
            response: result.response,
            model: result.model,
            tokens: result.tokens,
            targetType,
          });
        }

        return { spec: row, mode };
      } catch (err) {
        span.recordException(err as Error);
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw err;
      } finally {
        span.end();
      }
    });
  }

  async function generateForm(
    orgId: string,
    input: FormGenerationInput,
  ): Promise<FormGenerationResult> {
    // A description that instructs the model is refused *before* the call: the output guard would
    // catch a hidden field, but paying for a generation to reject it is worse than not making it.
    const injection = detectPromptInjection(input.prompt);
    if (injection) throw new FormPromptRejectedError(injection);
    if (input.base !== undefined) {
      const baseInjection = detectPromptInjection(JSON.stringify(input.base));
      if (baseInjection) throw new FormPromptRejectedError(baseInjection);
    }

    // The deployment's truth beats the admin's claim: a request that says `checkoutAvailable: true`
    // cannot conjure a provider, and a payment field the publish gate would refuse is not a draft the
    // operator can ship. A probe that fails fails closed and is reported rather than swallowed.
    let checkout: boolean | undefined;
    if (deps.capabilities?.checkoutAvailable) {
      try {
        checkout = await deps.capabilities.checkoutAvailable(orgId);
      } catch (error) {
        console.error(
          "[ai-generation] checkout capability probe failed; refusing payment fields",
          error,
        );
        checkout = false;
      }
    }
    const context = resolveFormGenerationContext(
      input.context,
      checkout === undefined ? {} : { checkoutAvailable: checkout },
    );
    const base = input.base;
    if (base && JSON.stringify(base).length > MAX_BASE_CHARS) {
      throw new ValidationError(
        "base",
        `the current draft is larger than ${MAX_BASE_CHARS} characters`,
      );
    }

    const systemPrompt = formGenerationSystemPrompt(context);
    const prompt = formGenerationPrompt({
      description: input.prompt,
      ...(base ? { base } : {}),
    });

    let tokens = 0;
    let lastErrors: FormFieldError[] = [];
    let lastAttempt = 0;

    for (let attempt = 1; attempt <= FORM_GENERATION_ATTEMPTS; attempt += 1) {
      lastAttempt = attempt;
      const attemptPrompt =
        attempt === 1 || lastErrors.length === 0
          ? prompt
          : `${prompt}\n${formGenerationRepairPrompt(generationProblems(lastErrors))}`;

      let call: GenerationCall;
      try {
        call = await callLLM(
          orgId,
          attemptPrompt,
          "form",
          { attempt, regenerating: base !== undefined },
          systemPrompt,
        );
      } catch (error) {
        // Two typed outcomes, and everything else propagates untouched: a storage failure or a
        // programmer error must not be reported as "the model is unavailable" (503) — that would send
        // the operator to the wrong problem and hide a real defect. A provider failure is classified at
        // adapters and never retried (a 401 answered twice is still a 401); the one thing the retry
        // exists for is *model output* the schema refused, including a content string that is not JSON.
        if (error instanceof AIProviderUnavailableError) throw error;
        // `ContentParseError` is the *only* retryable failure, and it can only come from the provider's
        // content parse: a `SyntaxError` from `resolveProvider` or `storage.insert` also passes through
        // this function, and retrying it would buy a second paid generation for a storage bug.
        if (error instanceof ContentParseError) {
          tokens += error.tokens;
          lastErrors = [
            { field: "", code: "invalid_response", message: "the response was not valid JSON" },
          ];
          continue;
        }
        throw error;
      }

      const spec = call.spec;
      tokens += spec.tokens;
      const verdict = proposeForm(spec.response, base, context);
      if (verdict.ok) {
        return {
          ...verdict.result,
          generationId: spec.id,
          model: spec.model,
          tokens,
          attempts: attempt,
          mode: call.mode,
        };
      }
      lastErrors = verdict.errors;
    }

    throw new FormGenerationError(lastErrors, lastAttempt);
  }

  /**
   * A complete workflow-document proposal (DECISION-WORKFLOW-AUTHORING-UX D7), validated by the workflow domain's
   * publish gate supplied in `context.validate`. Same bounded shape as the form target: two attempts, a repair
   * prompt built from the gate's problems, provider failures not retried, and `mode: "mock"` reported so a sample
   * can never be mistaken for a live generation. The description is fenced as data; no stored workflow is read or
   * written here.
   */
  async function generateWorkflow(
    orgId: string,
    input: { prompt: string; base?: Record<string, unknown>; context: WorkflowDraftContext },
  ): Promise<WorkflowGenerationResult> {
    const injection = detectPromptInjection(input.prompt);
    if (injection) throw new FormPromptRejectedError(injection, "workflow");

    const baseText = input.base === undefined ? "" : JSON.stringify(input.base);
    if (baseText) {
      const baseInjection = detectPromptInjection(baseText);
      if (baseInjection) throw new FormPromptRejectedError(baseInjection, "workflow");
    }
    if (baseText.length > MAX_BASE_CHARS) {
      throw new ValidationError(
        "base",
        `the current draft is larger than ${MAX_BASE_CHARS} characters`,
      );
    }
    const prompt = [
      "Describe the workflow to create:",
      JSON.stringify(input.prompt),
      ...(input.base === undefined
        ? []
        : [
            "The operator's current draft (propose the complete corrected document for it):",
            baseText,
          ]),
    ].join("\n");

    let tokens = 0;
    let lastProblems: string[] = [];
    let lastAttempt = 0;
    for (let attempt = 1; attempt <= FORM_GENERATION_ATTEMPTS; attempt += 1) {
      lastAttempt = attempt;
      const attemptPrompt =
        attempt === 1 || lastProblems.length === 0
          ? prompt
          : `${prompt}\n\nThe previous proposal was rejected: ${lastProblems.slice(0, 8).join("; ")}. Return a corrected JSON object only.`;
      let call: GenerationCall;
      try {
        call = await callLLM(
          orgId,
          attemptPrompt,
          "workflow",
          { attempt, regenerating: input.base !== undefined },
          input.context.systemPrompt,
        );
      } catch (error) {
        if (error instanceof AIProviderUnavailableError) throw error;
        if (error instanceof ContentParseError) {
          tokens += error.tokens;
          lastProblems = ["the response was not valid JSON"];
          continue;
        }
        throw error;
      }
      tokens += call.spec.tokens;
      const verdict = input.context.validate(call.spec.response);
      if (verdict.valid) {
        const steps = verdict.document.steps;
        const trigger = verdict.document.trigger as { event?: unknown } | undefined;
        return {
          generationId: call.spec.id,
          model: call.spec.model,
          tokens,
          attempts: attempt,
          mode: call.mode,
          status: "draft",
          summary: {
            steps: Array.isArray(steps) ? steps.length : 0,
            event: typeof trigger?.event === "string" ? trigger.event : "",
          },
          proposal: { kind: "document", document: verdict.document },
        };
      }
      lastProblems = verdict.problems;
    }
    throw new AgentGenerationInvalidError("workflow", lastProblems, lastAttempt);
  }

  return {
    async generateLayout(orgId, prompt, context, options) {
      return (await callLLM(orgId, prompt, "layout", context, undefined, options?.actor)).spec;
    },

    async generateContent(orgId, contentType, prompt, locale, options) {
      // The locale is context for the model, not part of the prompt: the same sentence asked for `fr-CA` must produce
      // French copy, and the draft payload carries the locale the tool was called with (F4 §5.6).
      return (
        await callLLM(
          orgId,
          prompt,
          "content",
          locale ? { locale, contentType } : { contentType },
          undefined,
          options?.actor,
        )
      ).spec;
    },

    async generateAggregateType(orgId, _aggregateType, description, options) {
      return (await callLLM(orgId, description, "aggregate_type", {}, undefined, options?.actor))
        .spec;
    },

    generateForm,
    generateWorkflow,

    /**
     * A draft-producing agent target: generate → validate what applying would produce → retry once.
     *
     * The B4 pattern, generalised (F4 D4): the verdict comes from the **applier's** validator (the content write
     * pipeline, `validateDefinitionVersion`, the layout spec validator), the retry prompt carries the problems, only
     * `ContentParseError` and a failed verdict are retryable, and a second refusal refuses the proposal. Nothing is
     * ever returned unvalidated — that is what keeps a reviewer from being handed output that cannot apply.
     */
    async generateDraft(orgId, target, input, options) {
      let tokens = 0;
      let lastProblems: string[] = [];
      let lastAttempt = 0;

      for (let attempt = 1; attempt <= AGENT_GENERATION_ATTEMPTS; attempt += 1) {
        lastAttempt = attempt;
        const attemptPrompt =
          attempt === 1 || lastProblems.length === 0
            ? input.prompt
            : `${input.prompt}\n\nThe previous proposal was rejected: ${lastProblems.slice(0, 5).join("; ")}. Return a corrected JSON object only.`;

        let call: GenerationCall;
        try {
          call = await callLLM(
            orgId,
            attemptPrompt,
            target,
            { ...(input.context ?? {}), attempt },
            input.systemPrompt,
            options?.actor,
          );
        } catch (error) {
          // Same classification as the form target: a provider failure is not retryable, model output is.
          if (error instanceof AIProviderUnavailableError) throw error;
          if (error instanceof ContentParseError) {
            tokens += error.tokens;
            lastProblems = ["the response was not valid JSON"];
            continue;
          }
          throw error;
        }

        tokens += call.spec.tokens;
        const verdict = await input.validate(call.spec.response);
        if (verdict.ok) {
          return {
            generationId: call.spec.id,
            model: call.spec.model,
            tokens,
            attempts: attempt,
            mode: call.mode,
            proposal: call.spec.response,
          };
        }
        lastProblems = verdict.problems;
      }

      throw new AgentGenerationInvalidError(target, lastProblems, lastAttempt, tokens);
    },
  };
}
