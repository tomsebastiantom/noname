import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import type { SecretStorePort } from "../ports";

/**
 * Reads platform comms keys from env when Vault is not configured.
 *
 * LLM provider keys are deliberately absent: LLM credentials are Vault-only (`domains/llm`), so no
 * `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` fallback exists anywhere in the runtime.
 */
export function createEnvFallbackSecretStore(): SecretStorePort {
  return {
    async putOrgSecret(): Promise<void> {
      throw new ServiceUnavailableError("Vault not configured — cannot store org secrets");
    },

    async getOrgSecret(): Promise<Record<string, string> | null> {
      return null;
    },

    async hasOrgSecret(): Promise<boolean> {
      return false;
    },

    async getPlatformSecret(name: string): Promise<string | null> {
      if (name === "resend_api_key") return process.env.RESEND_API_KEY ?? null;
      return null;
    },
  };
}
