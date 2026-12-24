import type { FormDefinitionDto, LlmFunding, LlmModelRef } from "@noname/contracts";
import type { FormPatchDto } from "@noname/contracts/ai";
import type { FormFieldType } from "@noname/documents";
import type { AIGenerationTarget } from "./targets";

export interface LLMInput {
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

export interface LLMOutput {
  response: unknown;
  model: string;
  tokens: number;
}

export interface LLMProvider {
  generate(req: LLMInput): Promise<LLMOutput>;
  /**
   * `mock` means the no-credential double answered — no provider is configured for this tenant, so the
   * result is a sample rather than a generation. Absent is treated as `live` (a test double, a wired
   * provider), because a real provider must never be able to claim the degraded mode.
   */
  kind?: "live" | "mock";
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
 * What the deployment can actually do, as opposed to what the caller claims.
 *
 * The one availability predicate the form publish path needs is "can this tenant take money"; the
 * request context is the admin's claim, and a claim is not a fact. When the composition passes this,
 * it **wins** over the request (a tenant that says `checkoutAvailable: true` without a provider still
 * cannot generate a payment field).
 */
export interface AIGenerationCapabilities {
  checkoutAvailable?: (orgId: string) => Promise<boolean>;
}

/**
 * The closed prompt context of RFC-FORM-004 §4 — the list is a privacy decision, not an
 * implementation detail: no submissions, contacts, messages or secrets, ever.
 */
export interface FormGenerationContext {
  /** The **requested** allowlist. Absent means the catalogue; an empty list is refused, never widened. */
  fieldTypes?: FormFieldType[];
  locales?: string[];
  defaultLocale?: string;
  vertical?: string;
  /** The admin's claim that a checkout provider exists. A composition-supplied capability overrides it. */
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
  /** `mock` = no provider configured, the double answered; a surface must say so. */
  mode: "live" | "mock";
  summary: FormGenerationSummary;
  proposal: FormGenerationProposal;
}

/**
 * The targets a **propose** tool generates against (F4 D4).
 *
 * The three pre-existing agent targets are here too: the bounded-retry + propose-time-validation shape belongs to the
 * *propose* path, not to the new targets only. `layout`, `content` and `aggregate_type` keep their `generate*` pipeline
 * methods for the legacy executors; the draft tools go through {@link AIPipeline.generateDraft}, so there is one retry
 * implementation instead of four.
 */
export const AGENT_GENERATION_TARGETS = [
  "layout",
  "content",
  "aggregate_type",
  "audience",
  "template",
  "translation",
  "redirect_map",
] as const;

export type AgentGenerationTarget = (typeof AGENT_GENERATION_TARGETS)[number];

/**
 * The workflow target's validation port (DECISION-WORKFLOW-AUTHORING-UX D7).
 *
 * The AI pipeline stays independent of the workflow domain: composition supplies the same publish-gate validator
 * (`validateWorkflowDocument`) and the grammar prompt here, so a proposal the operator sees has already passed the
 * exact gate a manual save would run. `document` is the validator's normalised document when valid.
 */
export interface WorkflowDraftContext {
  systemPrompt: string;
  validate(
    document: unknown,
  ): { valid: true; document: Record<string, unknown> } | { valid: false; problems: string[] };
}

/** The verdict of the applier's own validator, before anything is proposed (F4 D4). */
export type AgentProposalVerdict = { ok: true } | { ok: false; problems: string[] };

export interface AgentGenerationInput {
  prompt: string;
  /** Per-call context for the target's instructions (the target locale, the source entry, …). */
  context?: Record<string, unknown>;
  /** Target-specific instructions; the registry entry is the fallback, exactly as for every other target. */
  systemPrompt?: string;
  /**
   * Validate what applying would produce — the same check the human route runs, not a weaker one for agents.
   *
   * Async because the content validator reads the tenant's content type and locales; a pure signature would force the
   * caller to pre-read them and then validate against a stale copy.
   */
  validate(candidate: unknown): Promise<AgentProposalVerdict>;
}

/**
 * The run context a tool-side generation inherits from the agent run that called it (LLM RFC §6.3:
 * workflow children and tool-called runs inherit the starter's user/org context and cannot escape
 * user/key limits). The composition binds it to `llm` selection, admission and usage attribution;
 * HTTP generation calls omit it (org-level selection, usage rows with null run attribution).
 */
export interface AgentGenerationActor {
  userId?: string | null;
  agentType?: string | null;
  channel?: string | null;
  runId?: string | null;
  taskId?: string | null;
  /** Tokens already charged to the run, for the per-run ceiling check on the next attempt. */
  runTokensUsed?: number;
  /**
   * Pinned run selection from the agent task (LLM RFC §6.4): the model/credential/funding resolved at
   * task creation. Absent = resolve the default selection under `channel`/`userId`/`agentType`.
   */
  model?: LlmModelRef;
  credentialId?: string | null;
  funding?: LlmFunding | null;
}

/** Per-call context for any generation call (draft tools and the legacy task executors). */
export interface AgentGenerationOptions {
  actor?: AgentGenerationActor;
}

/**
 * What an agent generation returns: the validated proposal, and what it cost.
 *
 * `attempts` and `tokens` cover **every** attempt, so a retry's cost is visible rather than folded into a success that
 * only mentions the last call (the same contract `FormGenerationResult` keeps).
 */
export interface AgentGenerationResult {
  generationId: string;
  model: string;
  tokens: number;
  attempts: number;
  /** `mock` = no provider configured, the deterministic double answered. */
  mode: "live" | "mock";
  proposal: unknown;
}

export interface AIPipeline {
  generateLayout(
    orgId: string,
    prompt: string,
    context: Record<string, unknown>,
    options?: AgentGenerationOptions,
  ): Promise<AISpecDTO>;
  generateContent(
    orgId: string,
    contentType: string,
    prompt: string,
    locale?: string,
    options?: AgentGenerationOptions,
  ): Promise<AISpecDTO>;
  generateAggregateType(
    orgId: string,
    aggregateType: string,
    description: string,
    options?: AgentGenerationOptions,
  ): Promise<AISpecDTO>;
  generateForm(orgId: string, input: FormGenerationInput): Promise<FormGenerationResult>;
  /**
   * A complete workflow-document proposal (or a regenerated one when `base` is supplied), validated by the
   * workflow domain's own publish gate. One bounded retry; never saves anything. `mode: "mock"` is a sample.
   */
  generateWorkflow(
    orgId: string,
    input: { prompt: string; base?: Record<string, unknown>; context: WorkflowDraftContext },
  ): Promise<WorkflowGenerationResult>;
  /**
   * One draft-producing agent target, with propose-time validation and one bounded retry (F4 D4).
   *
   * Throws `AgentGenerationInvalidError` when every attempt was refused, so a tool proposes nothing rather than
   * something a reviewer cannot apply.
   */
  generateDraft(
    orgId: string,
    target: AgentGenerationTarget,
    input: AgentGenerationInput,
    options?: AgentGenerationOptions,
  ): Promise<AgentGenerationResult>;
}

/** What `generateWorkflow` returns: a validated document proposal, never a stored workflow. */
export interface WorkflowGenerationResult {
  generationId: string;
  model: string;
  tokens: number;
  attempts: number;
  mode: "live" | "mock";
  status: "draft";
  summary: { steps: number; event: string };
  proposal: { kind: "document"; document: Record<string, unknown> };
}
