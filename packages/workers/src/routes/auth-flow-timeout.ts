import { HTTP_BUDGETS } from "@noname/http";
import type { Env } from "../types";

/** A login may legitimately wait on several IdP calls; above a minute is an outage, not a deadline. */
export const AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS = 60_000;

/**
 * Deadline for auth-flow calls into the API origin.
 *
 * The origin's login handler runs several sequential ZITADEL session requests, and ZITADEL
 * intentionally delays a failed password for up to 10 seconds. The edge's generic origin budget
 * therefore aborts both slow successful logins and the failed-password response before the user
 * can see an answer. Deployments can tune this budget; an unset or malformed value uses the named
 * auth-flow budget rather than silently returning to the generic 10-second default.
 */
export function authFlowUpstreamTimeoutMs(env: Pick<Env, "AUTH_FLOW_UPSTREAM_TIMEOUT_MS">): number {
  const configured = env.AUTH_FLOW_UPSTREAM_TIMEOUT_MS?.trim();
  if (!configured) return HTTP_BUDGETS.authFlow;
  const timeoutMs = Number(configured);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) return HTTP_BUDGETS.authFlow;
  return Math.min(timeoutMs, AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS);
}
