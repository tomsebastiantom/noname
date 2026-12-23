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

/**
 * The provider answered, but the model's own content is not JSON.
 *
 * A dedicated type rather than a bare `SyntaxError`, because the pipeline retries **this** and only
 * this: `callLLM` also wraps provider resolution and the audit-row insert, and a `SyntaxError` from
 * either of those used to be caught by the same `instanceof SyntaxError` arm — so a storage bug bought
 * a second paid generation and surfaced as a 422 about the operator's description. The source is now
 * part of the type: only the two content `JSON.parse` sites raise it.
 */
export class ContentParseError extends Error {
  constructor(
    message: string,
    /** Tokens the provider already charged for this response, when the adapter knows them. */
    readonly tokens: number = 0,
  ) {
    super(message);
    this.name = "ContentParseError";
  }
}

/**
 * `AGENT_GENERATION_INVALID` — every bounded attempt was refused by the applier's own validator (F4 D4).
 *
 * The draft-producing tools translate this into `{proposed:false, reason:"invalid_output"}` and propose nothing: a
 * reviewer must never be handed output that could not apply. It is a `DomainError` on purpose so a caller that does
 * not catch it still answers a typed 422 rather than a 500.
 */
export class AgentGenerationInvalidError extends DomainError {
  constructor(
    readonly target: string,
    readonly problems: readonly string[],
    readonly attempts: number,
    /** Tokens spent across every refused attempt; the caller charges them to the run before answering invalid_output. */
    readonly tokens: number = 0,
  ) {
    super(
      `The ${target} proposal did not validate after ${attempts} attempt(s): ${problems.slice(0, 5).join("; ")}`,
      "AGENT_GENERATION_INVALID",
      422,
      { target, problems: [...problems], attempts, tokens },
    );
  }
}
