/**
 * Provider failover classification (RFC-COMMS-001 §5.4).
 *
 * Only *retryable* failures move to the next provider: a 5xx, a timeout or a 429. A 4xx validation
 * error (bad address, rejected payload) would fail the same way everywhere, and retrying it on a
 * second provider is how one message becomes two attempts and, with some providers, two sends.
 */

/**
 * Adapters surface the provider's status inside the error message (`Resend send failed (503): …`).
 * Parsing it keeps the failover decision in one place; a typed `ProviderSendError` is the follow-up
 * once the six adapters share an error type.
 */
export function isRetryableProviderError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const status = /\((\d{3})\)/.exec(message)?.[1];
  if (status) {
    const code = Number(status);
    return code === 429 || code >= 500;
  }
  return /timeout|timed out|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|fetch failed|network/i.test(
    message,
  );
}

/** Primary first, then the configured failover providers, without duplicates. */
export function providerCandidates(primary: string, configured: readonly string[]): string[] {
  const chain: string[] = [];
  for (const provider of [primary, ...configured]) {
    if (provider && !chain.includes(provider)) chain.push(provider);
  }
  return chain;
}
