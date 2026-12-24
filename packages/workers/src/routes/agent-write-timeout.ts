import type { Env } from "../types";

/**
 * Deadline for the agent run's slow mutating actions.
 *
 * `agent.run.drafts.applied` and `agent.page.published` are written only after the human apply/publish
 * work completes; on a first run that work has been observed at ~10 seconds, which is exactly the
 * edge's generic 10-second origin budget. The edge then answers 503 `Upstream unavailable` while the
 * origin finishes the write, leaving the run page stale until a manual Refresh (D-028, live walk
 * 2026-12-24). These two writes are bounded operations, not streams, so they get their own budget
 * while every other authenticated route keeps the generic one.
 */
export const AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS = 15_000;
export const AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS = 60_000;
export const AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS = 30_000;

const AGENT_WRITE_PATHS: readonly RegExp[] = [
  /^\/api\/agents\/runs\/[^/]+\/drafts\/apply$/,
  /^\/api\/agents\/runs\/[^/]+\/publish-page$/,
];

/** True for the two slow agent run writes (POST only; reads keep the generic budget). */
export function isAgentWritePath(method: string, pathname: string): boolean {
  if (method.toUpperCase() !== "POST") return false;
  return AGENT_WRITE_PATHS.some((pattern) => pattern.test(pathname));
}

/**
 * The configured agent-write budget. Absent uses the 30-second default; a malformed or
 * out-of-range value throws so a units mistake cannot silently make every apply/publish time out
 * after milliseconds or hide an unbounded wait (same policy as `AUTH_FLOW_UPSTREAM_TIMEOUT_MS`).
 */
export function agentWriteUpstreamTimeoutMs(
  env: Pick<Env, "AGENT_WRITE_UPSTREAM_TIMEOUT_MS">,
): number {
  const configured = env.AGENT_WRITE_UPSTREAM_TIMEOUT_MS?.trim();
  if (!configured) return AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS;
  const timeoutMs = Number(configured);
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS ||
    timeoutMs > AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS
  ) {
    throw new RangeError(
      `AGENT_WRITE_UPSTREAM_TIMEOUT_MS must be an integer between ${AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS} and ${AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS} milliseconds`,
    );
  }
  return timeoutMs;
}
