import { randomUUID } from "node:crypto";
import { createClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
import { createDatabase, type Database } from "../../../drizzle";
import { DomainError, ValidationError } from "../../../kernel/errors/domain-error";
import { renderMetrics } from "../../../kernel/runtime/metrics";
import {
  createRedisLimiterClient,
  createTenantRuntimeLimiter,
  type LimiterRedisClient,
  type ResolvedRuntimeLimits,
  type RuntimeLimitsResolver,
  runtimeLimiterKeys,
  type TenantRuntimeLimiter,
} from "../../../kernel/runtime/redis-limiter";
import { noteSwallowed } from "../../../platform/swallowed";
import { clickHouseTracer } from "../../../platform/tracing/clickhouse";
import { createWorkflowService } from "../service";
import { createWorkflowPostgresStore } from "../store";
import { startByName } from "./author";

/**
 * AR-F1 repeatable multi-tenant load harness.
 *
 * Scope and honesty: this drives the real shared Redis limiter, the real Postgres workflow store
 * and service resume sweep, the Postgres due-queue backlog, and a ClickHouse round-trip. It does not
 * start an API replica or a model provider; "agent work" is the limiter workload (the part under
 * test) and "workflow work" is a real sweep over real rows. Every org and Redis key is
 * namespaced by one per-run id and the Postgres rows are removed in `finally`.
 *
 * Bounded by explicit options; it never touches another tenant's rows, a production queue name, or
 * a shared quota key outside the per-run prefix.
 */

export interface ArF1LoadOptions {
  /** Heavy tenant's due workflow runs. */
  heavyRuns: number;
  /** Number of light tenants. */
  lightOrgs: number;
  /** Due workflow runs per light tenant. */
  lightRunsPerOrg: number;
  /** Simulated agent tasks per limiter tenant. */
  limiterTasksPerOrg?: number;
  /** Global concurrency of simulated limiter tasks. */
  limiterConcurrency?: number;
  /** How long a simulated agent run holds its lease. */
  limiterHoldMs?: number;
  /** Override the generated run id (for a reproducible script run). */
  runId?: string;
}

export interface LatencySummary {
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  samples: number;
}

export interface AdvanceLatencySummary {
  p50Ms: number;
  p95Ms: number;
  samples: number;
}

export interface ArF1LoadResult {
  runId: string;
  limiter: {
    orgs: string[];
    tasks: number;
    allowed: number;
    denied: number;
    allowedByOrg: Record<string, number>;
    deniedByOrg: Record<string, number>;
    denialReasons: Record<string, number>;
    acquireLatency: LatencySummary;
    crashRecoveryAfterTtl: boolean;
    idempotentRelease: boolean;
  };
  workflow: {
    heavyOrg: string;
    lightOrgs: string[];
    totalRuns: number;
    claimedByOrg: Record<string, number>;
    advancedByOrg: Record<string, number>;
    resumed: number;
    failed: number;
    sweepMs: number;
    advanceLatency: AdvanceLatencySummary;
    backlogBefore: Record<string, { waiting: number; due: number; oldestWaitingAt: string | null }>;
    backlogAfter: Record<string, { waiting: number; due: number; oldestWaitingAt: string | null }>;
  };
  /** Due-run queue depth / oldest-due age measured from the real Postgres backlog before the sweep. */
  workflowQueue: { waiting: number; due: number; oldestDueAgeSeconds: number };
  clickhouse: { ok: boolean; latencyMs: number };
  cleanup: { workflowRowsRemaining: number; redisKeysDeleted: number };
}

const ACTOR = { kind: "human" as const, id: "ar-f1-load" };
const DEFAULT_LOAD_TIER = { ratePerMinute: 6000, concurrency: 100 };

/** Fixed tier map → the limiter's `llm`-limit resolver port (mechanics-only harness). */
function resolverFromTiers(
  tiers: Map<string, { ratePerMinute: number; concurrency: number }>,
): RuntimeLimitsResolver {
  return async (input): Promise<ResolvedRuntimeLimits> => {
    const tier = tiers.get(input.orgId) ?? DEFAULT_LOAD_TIER;
    return { org: tier, scope: tier };
  };
}
const WAITING_DOCUMENT = {
  name: "ar-f1-load-waiting",
  trigger: { event: "ar.f1.load" },
  steps: [
    { id: "pause", kind: "wait", params: { hours: 1 } },
    { id: "done", kind: "end", params: {} },
  ],
};

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function summarize(samples: number[]): LatencySummary {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    p50Ms: Number(percentile(sorted, 50).toFixed(2)),
    p95Ms: Number(percentile(sorted, 95).toFixed(2)),
    maxMs: Number(percentile(sorted, 100).toFixed(2)),
    samples: sorted.length,
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Parse an approximate quantile from a prom-client histogram's cumulative buckets. When a
 * `baseline` scrape is supplied, only the counter delta since that scrape is used, so the harness
 * never needs the test-only `resetMetricsForTests` helper. Prometheus bucket bounds (`le`) are in
 * seconds (the histogram is named `_seconds`); this helper converts the result to milliseconds so
 * it is directly comparable with the limiter's millisecond latency summaries.
 */
export function histogramQuantile(
  body: string,
  metric: string,
  labels: string,
  quantile: number,
  baseline?: string,
): number {
  const read = (text: string): Map<number, number> => {
    const found = new Map<number, number>();
    for (const line of text.split("\n")) {
      if (!line.startsWith(`${metric}_bucket{`)) continue;
      if (!labels.split(",").every((label) => line.includes(label))) continue;
      const le = /le="([^"]+)"/.exec(line)?.[1];
      const count = Number(line.trim().split(" ").at(-1));
      if (!le || !Number.isFinite(count)) continue;
      found.set(le === "+Inf" ? Number.POSITIVE_INFINITY : Number(le), count);
    }
    return found;
  };
  const after = read(body);
  const before = baseline ? read(baseline) : new Map<number, number>();
  const total =
    (after.get(Number.POSITIVE_INFINITY) ?? 0) - (before.get(Number.POSITIVE_INFINITY) ?? 0);
  if (total <= 0 || quantile <= 0) return 0;
  const target = quantile * total;
  let previousLe = 0;
  let previousCount = 0;
  const bounds = [...after.keys()].sort((a, b) => a - b);
  for (const le of bounds) {
    const delta = (after.get(le) ?? 0) - (before.get(le) ?? 0);
    if (delta >= target) {
      if (!Number.isFinite(le)) return previousLe * 1000;
      const span = delta - previousCount;
      const fraction = span > 0 ? (target - previousCount) / span : 1;
      return (previousLe + (le - previousLe) * fraction) * 1000;
    }
    // Advance the lower bound even when this bucket's delta is zero; dropping a zero-delta
    // bucket would interpolate from an older (or zero) lower bound and understate the quantile.
    if (Number.isFinite(le)) previousLe = le;
    previousCount = delta;
  }
  return previousLe * 1000;
}

export function metricValue(body: string, metric: string, labels: string): number {
  for (const line of body.split("\n")) {
    if (!line.startsWith(`${metric}{`)) continue;
    if (!labels.split(",").every((label) => line.includes(label))) continue;
    const value = Number(line.trim().split(" ").at(-1));
    if (Number.isFinite(value)) return value;
  }
  return 0;
}

async function runLimiterLoad(input: {
  runId: string;
  heavyOrg: string;
  lightOrgIds: string[];
  tasksPerOrg: number;
  concurrency: number;
  holdMs: number;
  redis: LimiterRedisClient;
}): Promise<ArF1LoadResult["limiter"]> {
  const { runId, heavyOrg, lightOrgIds, tasksPerOrg, concurrency, holdMs, redis } = input;
  const policies = new Map<string, { ratePerMinute: number; concurrency: number }>([
    [heavyOrg, { ratePerMinute: 60, concurrency: 2 }],
    ...lightOrgIds.map(
      (orgId) =>
        [orgId, { ratePerMinute: 120, concurrency: 8 }] as [
          string,
          { ratePerMinute: number; concurrency: number },
        ],
    ),
  ]);
  const limiter = createTenantRuntimeLimiter({
    redis,
    prefix: `ar-f1-load:${runId}`,
    resolveLimits: resolverFromTiers(policies),
  });
  const orgs = [heavyOrg, ...lightOrgIds];
  const tasks: Array<{ orgId: string }> = [];
  for (const orgId of orgs) {
    for (let index = 0; index < tasksPerOrg; index += 1) tasks.push({ orgId });
  }

  let cursor = 0;
  const latencies: number[] = [];
  const allowedByOrg: Record<string, number> = {};
  const deniedByOrg: Record<string, number> = {};
  const denialReasons: Record<string, number> = {};
  let allowed = 0;
  let denied = 0;

  const worker = async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor++];
      if (!task) continue;
      const started = performance.now();
      const result = await limiter.acquire({
        orgId: task.orgId,
        agentType: "analyst",
        channel: "worker",
        provider: "openai",
        scope: "ar_f1_load",
        ttlMs: Math.max(5_000, holdMs * 4),
      });
      latencies.push(performance.now() - started);
      if (result.ok) {
        allowed += 1;
        allowedByOrg[task.orgId] = (allowedByOrg[task.orgId] ?? 0) + 1;
        await sleep(holdMs);
        await result.lease.release();
      } else {
        denied += 1;
        deniedByOrg[task.orgId] = (deniedByOrg[task.orgId] ?? 0) + 1;
        denialReasons[result.reason] = (denialReasons[result.reason] ?? 0) + 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));

  // Crash recovery: hold a short-TTL lease without releasing, then acquire again after the TTL.
  const crashOrg = `${heavyOrg}-crash`;
  const crashLimiter: TenantRuntimeLimiter = createTenantRuntimeLimiter({
    redis,
    prefix: `ar-f1-load:${runId}`,
    resolveLimits: resolverFromTiers(new Map([[crashOrg, { ratePerMinute: 600, concurrency: 1 }]])),
  });
  const held = await crashLimiter.acquire({
    orgId: crashOrg,
    channel: "worker",
    scope: "ar_f1_load",
    // The limiter floors a lease TTL at 1s; stay just above it to keep the harness bounded.
    ttlMs: 1_000,
  });
  let crashRecoveryAfterTtl = false;
  if (held.ok) {
    await sleep(1_200);
    const afterTtl = await crashLimiter.acquire({
      orgId: crashOrg,
      channel: "worker",
      scope: "ar_f1_load",
      ttlMs: 5_000,
    });
    crashRecoveryAfterTtl = afterTtl.ok;
    if (afterTtl.ok) await afterTtl.lease.release();
  }

  // Idempotent release: releasing the same lease twice is not an error and does not free a second slot.
  const idempotentOrg = `${heavyOrg}-release`;
  const idemLimiter: TenantRuntimeLimiter = createTenantRuntimeLimiter({
    redis,
    prefix: `ar-f1-load:${runId}`,
    resolveLimits: resolverFromTiers(
      new Map([[idempotentOrg, { ratePerMinute: 600, concurrency: 1 }]]),
    ),
  });
  const idem = await idemLimiter.acquire({
    orgId: idempotentOrg,
    channel: "worker",
    scope: "ar_f1_load",
    ttlMs: 5_000,
  });
  let idempotentRelease = false;
  if (idem.ok) {
    await idem.lease.release();
    await idem.lease.release();
    const again = await idemLimiter.acquire({
      orgId: idempotentOrg,
      channel: "worker",
      scope: "ar_f1_load",
      ttlMs: 5_000,
    });
    idempotentRelease = again.ok;
    if (again.ok) await again.lease.release();
  }

  return {
    orgs,
    tasks: tasks.length,
    allowed,
    denied,
    allowedByOrg,
    deniedByOrg,
    denialReasons,
    acquireLatency: summarize(latencies),
    crashRecoveryAfterTtl,
    idempotentRelease,
  };
}

async function cleanupWorkflowRows(db: Database, prefix: string): Promise<number> {
  await db.execute(
    sql`delete from workflow_run_events where run_id in (select id from workflow_runs where org_id like ${`${prefix}%`})`,
  );
  await db.execute(sql`delete from workflow_runs where org_id like ${`${prefix}%`}`);
  await db.execute(sql`delete from workflow_documents where org_id like ${`${prefix}%`}`);
  await db.execute(sql`delete from workflows where org_id like ${`${prefix}%`}`);
  const remaining = await db.execute(
    sql`select count(*)::int as count from workflow_runs where org_id like ${`${prefix}%`}`,
  );
  const rows = remaining as unknown as Array<{ count?: number }>;
  return Number(rows[0]?.count ?? 0);
}

export async function runArF1LoadHarness(options: ArF1LoadOptions): Promise<ArF1LoadResult> {
  const runId = options.runId ?? `ar-f1-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new ValidationError("DATABASE_URL", "is required for the AR-F1 load harness");
  }
  if (!process.env.REDIS_URL) {
    throw new ValidationError("REDIS_URL", "is required for the AR-F1 load harness");
  }
  const limiterTasksPerOrg = Math.max(1, options.limiterTasksPerOrg ?? 40);
  const limiterHoldMs = Math.max(0, options.limiterHoldMs ?? 15);
  const workflowPrefix = `ar-f1-load-${runId}-`;
  const heavyOrg = `${workflowPrefix}heavy`;
  const lightOrgs = Array.from(
    { length: Math.max(1, options.lightOrgs) },
    (_, index) => `${workflowPrefix}light-${index + 1}`,
  );

  const db = createDatabase(databaseUrl, 10);
  const redis = createRedisLimiterClient();
  const store = createWorkflowPostgresStore(db);
  const limiterRedisClient = redis;

  const limiterPrefix = `ar-f1-load:${runId}`;
  const workflowLimiterPrefix = `ar-f1-load:${runId}:workflow`;
  const limiterHeavyOrg = `${runId}-limiter-heavy`;
  const limiterLightOrgs = lightOrgs.map((_, index) => `${runId}-limiter-light-${index + 1}`);
  async function cleanupRedis(): Promise<number> {
    const scopes: Array<{
      prefix: string;
      orgId: string;
      agentType?: string;
      channel: string;
      provider?: string;
    }> = [
      ...[limiterHeavyOrg, ...limiterLightOrgs].map((orgId) => ({
        prefix: limiterPrefix,
        orgId,
        agentType: "analyst",
        channel: "worker",
        provider: "openai",
      })),
      {
        prefix: limiterPrefix,
        orgId: `${runId}-limiter-heavy-crash`,
        channel: "worker",
      },
      {
        prefix: limiterPrefix,
        orgId: `${runId}-limiter-heavy-release`,
        channel: "worker",
      },
      ...[heavyOrg, ...lightOrgs].map((orgId) => ({
        prefix: workflowLimiterPrefix,
        orgId,
        channel: "workflow",
      })),
    ];
    let deleted = 0;
    for (const scope of scopes) {
      deleted += await redis.del(
        runtimeLimiterKeys({
          prefix: scope.prefix,
          orgId: scope.orgId,
          ...(scope.agentType ? { agentType: scope.agentType } : {}),
          channel: scope.channel,
          ...(scope.provider ? { provider: scope.provider } : {}),
        }),
      );
    }
    return deleted;
  }

  try {
    // 1. Limiter-only load against shared Redis, with its own tenant ids.
    const limiter = await runLimiterLoad({
      runId,
      heavyOrg: limiterHeavyOrg,
      lightOrgIds: limiterLightOrgs,
      tasksPerOrg: limiterTasksPerOrg,
      concurrency: options.limiterConcurrency ?? 32,
      holdMs: limiterHoldMs,
      redis: limiterRedisClient,
    });

    // 2. Real workflow sweep against shared Postgres.
    // One wall clock for the workflow rows and the workflow limiter; no synthetic-date/real-clock mix.
    const T0 = new Date();
    let harnessNow = T0;
    const sweepPolicies = new Map<string, { ratePerMinute: number; concurrency: number }>([
      [heavyOrg, { ratePerMinute: 6, concurrency: 2 }],
      ...lightOrgs.map(
        (orgId) =>
          [orgId, { ratePerMinute: 120, concurrency: 4 }] as [
            string,
            { ratePerMinute: number; concurrency: number },
          ],
      ),
    ]);
    const sweepLimiter = createTenantRuntimeLimiter({
      redis: limiterRedisClient,
      clock: () => harnessNow.getTime(),
      prefix: `ar-f1-load:${runId}:workflow`,
      resolveLimits: resolverFromTiers(sweepPolicies),
    });
    const service = createWorkflowService({
      store,
      ports: {
        notify: async () => ({ deliveryId: "ar-f1-load" }),
        audienceMemberships: async () => [],
      },
      now: () => harnessNow,
      runtime: sweepLimiter,
    });
    const workflowIds = new Map<string, string>();
    for (const orgId of [heavyOrg, ...lightOrgs]) {
      const draft = await service.createWorkflow(orgId, ACTOR, WAITING_DOCUMENT);
      if (!draft.ok)
        throw new DomainError(
          `workflow draft failed for ${orgId}: ${JSON.stringify(draft.issues)}`,
          "LOAD_HARNESS_WORKFLOW_FAILED",
          500,
          { orgId, issues: draft.issues },
        );
      const live = await service.publishWorkflow(orgId, ACTOR, draft.value.id);
      if (!live.ok)
        throw new DomainError(
          `workflow publish failed for ${orgId}: ${live.error}`,
          "LOAD_HARNESS_WORKFLOW_FAILED",
          500,
          { orgId, error: live.error },
        );
      workflowIds.set(orgId, draft.value.id);
    }
    const runIds: Array<{ orgId: string; id: string }> = [];
    for (const orgId of [heavyOrg, ...lightOrgs]) {
      const count = orgId === heavyOrg ? options.heavyRuns : options.lightRunsPerOrg;
      for (let index = 0; index < count; index += 1) {
        const started = await startByName(service, orgId, ACTOR, {
          name: WAITING_DOCUMENT.name,
          workflowId: workflowIds.get(orgId) ?? "",
        });
        if (!started.ok)
          throw new DomainError(
            `run start failed for ${orgId}: ${started.error}`,
            "LOAD_HARNESS_RUN_FAILED",
            500,
            { orgId, error: started.error },
          );
        runIds.push({ orgId, id: started.value.run.id });
      }
    }
    // Move all runs to a tightly-staggered due window just before the sweep clock.
    const sweepAt = new Date(T0.getTime() + 2 * 3_600_000);
    let offset = 1;
    for (const entry of runIds) {
      const row = await store.getRun(entry.orgId, entry.id);
      if (!row) continue;
      const dueAt = new Date(sweepAt.getTime() - offset * 5);
      offset += 1;
      await store.saveRun({ ...row, status: "waiting", nextStepAt: dueAt });
    }
    harnessNow = sweepAt;
    const backlogBefore: ArF1LoadResult["workflow"]["backlogBefore"] = {};
    let queueWaiting = 0;
    let queueDue = 0;
    for (const orgId of [heavyOrg, ...lightOrgs]) {
      const backlog = await store.backlog(orgId, sweepAt);
      backlogBefore[orgId] = {
        waiting: backlog.waiting,
        due: backlog.due,
        oldestWaitingAt: backlog.oldestWaitingAt?.toISOString() ?? null,
      };
      queueWaiting += backlog.waiting;
      queueDue += backlog.due;
    }
    const oldestDueRows = (await db.execute(sql`
      select min(next_step_at)::text as oldest
      from workflow_runs
      where org_id like ${`${workflowPrefix}%`}
        and status = 'waiting'
        and next_step_at is not null
        and next_step_at <= ${sweepAt.toISOString()}
    `)) as unknown as Array<{ oldest?: string | null }>;
    const oldestDue = oldestDueRows[0]?.oldest ? new Date(oldestDueRows[0].oldest) : null;
    const oldestDueAgeSeconds = oldestDue
      ? Math.max(0, (sweepAt.getTime() - oldestDue.getTime()) / 1000)
      : 0;
    const metricsBefore = await renderMetrics();
    const sweepStarted = performance.now();
    const sweepResult = await service.resumeDue(500, 8);
    const sweepMs = Number((performance.now() - sweepStarted).toFixed(2));
    const metrics = await renderMetrics();
    const claimedByOrg: Record<string, number> = {};
    for (const orgId of [heavyOrg, ...lightOrgs]) {
      claimedByOrg[orgId] =
        metricValue(metrics, "noname_workflow_resume_claims_total", `org="${orgId}"`) -
        metricValue(metricsBefore, "noname_workflow_resume_claims_total", `org="${orgId}"`);
    }
    const backlogAfter: ArF1LoadResult["workflow"]["backlogAfter"] = {};
    for (const orgId of [heavyOrg, ...lightOrgs]) {
      const backlog = await store.backlog(orgId, harnessNow);
      backlogAfter[orgId] = {
        waiting: backlog.waiting,
        due: backlog.due,
        oldestWaitingAt: backlog.oldestWaitingAt?.toISOString() ?? null,
      };
    }
    const advancedRows = (await db.execute(sql`
      select org_id, count(*) filter (where status = 'done')::int as done
      from workflow_runs
      where org_id like ${`${workflowPrefix}%`}
      group by org_id
    `)) as unknown as Array<{ org_id?: string; done?: number }>;
    const advancedByOrg: Record<string, number> = {};
    for (const oracle of [heavyOrg, ...lightOrgs]) advancedByOrg[oracle] = 0;
    for (const row of advancedRows) {
      if (row.org_id) advancedByOrg[row.org_id] = Number(row.done ?? 0);
    }
    const advanceP50 = histogramQuantile(
      metrics,
      "noname_workflow_resume_advance_seconds",
      'outcome="resumed"',
      0.5,
      metricsBefore,
    );
    const advanceP95 = histogramQuantile(
      metrics,
      "noname_workflow_resume_advance_seconds",
      'outcome="resumed"',
      0.95,
      metricsBefore,
    );

    // 3. ClickHouse round-trip (connectivity + a bounded query; no analytics/evidence rows written).
    const chStarted = performance.now();
    const clickhouse = createClient({
      url: process.env.CLICKHOUSE_URL || "http://localhost:8123",
      username: process.env.CLICKHOUSE_USER || "noname",
      password: process.env.CLICKHOUSE_PASSWORD || "noname_dev",
      database: process.env.CLICKHOUSE_DB || "app",
      request_timeout: 10_000,
      tracer: clickHouseTracer(),
    });
    let clickhouseOk = false;
    try {
      const result = await clickhouse.query({ query: "SELECT 1 AS ok", format: "JSONEachRow" });
      const rows = (await result.json()) as Array<{ ok?: number }>;
      clickhouseOk = Number(rows[0]?.ok) === 1;
    } finally {
      await clickhouse.close();
    }
    const clickhouseMs = Number((performance.now() - chStarted).toFixed(2));

    const remaining = await cleanupWorkflowRows(db, workflowPrefix);
    const redisKeysDeleted = await cleanupRedis();

    return {
      runId,
      limiter,
      workflow: {
        heavyOrg,
        lightOrgs,
        totalRuns: runIds.length,
        claimedByOrg,
        advancedByOrg,
        resumed: sweepResult.resumed,
        failed: sweepResult.failed,
        sweepMs,
        advanceLatency: {
          p50Ms: Number(advanceP50.toFixed(4)),
          p95Ms: Number(advanceP95.toFixed(4)),
          samples: sweepResult.resumed,
        },
        backlogBefore,
        backlogAfter,
      },
      workflowQueue: {
        waiting: queueWaiting,
        due: queueDue,
        oldestDueAgeSeconds: Number(oldestDueAgeSeconds.toFixed(3)),
      },
      clickhouse: { ok: clickhouseOk, latencyMs: clickhouseMs },
      cleanup: { workflowRowsRemaining: remaining, redisKeysDeleted },
    };
  } finally {
    // Always remove synthetic rows, even when a phase failed.
    try {
      await cleanupWorkflowRows(db, workflowPrefix);
      await cleanupRedis();
    } catch (cause) {
      // The original failure is the useful one; the explicit cleanup check requires a rerun.
      noteSwallowed("load-harness.cleanup", cause);
    }
    await redis.close();
    const client = (db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
    await client?.end?.();
  }
}
