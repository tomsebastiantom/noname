import { fetchWithSessionRecovery, type SessionFetchImpl } from "@noname/auth/session-recovery";
import { authAccountRouteTable } from "@noname/contracts";

/**
 * The one bounded fetch for extension clients.
 *
 * The commerce clients called bare `fetch`, so a request that never answered (a slow capability, a wedged
 * connection) left the storefront UI waiting with no error and no timeout. `AbortSignal.timeout` bounds it; the
 * thrown error names the budget so a failure is diagnosable instead of a hang.
 *
 * Recovery from the retryable near-expiry cookie 401 uses the shared browser-safe
 * `@noname/auth/session-recovery` helper (Web Locks single-flight refresh + one retry); this module only adds the
 * per-attempt extension timeout and its diagnosable error message. `@noname/auth` is a declared workspace
 * dependency; the recovery subpath imports no Node/server module.
 */
export const EXTENSION_FETCH_TIMEOUT_MS = 15_000;

export async function extensionFetch(
  input: string,
  init: RequestInit = {},
  timeoutMs: number = EXTENSION_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const boundedFetch: SessionFetchImpl = async (request, requestInit) => {
    try {
      return await fetch(request, { ...requestInit, signal: AbortSignal.timeout(timeoutMs) });
    } catch (cause) {
      if (
        cause instanceof Error &&
        (cause.name === "AbortError" || cause.name === "TimeoutError")
      ) {
        throw new Error(`Request timed out after ${timeoutMs}ms: ${String(request)}`, { cause });
      }
      throw cause;
    }
  };
  return fetchWithSessionRecovery(input, init, {
    refreshPath: authAccountRouteTable.sessionRefresh.path,
    fetchImpl: boundedFetch,
    origin: typeof window !== "undefined" ? window.location.origin : undefined,
  });
}
