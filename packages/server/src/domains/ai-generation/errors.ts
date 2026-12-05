import { DomainError } from "../../kernel/errors/domain-error";

/**
 * The errors the generation targets raise that a provider — not a validator — is responsible for.
 *
 * Kept out of `form-generation.ts` because `providers.ts` throws the first one and a provider must not
 * import form logic to do it. Both are `DomainError`s: the kernel maps them to their status with a
 * code, so "the model cannot be reached" is a 503 the surface can act on, never a bare 500.
 */

/**
 * `AI_PROVIDER_UNAVAILABLE` — the provider itself failed: no credentials, a rejected key, a rate
 * limit, a 5xx, or a body that is not JSON.
 *
 * Deliberately **not** retried: a retry is for output the schema refused (RFC-FORM-004 §4 rule 4), and
 * a 401 answered twice is still a 401 — it only doubles the operator's wait. RFC §6 falsifier 1 says
 * the surface must then degrade to templates and say so.
 */
export class AIProviderUnavailableError extends DomainError {
  constructor(message: string) {
    super(message, "AI_PROVIDER_UNAVAILABLE", 503);
  }
}
