import { isProviderSendError } from "../../../kernel/errors/provider-send-error";

/**
 * Provider failover classification (RFC-COMMS-001 §5.4).
 *
 * Only *retryable* failures move to the next provider: a 5xx, a 429 or a transport failure. A 4xx
 * validation error (bad address, rejected payload) would fail the same way everywhere, and retrying
 * it on a second provider is how one message becomes two attempts and, with some providers, two
 * sends.
 *
 * `ProviderSendError` carries the fact; the fallback below only covers errors thrown by code that
 * has not adopted the type yet (third-party SDKs), and is deliberately narrow.
 */
export function isRetryableProviderError(err: unknown): boolean {
  if (isProviderSendError(err)) return err.retryable;

  const message = err instanceof Error ? err.message : String(err);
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
