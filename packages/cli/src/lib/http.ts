/**
 * The CLI's one HTTP client.
 *
 * Seven bare `fetch` calls in the eval command had three different failure policies and no timeout: tenant
 * resolution failed with exit 2, the gate record failed with exit 1, and five cache/telemetry calls swallowed
 * everything — including the ones whose failure is a *correctness* signal (a gate silently reusing a stale result
 * is worse than a failed gate). A hung API also hung the CLI after it had already spent minutes driving a browser
 * (CLI2-02).
 *
 * So each call now declares its policy, and every call has a deadline.
 */
export type FailurePolicy = "fatal" | "degrade";

export class CliFetchError extends Error {
  readonly what: string;
  readonly cause?: unknown;

  constructor(what: string, message: string, cause?: unknown) {
    super(`${what}: ${message}`);
    this.name = "CliFetchError";
    this.what = what;
    this.cause = cause;
  }
}

export interface CliFetchOptions {
  /** `fatal` throws for the command; `degrade` warns and returns null. */
  policy: FailurePolicy;
  /** Human name of the call, used in the message — never the raw URL with credentials. */
  what: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Perform one request. Returns the response for `degrade` callers to inspect; returns `null` when a degraded call
 * failed (the caller treats that as "no data").
 */
export async function cliFetch(
  url: string,
  init: RequestInit,
  options: CliFetchOptions,
): Promise<Response | null> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      throw new CliFetchError(options.what, `HTTP ${response.status}`);
    }
    return response;
  } catch (cause) {
    const message =
      cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")
        ? `timed out after ${timeoutMs}ms`
        : cause instanceof Error
          ? cause.message
          : String(cause);

    if (options.policy === "degrade") {
      console.warn(`[eval] ${options.what} unavailable (${message}); continuing without it`);
      return null;
    }
    throw cause instanceof CliFetchError ? cause : new CliFetchError(options.what, message, cause);
  }
}

/** Parse JSON from a response that `cliFetch` returned, reporting a malformed body as a fatal CLI error. */
export async function cliFetchJson<T>(
  url: string,
  init: RequestInit,
  options: CliFetchOptions,
): Promise<T | null> {
  const response = await cliFetch(url, init, options);
  if (!response) return null;
  try {
    return (await response.json()) as T;
  } catch (cause) {
    if (options.policy === "degrade") {
      console.warn(`[eval] ${options.what} returned invalid JSON; continuing without it`);
      return null;
    }
    throw new CliFetchError(options.what, "invalid JSON body", cause);
  }
}
