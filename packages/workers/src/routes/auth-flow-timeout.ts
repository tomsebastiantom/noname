import { HTTP_BUDGETS } from "@noname/http";
import type { Env } from "../types";

/**
 * A login may legitimately wait on several IdP calls. Below 15 seconds is less than ZITADEL's own
 * failed-password delay plus the surrounding session calls; above a minute is an outage, not a deadline.
 */
export const AUTH_FLOW_UPSTREAM_TIMEOUT_MIN_MS = 15_000;
export const AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS = 60_000;

/**
 * Deadline for auth-flow calls into the API origin.
 *
 * The origin's login handler runs several sequential ZITADEL session requests, and ZITADEL
 * intentionally delays a failed password for up to 10 seconds. The edge's generic origin budget
 * therefore aborts both slow successful logins and the failed-password response before the user
 * can see an answer. Deployments can tune this budget. A missing value uses the named auth-flow
 * budget; a malformed or out-of-range value throws so a units mistake cannot silently make every
 * login time out after a few milliseconds or hide an unbounded wait.
 */
export function authFlowUpstreamTimeoutMs(env: Pick<Env, "AUTH_FLOW_UPSTREAM_TIMEOUT_MS">): number {
  const configured = env.AUTH_FLOW_UPSTREAM_TIMEOUT_MS?.trim();
  if (!configured) return HTTP_BUDGETS.authFlow;
  const timeoutMs = Number(configured);
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < AUTH_FLOW_UPSTREAM_TIMEOUT_MIN_MS ||
    timeoutMs > AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS
  ) {
    throw new RangeError(
      `AUTH_FLOW_UPSTREAM_TIMEOUT_MS must be an integer between ${AUTH_FLOW_UPSTREAM_TIMEOUT_MIN_MS} and ${AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS} milliseconds`,
    );
  }
  return timeoutMs;
}
