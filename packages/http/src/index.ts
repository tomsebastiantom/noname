/**
 * Outbound HTTP with a deadline — one implementation, one set of budgets (`AUTH-05`, plan §N).
 *
 * This lived in `@noname/auth`, which meant every consumer that needed a timeout imported the auth package: the client prefetcher, the
 * workers' slug resolver, the notification provider call. The default in particular was a naked `number` at each call site, so "why does this
 * request give up after N ms?" needed the call site opened.
 */
export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

/** Max JSON body size when reading untrusted responses (bytes). */
export const MAX_JSON_BODY_BYTES = 256 * 1024;

/**
 * The named budgets, at the values the call sites already used. A call site passes a **name**, so the number is one edit and a naked number
 * there is a review finding rather than a preference.
 */
export const HTTP_BUDGETS = {
  /** The client's admin-panel and page-spec prefetch: a slow edge must not block first paint for the default ten seconds. */
  prefetch: 20_000,
  /** Ordinary outbound calls. */
  default: DEFAULT_FETCH_TIMEOUT_MS,
  /**
   * Browser auth flows that wait on a remote identity provider, which may itself delay a failed
   * password for up to 10 seconds. The edge overrides this per deployment.
   */
  authFlow: 30_000,
  /** JWKS/discovery: a few kilobytes from an IdP that is either there or not. */
  jwks: 5_000,
  /** Provider APIs (email, payments): slower than our own services, faster than a user's patience. */
  provider: 15_000,
} as const;

export type HttpBudget = keyof typeof HTTP_BUDGETS;

export async function fetchWithTimeout(
  input: string | URL | Request,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
