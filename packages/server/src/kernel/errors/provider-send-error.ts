import { DomainError } from "./domain-error";

/**
 * A provider rejected the send, or the transport to it failed.
 *
 * This exists so failover is a decision about a typed fact, not about parsing a message string.
 * `status === null` means the request never produced an HTTP response (DNS, timeout, socket), which
 * is retryable on another provider; an HTTP status is retryable only for 429 and 5xx.
 *
 * The error lives in the kernel because both notifications adapters and integration diagnostics
 * classify provider failures; neither domain owns the fact.
 */
export class ProviderSendError extends DomainError {
  readonly provider: string;
  readonly status: number | null;

  constructor(
    provider: string,
    status: number | null,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, "PROVIDER_REJECTED", 502, { provider, providerStatus: status });
    this.name = "ProviderSendError";
    this.provider = provider;
    this.status = status;
    if (options?.cause !== undefined) this.cause = options.cause;
  }

  get retryable(): boolean {
    return this.status === null ? true : this.status === 429 || this.status >= 500;
  }
}

export function isProviderSendError(err: unknown): err is ProviderSendError {
  return err instanceof ProviderSendError;
}
