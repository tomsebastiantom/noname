/**
 * The one bounded fetch for extension clients.
 *
 * The commerce clients called bare `fetch`, so a request that never answered (a slow capability, a wedged
 * connection) left the storefront UI waiting with no error and no timeout. \`AbortSignal.timeout\` bounds it; the
 * thrown error names the budget so a failure is diagnosable instead of a hang.
 *
 * Extensions must not depend on \`@noname/auth\` (the storefront bundle would carry server-side auth helpers), so
 * this lives here with no imports.
 */
export const EXTENSION_FETCH_TIMEOUT_MS = 15_000;

export async function extensionFetch(
  input: string,
  init: RequestInit = {},
  timeoutMs: number = EXTENSION_FETCH_TIMEOUT_MS,
): Promise<Response> {
  try {
    return await fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (cause) {
    if (cause instanceof Error && (cause.name === "AbortError" || cause.name === "TimeoutError")) {
      throw new Error(`Request timed out after ${timeoutMs}ms: ${input}`, { cause });
    }
    throw cause;
  }
}
