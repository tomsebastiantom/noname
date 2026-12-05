import type { FormDefinitionDto } from "@noname/contracts";
import type { FormPatchDto } from "@noname/contracts/ai";
import type { FormFieldType } from "@noname/documents";
import type { AIGenerationTarget } from "./targets";

export interface LLMRequest {
  prompt: string;
  /**
   * Instructions for this call. A target's registry entry is the fallback, so a target that needs
   * per-request context (the form target's field allowlist, locales and vertical) supplies it here
   * instead of a provider having to know about forms.
   */
  systemPrompt?: string;
  targetType: AIGenerationTarget;
  context?: Record<string, unknown>;
  maxTokens?: number;
}

export interface LLMResponse {
  response: unknown;
  model: string;
  tokens: number;
}

export interface LLMProvider {
  generate(req: LLMRequest): Promise<LLMResponse>;
}
export interface AISpecDTO {
  id: string;
  orgId: string;
  prompt: string;
  response: unknown;
  model: string;
  tokens: number;
  createdAt: Date;
}

/**
 * The closed prompt context of RFC-FORM-004 §4 — the list is a privacy decision, not an
 * implementation detail: no submissions, contacts, messages or secrets, ever.
 */
export interface FormGenerationContext {
  /** Allowed field types for this tenant. Absent means the catalogue, minus `payment` (fails closed). */
  fieldTypes?: FormFieldType[];
  locales?: string[];
  defaultLocale?: string;
  vertical?: string;
  /** A checkout provider is configured; `payment` becomes an allowed type only when this is true. */
  checkoutAvailable?: boolean;
}

export interface FormGenerationInput {
  /** The operator's description of what to ask. */
  prompt: string;
  context?: FormGenerationContext;
  /**
   * The operator's current draft, when regenerating. Its presence makes the proposal a **patch**
   * against this draft; its absence makes it a complete initial definition.
   */
  base?: FormDefinitionDto;
}

/**
 * What `generateForm` returns: a **proposal**, never a form.
 *
 * `definition` is a complete validated definition (nothing to diff against on a first generation);
 * `patch` is the field-level diff of a regeneration. Both have passed the same validation the
 * publish gate runs, so an operator never reviews output that could not be published anyway.
 *
 * The types are the **wire** types on purpose: what is accepted is what the client will parse and
 * the operator will see, not a server-only shape the route has to translate (and could translate
 * differently).
 */
export type FormGenerationProposal =
  | { kind: "definition"; definition: FormDefinitionDto }
  | { kind: "patch"; patch: FormPatchDto };

/** Counted by the server from the validated proposal — the draft banner's numbers (RFC-FORM-004 §3). */
export interface FormGenerationSummary {
  fields: number;
  required: number;
  consent: number;
  steps: number;
  /** Publish-gate knowledge: whether the proposal has an email or phone field. */
  identifying: boolean;
}

export interface FormGenerationResult {
  /** The `ai_generations` row of the attempt that validated. */
  generationId: string;
  model: string;
  /** Across every attempt, so a retry's cost is visible. */
  tokens: number;
  attempts: number;
  status: "draft";
  summary: FormGenerationSummary;
  proposal: FormGenerationProposal;
}

export interface AIPipeline {
  generateLayout(
    orgId: string,
    prompt: string,
    context: Record<string, unknown>,
  ): Promise<AISpecDTO>;
  generateContent(orgId: string, contentType: string, prompt: string): Promise<AISpecDTO>;
  generateMachine(orgId: string, machineName: string, description: string): Promise<AISpecDTO>;
  generateForm(orgId: string, input: FormGenerationInput): Promise<FormGenerationResult>;
}
