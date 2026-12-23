import { createEnvFallbackSecretStore } from "../domains/secrets/adapters/env-fallback";
import { createVaultSecretStore, vaultConfigFromEnv } from "../domains/secrets/adapters/vault";
import type { SecretStorePort } from "../domains/secrets/ports";

/**
 * The tenant secret store, chosen from the environment (SRV-ID-04 moved this out of `bootstrap.ts`, which must keep shrinking).
 *
 * Vault when it is configured, the environment fallback otherwise (comms platform keys only; LLM keys
 * are Vault-only in `domains/llm` and never read env). The warning is here rather than at the call site
 * because every deployment should see the same sentence when org secret writes are unavailable, and the
 * store is created exactly once.
 */
export function createSecretStore(): { store: SecretStorePort; writable: boolean } {
  const config = vaultConfigFromEnv();
  if (!config) {
    console.warn(
      "[secrets] VAULT_ADDR/VAULT_TOKEN not set - using env fallback (no org secret writes; LLM credentials require Vault)",
    );
  }
  // The env fallback reads platform keys but cannot store an org secret (it throws), so callers that WRITE must check this flag rather than discover it at runtime.
  return config
    ? { store: createVaultSecretStore(config), writable: true }
    : { store: createEnvFallbackSecretStore(), writable: false };
}
