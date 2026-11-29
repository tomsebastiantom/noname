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

export type { LLMProvider } from "./providers";
export { createLLMProvider, createLLMProviderForApiKey } from "./providers";
