import type { SecretsService } from "../secrets/ports";
import type { AIGenerationStorage } from "./adapters/postgres";
import type { AIPipeline } from "./ports";
import { createAIPipeline } from "./service";

export interface AIPipelineDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  storage?: AIGenerationStorage;
  service?: AIPipeline;
  secrets?: Pick<SecretsService, "resolveLLMProvider">;
}

export function createAIPipelineDomain(deps: AIPipelineDomainDeps = {}) {
  const storage = deps.storage;
  const service =
    deps.service ??
    createAIPipeline({
      secrets: deps.secrets,
      storage,
    });
  return { service };
}

export {
  AIProviderUnavailableError,
  FormGenerationError,
  FormPromptRejectedError,
  resolveFormGenerationContext,
  validateGeneratedForm,
} from "./form-generation";
export { applyFormPatch, deriveFormPatch, FormPatchError } from "./form-patch";
export { createAIGenerationRoutes } from "./http/routes";
export type { LLMProvider } from "./ports";
export { detectPromptInjection } from "./prompts/form-system";
export { createLLMProvider, createLLMProviderForApiKey } from "./providers";
export type { AIGenerationTarget } from "./targets";
export { AI_GENERATION_TARGET_REGISTRY, AI_GENERATION_TARGETS } from "./targets";
