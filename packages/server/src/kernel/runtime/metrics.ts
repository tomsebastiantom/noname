import client from "prom-client";
import { readinessOf } from "../../platform/readiness";
import { isDraining } from "./lifecycle";
import { getRedisFanoutStatus } from "./redis-fanout-status";

/**
 * Process metrics (S16).
 *
 * Everything is published through `prom-client` rather than a hand-written renderer: the exposition
 * format has sharp edges (label escaping, one `HELP`/`TYPE` per family, bucket layout) and an earlier
 * hand-rolled version of this file shipped a scrape that a strict Prometheus parser rejects. A library
 * that owns the format is the standard answer, and it makes the instrument types (counter, histogram,
 * gauge with a collect callback) declarative instead of string concatenation.
 *
 * What is instrumented, and why each one earns a place:
 * - HTTP duration/count by **route pattern** (not raw path — that would explode cardinality), so
 *   latency and error rate are answerable.
 * - The three failure sites that previously only logged: subscriber failures, post-commit hook failures,
 *   webhook delivery outcomes. "How often does this happen?" is the question logs cannot answer.
 * - Counters for work that has a quantity: retention rows deleted, relay republishes.
 * - Gauges for state that already existed (readiness, draining, Redis fan-out, ClickHouse) plus queue
 *   depth, which is normally the first signal you want when jobs back up.
 */

export const registry = new client.Registry();

/** Node process metrics (CPU, memory, event loop, GC) — conventional names, so leave them unprefixed. */
client.collectDefaultMetrics({ register: registry });

// ---------------------------------------------------------------- HTTP

const HTTP_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export const httpRequestDuration = new client.Histogram({
  name: "noname_http_request_duration_seconds",
  help: "HTTP request duration in seconds, by method, route pattern and status.",
  labelNames: ["method", "route", "status"] as const,
  buckets: HTTP_BUCKETS,
  registers: [registry],
});

export const httpRequestsTotal = new client.Counter({
  name: "noname_http_requests_total",
  help: "HTTP requests by method, route pattern and status.",
  labelNames: ["method", "route", "status"] as const,
  registers: [registry],
});

/** Records one completed request. `route` must be the matched pattern, never the raw URL. */
export function observeHttpRequest(input: {
  method: string;
  route: string;
  status: number;
  durationSeconds: number;
}): void {
  const labels = {
    method: input.method,
    route: input.route,
    status: String(input.status),
  };
  httpRequestsTotal.inc(labels);
  httpRequestDuration.observe(labels, input.durationSeconds);
}

// ------------------------------------------------------- failure counters

/**
 * These three sites used to be invisible: a subscriber could throw on every event, a post-commit hook
 * could fail on every transition, and a webhook could fail every attempt, each leaving only a log line.
 */
/**
 * Deliberately swallowed failures (SRV-C-05). Fire-and-forget sweeps, shutdown hooks and relay cleanup must not throw into a caller that cannot
 * handle them, but before this counter twelve call sites made a failing sweep indistinguishable from one that never ran.
 */
export const swallowedFailures = new client.Counter({
  name: "noname_swallowed_failures_total",
  help: "Failures a call site chose not to propagate, by site.",
  labelNames: ["site"] as const,
  registers: [registry],
});

export const eventBusSubscriberFailures = new client.Counter({
  name: "noname_event_bus_subscriber_failures_total",
  help: "Event-bus subscriber handlers that threw, by event name.",
  labelNames: ["event"] as const,
  registers: [registry],
});

export const postCommitHookFailures = new client.Counter({
  name: "noname_runtime_post_commit_hook_failures_total",
  help: "Post-commit transition hooks that threw (the transition itself still committed).",
  labelNames: ["event"] as const,
  registers: [registry],
});

export const webhookDeliveryOutcomes = new client.Counter({
  name: "noname_webhook_delivery_outcomes_total",
  help: "Outbound webhook delivery attempts by event type and outcome.",
  labelNames: ["event_type", "outcome"] as const,
  registers: [registry],
});

// --------------------------------------------------------- work counters

export const retentionRowsDeleted = new client.Counter({
  name: "noname_retention_rows_deleted_total",
  help: "Rows removed by retention sweeps, by table.",
  labelNames: ["table"] as const,
  registers: [registry],
});

export const transitionRelayRepublished = new client.Counter({
  name: "noname_transition_relay_republished_total",
  help: "Committed transitions re-published by the relay because their event was never delivered.",
  registers: [registry],
});

/**
 * Eval jobs that ended failed, by queue lane.
 *
 * A failed eval job was previously visible only in Redis (EVAL-02). "Did the sweep run, and did it fail?" is the question
 * an operator asks first, and a counter answers it without attaching to a queue.
 */
export const evalJobFailures = new client.Counter({
  name: "noname_eval_job_failures_total",
  help: "Eval jobs that ended failed, by queue name.",
  labelNames: ["queue"] as const,
  registers: [registry],
});

// ---------------------------------------------------------------- gauges

/** Last database probe result, written by the `/ready` handler so the gauge reflects a real check. */
/** Metrics registry state: the last database probe result and the queue-depth collector injected at composition. */
const metricsState: {
  lastDatabaseOk: boolean;
  authLockPoolSize: number;
  queueDepthCollector: QueueDepthCollector | null;
  queueOldestAgeCollector: QueueOldestAgeCollector | null;
} = {
  lastDatabaseOk: false,
  authLockPoolSize: 0,
  queueDepthCollector: null,
  queueOldestAgeCollector: null,
};

export function recordDatabaseProbe(ok: boolean): void {
  metricsState.lastDatabaseOk = ok;
}

/** Configured dedicated org-lock pool size, recorded once at boot from `AUTH_LOCK_POOL_SIZE`. */
export function recordAuthLockPoolSize(size: number): void {
  metricsState.authLockPoolSize = size;
}

new client.Gauge({
  name: "noname_up",
  help: "1 while the process is serving.",
  registers: [registry],
  collect() {
    this.set(1);
  },
});

new client.Gauge({
  name: "noname_ready",
  help: "1 when hard dependencies are usable and shutdown has not begun.",
  registers: [registry],
  collect() {
    this.set(metricsState.lastDatabaseOk && !isDraining() ? 1 : 0);
  },
});

new client.Gauge({
  name: "noname_draining",
  help: "1 once shutdown has started.",
  registers: [registry],
  collect() {
    this.set(isDraining() ? 1 : 0);
  },
});

new client.Gauge({
  name: "noname_auth_lock_pool_size",
  help: "Configured size of the dedicated Postgres pool that holds org lifecycle lock transactions.",
  registers: [registry],
  collect() {
    this.set(metricsState.authLockPoolSize);
  },
});

new client.Gauge({
  name: "noname_uptime_seconds",
  help: "Seconds since the process started.",
  registers: [registry],
  collect() {
    this.set(process.uptime());
  },
});

new client.Gauge({
  name: "noname_redis_fanout_degraded",
  help: "1 when any Redis fan-out subsystem is degraded to single-instance mode.",
  registers: [registry],
  collect() {
    this.set(getRedisFanoutStatus().degraded ? 1 : 0);
  },
});

new client.Gauge({
  name: "noname_redis_fanout_subsystem_active",
  help: "1 when this Redis fan-out subsystem's connections are ready.",
  labelNames: ["subsystem"] as const,
  registers: [registry],
  collect() {
    const { subsystems } = getRedisFanoutStatus();
    for (const [subsystem, active] of Object.entries(subsystems)) {
      this.set({ subsystem }, active ? 1 : 0);
    }
  },
});

new client.Gauge({
  name: "noname_clickhouse_ready",
  help: "1 when ClickHouse ingest is ready.",
  registers: [registry],
  collect() {
    this.set(readinessOf("clickhouse").ready ? 1 : 0);
  },
});

new client.Gauge({
  name: "noname_clickhouse_ensure_attempts",
  help: "Attempts made to ensure the ClickHouse table exists.",
  registers: [registry],
  collect() {
    this.set(readinessOf("clickhouse").attempts ?? 0);
  },
});

/**
 * Queue depth by queue and state. Supplied by the caller rather than imported here, so this module stays
 * free of a dependency on the BullMQ layer (and on Redis) — it is only data.
 */
type QueueDepthCollector = () => Promise<Record<string, Record<string, number>>>;

export function setQueueDepthCollector(collector: QueueDepthCollector): void {
  metricsState.queueDepthCollector = collector;
}

/** Oldest waiting/delayed job age per BullMQ queue, supplied by the same collector owner as depth. */
type QueueOldestAgeCollector = () => Promise<Record<string, number | null>>;

export function setQueueOldestAgeCollector(collector: QueueOldestAgeCollector): void {
  metricsState.queueOldestAgeCollector = collector;
}

new client.Gauge({
  name: "noname_bullmq_queue_depth",
  help: "Jobs in a BullMQ queue by state.",
  labelNames: ["queue", "state"] as const,
  registers: [registry],
  async collect() {
    if (!metricsState.queueDepthCollector) return;
    const depths = await metricsState.queueDepthCollector();
    for (const [queue, states] of Object.entries(depths)) {
      for (const [state, count] of Object.entries(states)) {
        this.set({ queue, state }, count);
      }
    }
  },
});

new client.Gauge({
  name: "noname_bullmq_queue_oldest_job_age_seconds",
  help: "Age since creation of the oldest waiting/delayed job in a BullMQ queue (delayed age is queue age, not time until due; approximate from the first 50 ascending jobs).",
  labelNames: ["queue"] as const,
  registers: [registry],
  async collect() {
    if (!metricsState.queueOldestAgeCollector) return;
    const ages = await metricsState.queueOldestAgeCollector();
    for (const [queue, age] of Object.entries(ages)) {
      if (age !== null) this.set({ queue }, age);
    }
  },
});

// ---------------------------------------------------------------- eval
//
// One run produces one decision; per-check detail is counted here rather than written to the audit kernel.
// The audit row is the decision (see docs/2026-11-07/RFC-RELEASE-GATE.md §8), not every check.

export const evalRunsTotal = new client.Counter({
  name: "noname_eval_runs_total",
  help: "Eval gate decisions by outcome.",
  labelNames: ["decision"] as const,
  registers: [registry],
});

export const evalChecksTotal = new client.Counter({
  name: "noname_eval_checks_total",
  help: "Eval check results by check id, status and level.",
  labelNames: ["check", "status", "level"] as const,
  registers: [registry],
});

export const evalUnverifiedTotal = new client.Counter({
  name: "noname_eval_unverified_total",
  help: "Eval runs that completed with required checks unverified.",
  registers: [registry],
});

export const evalFlakyTotal = new client.Counter({
  name: "noname_eval_flaky_total",
  help: "Eval checks that failed once and passed on retry.",
  registers: [registry],
});

export const evalResultsReusedTotal = new client.Counter({
  name: "noname_eval_results_reused_total",
  help: "Eval results served from the content-addressed cache.",
  registers: [registry],
});

export const evalResultsComputedTotal = new client.Counter({
  name: "noname_eval_results_computed_total",
  help: "Eval results actually recomputed.",
  registers: [registry],
});

export const evalGateReuseTotal = new client.Counter({
  name: "noname_eval_gate_reuse_total",
  help: "Gate runs that reused a result. Must stay 0: a gate never reuses.",
  registers: [registry],
});

/** Report reuse/computed counts from the CLI or worker (the server does not run checks itself). */
export function recordEvalReuse(input: { reused: number; computed: number; gate?: boolean }): void {
  if (input.reused > 0) evalResultsReusedTotal.inc(input.reused);
  if (input.computed > 0) evalResultsComputedTotal.inc(input.computed);
  if (input.gate && input.reused > 0) evalGateReuseTotal.inc();
}

export function recordEvalResult(result: {
  passed: boolean;
  counts: { unverified: number; flaky?: number };
  checks: Array<{ id: string; status: string; level: string }>;
}): void {
  evalRunsTotal.inc({ decision: result.passed ? "pass" : "blocked" });
  for (const check of result.checks) {
    evalChecksTotal.inc({ check: check.id, status: check.status, level: check.level });
  }
  if (result.counts.unverified > 0) evalUnverifiedTotal.inc();
  if ((result.counts.flaky ?? 0) > 0) evalFlakyTotal.inc(result.counts.flaky ?? 0);
}

// ---------------------------------------------------------------- agent identity

const agentUserInfoCacheTotal = new client.Counter({
  name: "noname_agent_userinfo_cache_total",
  help: "Agent userinfo role lookups by cache result (hit, miss, error).",
  labelNames: ["result"] as const,
  registers: [registry],
});

const agentUserInfoDuration = new client.Histogram({
  name: "noname_agent_userinfo_duration_seconds",
  help: "Agent userinfo role lookup duration, by cache result.",
  labelNames: ["result"] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registry],
});

const agentTokenRateLimitedTotal = new client.Counter({
  name: "noname_agent_token_rate_limited_total",
  help: "Agent token mint requests rejected by the per-agent rate limit.",
  registers: [registry],
});

const agentKeyRotationsTotal = new client.Counter({
  name: "noname_agent_key_rotations_total",
  help: "ZITADEL service-account keys rotated for registered agents.",
  registers: [registry],
});

export function recordAgentUserInfo(result: "hit" | "miss" | "error", seconds: number): void {
  agentUserInfoCacheTotal.inc({ result });
  agentUserInfoDuration.observe({ result }, seconds);
}

const agentTokenRejectionsTotal = new client.Counter({
  name: "noname_agent_token_rejections_total",
  help: "Agent token rejections by reason (unregistered, no_grant, expired, subject_mismatch, agent_mismatch, no_permissions).",
  labelNames: ["reason"] as const,
  registers: [registry],
});

export function recordAgentTokenRejection(reason: string): void {
  agentTokenRejectionsTotal.inc({ reason });
}

export function recordAgentTokenRateLimited(): void {
  agentTokenRateLimitedTotal.inc();
}

export function recordAgentKeyRotation(): void {
  agentKeyRotationsTotal.inc();
}

/**
 * Capability denials that are not written to the tamper-evident audit chain.
 *
 * The chain takes a per-org advisory lock and computes the next link, so a public endpoint that
 * wrote a row for every pre-identity failure would let anyone append to a tenant's chain and add
 * inline latency. Those denials are counted instead — by surface, a fixed label — while denials for
 * an identified actor still get their audit row.
 */
const capabilityDenialsTotal = new client.Counter({
  name: "noname_capability_denials_total",
  help: "Capability denials without an audit row (pre-identity or unknown capability), by surface.",
  labelNames: ["surface"] as const,
  registers: [registry],
});

export function recordUnauditedCapabilityDenial(surface: "http" | "mcp"): void {
  capabilityDenialsTotal.inc({ surface });
}

// ------------------------------------------------- ZITADEL management token (BUG-ADMIN-1)

/**
 * The boot-time RFC 7523 exchange, measured rather than guessed.
 *
 * The token was cached per process but never warmed, so the first admin mutation of a process paid the
 * exchange *inside* the request the edge gives 10 s (`DEFAULT_FETCH_TIMEOUT_MS`). When it did not fit, the
 * edge answered 503 `origin_timeout` while the origin finished the write: a successful mutation reported as a
 * failure. The histogram answers "how cold was this boot?" and whether warming failed.
 */
const managementTokenWarmDuration = new client.Histogram({
  name: "noname_zitadel_management_token_warm_seconds",
  help: "ZITADEL management-token (RFC 7523) exchange duration at boot, by outcome.",
  labelNames: ["outcome"] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
  registers: [registry],
});

export function recordManagementTokenWarm(outcome: "ok" | "error", seconds: number): void {
  managementTokenWarmDuration.observe({ outcome }, seconds);
}

// ------------------------------------------------- AR-D1 agent child wake/approval

export type AgentChildWakeOutcome =
  | "advanced"
  | "duplicate"
  | "unmatched"
  | "unavailable"
  | "skipped";

const agentChildWakeOutcomes = new client.Counter({
  name: "noname_agent_child_wake_outcomes_total",
  help: "Workflow agent-child wake attempts by outcome (advanced, duplicate/late, unmatched, unavailable, skipped).",
  labelNames: ["outcome"] as const,
  registers: [registry],
});

const agentChildWakeLatency = new client.Histogram({
  name: "noname_agent_child_wake_latency_seconds",
  help: "Elapsed time from a child's terminal write to the parent wake/advance, by outcome.",
  labelNames: ["outcome"] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300],
  registers: [registry],
});

export function recordAgentChildWake(input: {
  outcome: AgentChildWakeOutcome;
  durationSeconds?: number;
}): void {
  agentChildWakeOutcomes.inc({ outcome: input.outcome });
  if (input.durationSeconds !== undefined) {
    agentChildWakeLatency.observe({ outcome: input.outcome }, Math.max(0, input.durationSeconds));
  }
}

const agentApprovalDecisions = new client.Counter({
  name: "noname_agent_approval_decisions_total",
  help: "Human decisions on parked agent tool approvals, by decision.",
  labelNames: ["decision"] as const,
  registers: [registry],
});

const agentApprovalWait = new client.Histogram({
  name: "noname_agent_approval_wait_seconds",
  help: "Time a task spent parked awaiting approval before a decision was recorded.",
  labelNames: ["decision"] as const,
  buckets: [1, 5, 15, 60, 300, 900, 3600, 21_600, 86_400],
  registers: [registry],
});

export function recordAgentApprovalDecision(input: {
  decision: "approved" | "rejected";
  waitSeconds?: number;
}): void {
  agentApprovalDecisions.inc({ decision: input.decision });
  if (input.waitSeconds !== undefined) {
    agentApprovalWait.observe({ decision: input.decision }, Math.max(0, input.waitSeconds));
  }
}

// ---------------------------------------------------------------- render

// ------------------------------------------------- AR-F1 tenant fairness / limiter

const runtimeLimiterDecisions = new client.Counter({
  name: "noname_runtime_limiter_decisions_total",
  help: "Tenant runtime limiter acquire/check decisions by scope, decision and denial reason.",
  labelNames: ["scope", "decision", "reason"] as const,
  registers: [registry],
});

export function recordRuntimeLimiterDecision(input: {
  scope: string;
  decision: "allowed" | "denied";
  reason: string;
}): void {
  runtimeLimiterDecisions.inc({
    scope: input.scope,
    decision: input.decision,
    reason: input.reason,
  });
}

const runtimeBackoffs = new client.Counter({
  name: "noname_runtime_backoff_total",
  help: "Jobs/runs/backlog items delayed, requeued or answered 429/503 by the runtime limiter, by scope and reason.",
  labelNames: ["scope", "reason"] as const,
  registers: [registry],
});

export function recordRuntimeBackoff(scope: string, reason: string): void {
  runtimeBackoffs.inc({ scope, reason });
}

const workflowResumeSweepDuration = new client.Histogram({
  name: "noname_workflow_resume_sweep_seconds",
  help: "Duration of one workflow resume sweep tick.",
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300],
  registers: [registry],
});

export function recordWorkflowResumeSweep(seconds: number): void {
  workflowResumeSweepDuration.observe(Math.max(0, seconds));
}

const workflowResumeAdvanceDuration = new client.Histogram({
  name: "noname_workflow_resume_advance_seconds",
  help: "Time to advance one claimed workflow run during a resume sweep, by outcome.",
  labelNames: ["outcome"] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [registry],
});

export function recordWorkflowResumeAdvance(
  outcome: "resumed" | "failed" | "denied",
  seconds: number,
): void {
  workflowResumeAdvanceDuration.observe({ outcome }, Math.max(0, seconds));
}

const workflowResumeClaims = new client.Counter({
  name: "noname_workflow_resume_claims_total",
  help: "Workflow runs claimed by the resume sweep, by tenant org.",
  labelNames: ["org"] as const,
  registers: [registry],
});

export function recordWorkflowResumeClaim(orgId: string): void {
  workflowResumeClaims.inc({ org: orgId });
}

const runtimeLeaseReclaims = new client.Counter({
  name: "noname_runtime_lease_reclaims_total",
  help: "Expired leases reclaimed after a crash, by lease scope.",
  labelNames: ["scope"] as const,
  registers: [registry],
});

export function recordRuntimeLeaseReclaims(scope: string, count: number): void {
  if (count > 0) runtimeLeaseReclaims.inc({ scope }, count);
}

const agentSpendTokens = new client.Counter({
  name: "noname_agent_spend_tokens_total",
  help: "Tokens spent by completed agent runs, by tenant org.",
  labelNames: ["org"] as const,
  registers: [registry],
});

const agentRunTokens = new client.Histogram({
  name: "noname_agent_run_tokens",
  help: "Tokens spent by one completed agent run.",
  buckets: [0, 100, 500, 1000, 5000, 10_000, 50_000, 150_000, 1_000_000],
  registers: [registry],
});

export function recordAgentRunSpend(input: { orgId: string; tokens: number }): void {
  // Completed runs only: failed/parked runs still have their actual usage in the A1 budget ledger,
  // but this product metric is the spend of runs that completed.
  const tokens = Math.max(0, input.tokens);
  agentSpendTokens.inc({ org: input.orgId }, tokens);
  agentRunTokens.observe(tokens);
}

export async function renderMetrics(): Promise<string> {
  return registry.metrics();
}

/** Test-only: zero every instrument between test files (registrations are kept). */
export function resetMetricsForTests(): void {
  registry.resetMetrics();
  metricsState.lastDatabaseOk = false;
  metricsState.authLockPoolSize = 0;
}
