import { createEnvFallbackSecretStore } from "../domains/secrets/adapters/env-fallback";
import { createVaultSecretStore, vaultConfigFromEnv } from "../domains/secrets/adapters/vault";

/**
 * The tenant secret store, chosen from the environment (SRV-ID-04 moved this out of `bootstrap.ts`, which must keep shrinking).
 *
 * Vault when it is configured, the environment fallback otherwise. The warning is here rather than at the call site because every deployment should see the same sentence when
 * BYOK is unavailable, and the store is created exactly once.
 */
export function createSecretStore() {
  const config = vaultConfigFromEnv();
  if (!config) {
    console.warn("[secrets] VAULT_ADDR/VAULT_TOKEN not set - using env fallback (no org BYOK)");
  }
  return config ? createVaultSecretStore(config) : createEnvFallbackSecretStore();
}
