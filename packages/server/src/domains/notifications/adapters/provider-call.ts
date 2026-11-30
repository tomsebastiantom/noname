import { fetchWithTimeout } from "@noname/auth";

/**
 * The outbound deadline for every provider transport (SRV-CM-06).
 *
 * Email providers already went through `providerFetch` with a 15 s bound, but SMS and push called bare `fetch` — so one
 * hung Twilio or FCM connection held a worker slot, the BullMQ lock expired, another worker re-ran the job, and the
 * first request could still complete: a duplicate real message with nothing provider-side to absorb it.
 *
 * One constant, one helper. A provider transport that does not bound itself is the defect, not a tuning choice.
 */
export const PROVIDER_TIMEOUT_MS = 15_000;

/** Fetch a provider endpoint under the deadline, whatever the transport. */
export function providerCall(url: string, init: RequestInit = {}): Promise<Response> {
  return fetchWithTimeout(url, init, PROVIDER_TIMEOUT_MS);
}
