import type { LlmErrorCode } from "@noname/contracts";
import { DomainError } from "../../kernel/errors/domain-error";

/**
 * Typed LLM failure (RFC §9, §6.3, §6.4).
 *
 * Every failure a caller can act on carries a stable `LlmErrorCode` from `@noname/contracts`; the HTTP
 * layer maps the code to a status (never a message). The message never contains key material: Vault
 * and provider errors are sanitized before they reach here.
 *
 * Status grouping:
 * - 503 setup/infrastructure: Vault unconfigured/unavailable, secret missing, provider endpoint/list failure;
 * - 409 state: revoked/disabled/expired credential, disabled provider, disabled platform funding, expired
 *   override/trial, no eligible credential;
 * - 404 absent: provider/credential/model not found;
 * - 400 validation: model not allowed, no default model, invalid selection, invalid credential input;
 * - 429 enforcement: limit exceeded.
 */
type LlmHttpStatus = ConstructorParameters<typeof DomainError>[2];

const HTTP_STATUS: Record<LlmErrorCode, LlmHttpStatus> = {
  LLM_VAULT_UNCONFIGURED: 503,
  LLM_VAULT_UNAVAILABLE: 503,
  LLM_CREDENTIAL_SECRET_MISSING: 503,
  LLM_CREDENTIAL_REVOKED: 409,
  LLM_CREDENTIAL_DISABLED: 409,
  LLM_CREDENTIAL_EXPIRED: 409,
  LLM_CREDENTIAL_NOT_FOUND: 404,
  LLM_CREDENTIAL_INVALID: 400,
  LLM_CREDENTIAL_REJECTED: 400,
  LLM_PROVIDER_NOT_FOUND: 404,
  LLM_PROVIDER_DISABLED: 409,
  LLM_PROVIDER_CONFLICT: 409,
  LLM_PROVIDER_ENDPOINT_FAILED: 503,
  LLM_MODEL_LIST_FAILED: 503,
  LLM_MODEL_REFRESH_UNAVAILABLE: 503,
  LLM_MODEL_REFRESH_CONFLICT: 409,
  LLM_MODEL_NOT_FOUND: 404,
  LLM_MODEL_NOT_ALLOWED: 400,
  LLM_NO_DEFAULT_MODEL: 400,
  LLM_NO_ELIGIBLE_CREDENTIAL: 409,
  LLM_PLATFORM_FUNDING_DISABLED: 409,
  LLM_PLATFORM_FALLBACK_DISABLED: 409,
  LLM_OVERRIDE_EXPIRED: 409,
  LLM_TRIAL_EXPIRED: 409,
  LLM_LIMIT_EXCEEDED: 429,
  LLM_INVALID_SELECTION: 400,
  LLM_SCHEMA_INVALID: 500,
};

export class LlmError extends DomainError {
  constructor(code: LlmErrorCode, message: string, details?: Record<string, unknown>) {
    super(message, code, HTTP_STATUS[code], details);
    this.name = "LlmError";
  }

  get llmCode(): LlmErrorCode {
    return this.code as LlmErrorCode;
  }
}

export function llmError(
  code: LlmErrorCode,
  message: string,
  details?: Record<string, unknown>,
): LlmError {
  return new LlmError(code, message, details);
}

export function isLlmError(cause: unknown): cause is LlmError {
  return cause instanceof LlmError;
}

/**
 * A reached provider attempt could not be recorded in `llm_usage` (the accounting/ledger write
 * failed). This is not an `LlmErrorCode` (nothing about the model, key or policy is invalid): plain
 * HTTP generation surfaces answer 500, while agent run adapters treat it as fatal so the run fails
 * closed rather than completing while losing the usage row/tokens (review P1-3 / round 2 P1-1).
 *
 * It stays a `DomainError` so the HTTP error handler maps it as a domain failure (not a generic
 * unhandled error) and the loop's `failFill` / `failureOutcome` keep the stable
 * `usage_accounting_failed` code in the run error details.
 */
export class LlmUsageAccountingError extends DomainError {
  constructor(public readonly cause: unknown) {
    super("The run's LLM usage could not be recorded", "usage_accounting_failed", 500, {
      cause: "usage_accounting_failed",
    });
    this.name = "LlmUsageAccountingError";
  }
}

export { HTTP_STATUS as LLM_ERROR_HTTP_STATUS };
