import type { Env } from "../types";

/**
 * Bounded per-path origin budgets for the edge (D-028 + D-044).
 *
 * The generic 10-second origin budget fits ordinary API calls but not paths that legitimately
 * spend longer on a bounded operation:
 * - agent apply/publish writes wait on the human apply/publish work (~10 s observed, D-028);
 * - synchronous LLM provider probes (credential create/rotate validation, test, model preview) may
 *   make up to two provider calls after D-043, each bounded at 15 s on the server.
 *
 * Both budgets are configured by env, default to a bounded value, and a malformed/out-of-range env
 * fails closed (throws) instead of silently making the path time out in milliseconds or wait
 * forever. The durable model-refresh POST is deliberately NOT in this table: it returns 202 after
 * enqueueing and must stay on the generic budget.
 */

export const AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS = 15_000;
export const AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS = 60_000;
export const AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS = 30_000;

export const LLM_PROBE_UPSTREAM_TIMEOUT_MIN_MS = 30_000;
export const LLM_PROBE_UPSTREAM_TIMEOUT_MAX_MS = 60_000;
export const LLM_PROBE_UPSTREAM_TIMEOUT_DEFAULT_MS = 45_000;

const AGENT_WRITE_PATHS: readonly RegExp[] = [
  /^\/api\/agents\/runs\/[^/]+\/drafts\/apply$/,
  /^\/api\/agents\/runs\/[^/]+\/publish-page$/,
];

/**
 * Synchronous LLM provider probes. Create/rotate now verify the key through the provider profile
 * (D-043), so they are included beside test/preview; refresh is asynchronous and excluded.
 */
const LLM_PROBE_PATHS: readonly RegExp[] = [
  /^\/api\/integrations\/[^/]+\/llm\/credentials$/,
  /^\/api\/integrations\/[^/]+\/llm\/credentials\/[^/]+\/rotate$/,
  /^\/api\/integrations\/[^/]+\/llm\/credentials\/[^/]+\/test$/,
  /^\/api\/integrations\/[^/]+\/llm\/providers\/[^/]+\/models:preview$/,
  /^\/api\/platform\/llm\/credentials$/,
  /^\/api\/platform\/llm\/credentials\/[^/]+\/rotate$/,
  /^\/api\/platform\/llm\/credentials\/[^/]+\/test$/,
];

function isPost(method: string): boolean {
  return method.toUpperCase() === "POST";
}

/** True for the two slow agent run writes (POST only; reads keep the generic budget). */
export function isAgentWritePath(method: string, pathname: string): boolean {
  return isPost(method) && AGENT_WRITE_PATHS.some((pattern) => pattern.test(pathname));
}

/** True for synchronous LLM provider probes (POST only; the 202 refresh stays generic). */
export function isLlmProbePath(method: string, pathname: string): boolean {
  return isPost(method) && LLM_PROBE_PATHS.some((pattern) => pattern.test(pathname));
}

function boundedTimeoutMs(
  env: Record<string, string | undefined>,
  key: string,
  min: number,
  max: number,
  defaultMs: number,
): number {
  const configured = env[key]?.trim();
  if (!configured) return defaultMs;
  const timeoutMs = Number(configured);
  if (!Number.isInteger(timeoutMs) || timeoutMs < min || timeoutMs > max) {
    throw new RangeError(`${key} must be an integer between ${min} and ${max} milliseconds`);
  }
  return timeoutMs;
}

/**
 * The configured agent-write budget. Absent uses the 30-second default; a malformed or
 * out-of-range value throws so a units mistake cannot silently make every apply/publish time out
 * after milliseconds or hide an unbounded wait.
 */
export function agentWriteUpstreamTimeoutMs(
  env: Pick<Env, "AGENT_WRITE_UPSTREAM_TIMEOUT_MS">,
): number {
  return boundedTimeoutMs(
    env as Record<string, string | undefined>,
    "AGENT_WRITE_UPSTREAM_TIMEOUT_MS",
    AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS,
    AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS,
    AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS,
  );
}

/**
 * The configured LLM-probe budget (D-044): 30-60 s, default 45 s (two provider calls of at most
 * 15 s each plus origin work). Malformed/out-of-range env fails closed.
 */
export function llmProbeUpstreamTimeoutMs(env: Pick<Env, "LLM_PROBE_UPSTREAM_TIMEOUT_MS">): number {
  return boundedTimeoutMs(
    env as Record<string, string | undefined>,
    "LLM_PROBE_UPSTREAM_TIMEOUT_MS",
    LLM_PROBE_UPSTREAM_TIMEOUT_MIN_MS,
    LLM_PROBE_UPSTREAM_TIMEOUT_MAX_MS,
    LLM_PROBE_UPSTREAM_TIMEOUT_DEFAULT_MS,
  );
}

/** One lookup for the proxy: the configured path budget, or undefined for the generic budget. */
export function upstreamPathTimeoutMs(
  method: string,
  pathname: string,
  env: Pick<Env, "AGENT_WRITE_UPSTREAM_TIMEOUT_MS" | "LLM_PROBE_UPSTREAM_TIMEOUT_MS">,
): number | undefined {
  if (isAgentWritePath(method, pathname)) return agentWriteUpstreamTimeoutMs(env);
  if (isLlmProbePath(method, pathname)) return llmProbeUpstreamTimeoutMs(env);
  return undefined;
}
