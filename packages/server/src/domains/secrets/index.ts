import type { TenantSettingsService } from "../../kernel/documents/ports";
import { createLLMProvider, createLLMProviderForApiKey } from "../ai-generation";
import type { SecretStorePort } from "./ports";
import { createSecretsService } from "./service";

export { createEnvFallbackSecretStore } from "./adapters/env-fallback";
export { createVaultSecretStore, vaultConfigFromEnv } from "./adapters/vault";
export type { SecretStorePort, SecretsService, VaultConfig } from "./ports";
export { createSecretsService } from "./service";

export interface SecretsDomainDeps {
  /** Chosen and built by the composition root (`bootstrap.ts`): Vault when configured, env fallback otherwise. */
  store: SecretStorePort;
  tenantSettings?: TenantSettingsService;
}

export function createSecretsDomain(deps: SecretsDomainDeps) {
  const service = createSecretsService({
    store: deps.store,
    tenantSettings: deps.tenantSettings,
    createProvider: createLLMProvider,
    createProviderForApiKey: createLLMProviderForApiKey,
  });

  return { service, store: deps.store };
}
