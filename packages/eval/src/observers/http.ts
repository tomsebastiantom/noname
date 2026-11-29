import type { EvalClient, EvalFailureKind } from "../types";

const DEFAULT_TIMEOUT_MS = 10_000;

function classify(cause: unknown): { kind: EvalFailureKind; status: number } {
  const name = cause instanceof Error ? cause.name : "";
  if (name === "AbortError" || name === "TimeoutError") {
    return { kind: "timeout", status: 0 };
  }
  if (cause instanceof SyntaxError) return { kind: "invalid-json", status: 0 };
  return { kind: "network", status: 0 };
}

/**
 * The one HTTP observer.
 *
 * Every check goes through this and nothing else, so a check can never reach a database or a browser
 * behind the caller's back. Failures are classified (HTTP status vs timeout vs network vs unparseable
 * body) instead of collapsing into one opaque error, and every request has a deadline.
 */
export function createHttpClient(options: {
  apiBase: string;
  headers: Record<string, string>;
  timeoutMs?: number;
}): EvalClient {
  const base = options.apiBase.replace(/\/$/, "");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async getJson<T>(path: string) {
      const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
      let response: Response;
      try {
        response = await fetch(url, {
          headers: options.headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (cause) {
        const { kind } = classify(cause);
        return {
          ok: false as const,
          status: 0,
          kind,
          error:
            kind === "timeout"
              ? `request timed out after ${timeoutMs}ms`
              : cause instanceof Error
                ? cause.message
                : String(cause),
        };
      }
      if (!response.ok) {
        return {
          ok: false as const,
          status: response.status,
          kind: "http" as const,
          error: `HTTP ${response.status}`,
        };
      }
      try {
        return { ok: true as const, data: (await response.json()) as T };
      } catch (cause) {
        const { kind } = classify(cause);
        return {
          ok: false as const,
          status: response.status,
          kind,
          error: `unparseable response body: ${cause instanceof Error ? cause.message : String(cause)}`,
        };
      }
    },
  };
}
