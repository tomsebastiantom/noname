import { fetchWithTimeout } from "@noname/auth";

/**
 * Outbound timeout for email-provider API calls.
 *
 * Every adapter called bare `fetch`, so a hung provider held the send path open indefinitely (and a
 * worker slot with it). The timeout is generous — providers answer in seconds — and one helper keeps the
 * bound identical across providers.
 */
export const EMAIL_PROVIDER_TIMEOUT_MS = 15_000;

export function providerFetch(url: string, init: RequestInit): Promise<Response> {
  return fetchWithTimeout(url, init, EMAIL_PROVIDER_TIMEOUT_MS);
}
