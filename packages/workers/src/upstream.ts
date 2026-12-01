/**
 * The edge's one origin-unavailable strategy.
 *
 * Each route used to improvise: every throw became `502 {"error":"Upstream unavailable"}` with no `Retry-After`,
 * a bot with no schema got a cached 200 shell (a soft-404 a crawler happily indexes), and `resolveSiteId` returned
 * `null` for both "no such tenant" and "the origin is down" (WRK-07). A null cannot carry a reason, so this module
 * provides the threshold question — is the origin down, or is the thing simply not there — and one response shape.
 */
export type UpstreamFailureCode =
  | "origin_timeout"
  | "origin_unavailable"
  /** The origin answered, but not in a shape the contract describes — retrying the same request cannot fix it. */
  | "origin_contract_violation"
  | "edge_internal";

export interface UpstreamFailure {
  code: UpstreamFailureCode;
  /** Omitted when retrying cannot help — a contract violation is fixed by deploying, not by asking again. */
  retryAfterSeconds?: number;
  detail: string;
}

/** The origin answered, but not in a shape its contract describes. */
export function contractViolation(detail: string): UpstreamFailure {
  return { code: "origin_contract_violation", detail };
}

/** Short on purpose: the edge is the first thing a retry hits, and a long hint means a long outage window. */
const DEFAULT_RETRY_AFTER_SECONDS = 15;

export function classifyUpstreamFailure(cause: unknown): UpstreamFailure {
  const name = cause instanceof Error ? cause.name : "";
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (name === "AbortError" || name === "TimeoutError" || /timed out|timeout/i.test(detail)) {
    return {
      code: "origin_timeout",
      retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
      detail,
    };
  }
  return {
    code: "origin_unavailable",
    retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
    detail,
  };
}

/**
 * A response that says "not now" instead of pretending to be content: no `Cache-Control: public`, and a
 * `Retry-After` an operator or crawler can act on.
 */
export function upstreamUnavailableResponse(
  failure: UpstreamFailure,
  message = "Origin unavailable",
) {
  return Response.json(
    { error: message, code: failure.code },
    {
      status: 503,
      headers: {
        // A contract violation carries no hint: asking again will not help, and a fake Retry-After teaches crawlers
        // to keep hammering a broken origin.
        ...(failure.retryAfterSeconds === undefined
          ? {}
          : { "Retry-After": String(failure.retryAfterSeconds) }),
        "Cache-Control": "no-store",
      },
    },
  );
}
