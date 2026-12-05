import type { FormFieldError } from "@noname/documents";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { ValidationError } from "../../kernel/errors/domain-error";
import type { SecretsService } from "../secrets/ports";
import type { AIGenerationStorage } from "./adapters/postgres";
import {
  AIProviderUnavailableError,
  FormGenerationError,
  FormPromptRejectedError,
  gateGeneratedForm,
  generationProblems,
  MAX_BASE_CHARS,
  resolveFormGenerationContext,
  shapeGeneratedForm,
} from "./form-generation";
import { applyFormPatch, deriveFormPatch } from "./form-patch";
import type { AIPipeline, AISpecDTO, FormGenerationInput, FormGenerationResult } from "./ports";
import {
  detectPromptInjection,
  formGenerationPrompt,
  formGenerationRepairPrompt,
  formGenerationSystemPrompt,
  type ResolvedFormGenerationContext,
} from "./prompts/form-system";
import { createLLMProvider } from "./providers";
import type { AIGenerationTarget } from "./targets";

const tracer = trace.getTracer("ai-generation");

/** A retry, not a loop: RFC-FORM-004 §2 rule 2 says "one bounded retry" and §4 rule 4 says once. */
const FORM_GENERATION_ATTEMPTS = 2;

type ProposalVerdict =
  | {
      ok: true;
      result: Omit<FormGenerationResult, "generationId" | "model" | "tokens" | "attempts">;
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

  const patch = deriveFormPatch(base, shape.definition);
  const candidate = applyFormPatch(base, patch);
  const verdict = gateGeneratedForm(candidate, context);
  if (!verdict.ok) return { ok: false, errors: verdict.errors };
  return {
    ok: true,
    result: {
      status: "draft",
      summary: verdict.summary,
      proposal: { kind: "patch", patch },
    },
  };
}

export function createAIPipeline(
  deps: {
    secrets?: Pick<SecretsService, "resolveLLMProvider">;
    storage?: AIGenerationStorage;
  } = {},
): AIPipeline {
  const resolveProvider = deps.secrets?.resolveLLMProvider ?? (async () => createLLMProvider());
  const storage = deps.storage;

  async function callLLM(
    orgId: string,
    prompt: string,
    targetType: AIGenerationTarget,
    context: Record<string, unknown>,
    systemPrompt?: string,
  ): Promise<AISpecDTO> {
    return tracer.startActiveSpan(`ai.${targetType}`, async (span) => {
      try {
        span.setAttribute("ai.org_id", orgId);
        span.setAttribute("ai.operation", targetType);
        span.setAttribute("ai.prompt_length", prompt.length);

        const id = crypto.randomUUID();
        const provider = await resolveProvider(orgId);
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

        return row;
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

    const context = resolveFormGenerationContext(input.context);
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

      let spec: AISpecDTO;
      try {
        spec = await callLLM(
          orgId,
          attemptPrompt,
          "form",
          { attempt, regenerating: base !== undefined },
          systemPrompt,
        );
      } catch (error) {
        // A provider that answered with unparseable JSON produced invalid output, which is the one
        // thing the retry exists for; anything else (network, HTTP status, credentials) is the
        // provider being unavailable, and retrying it would only double the operator's wait.
        if (error instanceof SyntaxError) {
          lastErrors = [
            { field: "", code: "invalid_response", message: "the response was not valid JSON" },
          ];
          continue;
        }
        throw new AIProviderUnavailableError(
          `the configured LLM provider could not generate a form: ${(error as Error).message}`,
        );
      }

      tokens += spec.tokens;
      const verdict = proposeForm(spec.response, base, context);
      if (verdict.ok) {
        return {
          ...verdict.result,
          generationId: spec.id,
          model: spec.model,
          tokens,
          attempts: attempt,
        };
      }
      lastErrors = verdict.errors;
    }

    throw new FormGenerationError(lastErrors, lastAttempt);
  }

  return {
    async generateLayout(orgId, prompt, context) {
      return callLLM(orgId, prompt, "layout", context);
    },

    async generateContent(orgId, _contentType, prompt) {
      return callLLM(orgId, prompt, "content", {});
    },

    async generateMachine(orgId, _machineName, description) {
      return callLLM(orgId, description, "machine", {});
    },

    generateForm,
  };
}
