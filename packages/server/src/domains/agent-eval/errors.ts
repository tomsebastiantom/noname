import { DomainError } from "../../kernel/errors/domain-error";

/**
 * Agent-eval failures use the repository's error taxonomy like every other domain.
 *
 * The harness is internal tooling (CI + an operator CLI), so a failure here is a
 * `DomainError` with a stable `AGENT_EVAL_*` code rather than a bare `Error`: the
 * code identifies the broken seam (invalid suite, missing fixture generation, live
 * adapter unavailable) without interpolating tenant/prompt text into a caller's
 * catch site.
 */
export function agentEvalError(
  code: string,
  message: string,
  details?: Record<string, unknown>,
  httpStatus: 400 | 409 | 422 | 500 | 503 = 400,
): DomainError {
  return new DomainError(message, code, httpStatus, details);
}

/** The live adapter cannot run yet: the model gateway (AR-C1) does not exist in this lane. */
export function liveUnavailableError(reason: string): DomainError {
  return agentEvalError(
    "AGENT_EVAL_LIVE_UNAVAILABLE",
    `Agent eval live mode is not available: ${reason}`,
    { reason },
    503,
  );
}
