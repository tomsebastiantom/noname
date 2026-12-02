import { fetchWithTimeout, HTTP_BUDGETS } from "@noname/http";

/**
 * Outbound timeout for email-provider API calls.
 *
 * Every adapter called bare `fetch`, so a hung provider held the send path open indefinitely (and a
 * worker slot with it). The timeout is generous — providers answer in seconds — and one helper keeps the
 * bound identical across providers.
 */

export function providerFetch(url: string, init: RequestInit): Promise<Response> {
  return fetchWithTimeout(url, init, HTTP_BUDGETS.provider);
}
