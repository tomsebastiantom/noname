import type { AIGenerationStorage } from "./adapters/postgres";
import type {
  AgentGenerationActor,
  AIGenerationCapabilities,
  AIPipeline,
  LLMProvider,
} from "./ports";
import { createAIPipeline } from "./service";

export interface AIPipelineDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  storage?: AIGenerationStorage;
  service?: AIPipeline;
  /** Explicit provider double for tests; runtime uses the `llm`-backed resolver below. */
  provider?: LLMProvider;
  /** The `llm`-backed per-org provider resolver built by the composition root. */
  resolveProvider?: (orgId: string, actor?: AgentGenerationActor) => Promise<LLMProvider>;
  /**
   * What this deployment can actually do. Optional: without it the form target trusts the request's
   * `checkoutAvailable` claim (fails closed when absent), and with it the deployment's answer wins.
   * The composition root already holds the checkout port, so wiring it is one line (L14 handoff).
   */
  capabilities?: AIGenerationCapabilities;
}

export function createAIPipelineDomain(deps: AIPipelineDomainDeps = {}) {
  const storage = deps.storage;
  const service =
    deps.service ??
    createAIPipeline({
      storage,
      ...(deps.provider ? { provider: deps.provider } : {}),
      ...(deps.resolveProvider ? { resolveProvider: deps.resolveProvider } : {}),
      ...(deps.capabilities ? { capabilities: deps.capabilities } : {}),
    });
  return { service };
}

export { AgentGenerationInvalidError, AIProviderUnavailableError } from "./errors";
export {
  FormGenerationError,
  FormPromptRejectedError,
  resolveFormGenerationContext,
  validateGeneratedForm,
} from "./form-generation";
export { applyFormPatch, deriveFormPatch, FormPatchError, formPatchBaseHash } from "./form-patch";
export { createAIGenerationRoutes } from "./http/routes";
export {
  AGENT_GENERATION_TARGETS,
  type AgentGenerationActor,
  type AgentGenerationInput,
  type AgentGenerationOptions,
  type AgentGenerationResult,
  type AgentGenerationTarget,
  type AgentProposalVerdict,
  type AIGenerationCapabilities,
  type AIPipeline,
  type LLMProvider,
} from "./ports";
export { detectPromptInjection } from "./prompts/form-system";
export {
  layoutComponentTypes,
  layoutGenerationSystemPrompt,
} from "./prompts/layout-system";
export { dataEnvelope, UNTRUSTED_CLOSE, UNTRUSTED_OPEN } from "./prompts/untrusted";
export {
  createLlmGenerationResolver,
  createLlmProvider,
  createMockProvider,
  type LlmGenerationActor,
  type LlmGenerationRuntime,
  type LlmGenerationSelection,
} from "./providers";
export {
  AI_GENERATION_TARGET_REGISTRY,
  AI_GENERATION_TARGETS,
  type AIGenerationTarget,
} from "./targets";
