import type { SecretsService } from "../secrets/ports";
import type { AIGenerationStorage } from "./adapters/postgres";
import type { AIGenerationCapabilities, AIPipeline } from "./ports";
import { createAIPipeline } from "./service";

export interface AIPipelineDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  storage?: AIGenerationStorage;
  service?: AIPipeline;
  secrets?: Pick<SecretsService, "resolveLLMProvider">;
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
      secrets: deps.secrets,
      storage,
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
  type AgentGenerationInput,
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
export { createLLMProvider, createLLMProviderForApiKey } from "./providers";
export {
  AI_GENERATION_TARGET_REGISTRY,
  AI_GENERATION_TARGETS,
  type AIGenerationTarget,
} from "./targets";
