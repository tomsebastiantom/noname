import { describe, expect, it } from "vitest";
import { histogramQuantile, runArF1LoadHarness } from "./testing/load-harness";

const infraReady = Boolean(
  process.env.DATABASE_URL && process.env.REDIS_URL && process.env.CLICKHOUSE_URL,
);

describe.skipIf(!infraReady)("AR-F1 multi-tenant load harness smoke", () => {
  it("runs bounded synthetic tenants through shared Redis, Postgres and ClickHouse, then cleans up", async () => {
    const result = await runArF1LoadHarness({
      heavyRuns: 12,
      lightOrgs: 2,
      lightRunsPerOrg: 4,
      limiterTasksPerOrg: 12,
      limiterConcurrency: 8,
      limiterHoldMs: 5,
    });

    // Redis limiter: the heavy tenant is capped, light tenants make progress, and no overload
    // is silently admitted; lease cleanup/idempotency are observed directly.
    expect(result.limiter.tasks).toBe(36);
    expect(result.limiter.allowed + result.limiter.denied).toBe(36);
    expect(result.limiter.denied).toBeGreaterThan(0);
    expect(result.limiter.crashRecoveryAfterTtl).toBe(true);
    expect(result.limiter.idempotentRelease).toBe(true);
    expect(result.limiter.acquireLatency.p95Ms).toBeGreaterThanOrEqual(0);
    const heavyLimiterAllowed = result.limiter.allowedByOrg[`${result.runId}-limiter-heavy`] ?? 0;
    expect(heavyLimiterAllowed).toBeLessThanOrEqual(12);

    // Postgres sweep: every light tenant has claimed runs while the heavy tenant's excess is
    // denied and released, and the synthetic rows are removed.
    expect(result.workflow.totalRuns).toBe(20);
    expect(result.workflow.resumed).toBeGreaterThan(0);
    for (const orgId of result.workflow.lightOrgs) {
      expect(result.workflow.claimedByOrg[orgId] ?? 0).toBeGreaterThan(0);
    }
    expect((result.workflow.claimedByOrg[result.workflow.heavyOrg] ?? 0) > 0).toBe(true);
    expect(result.workflow.advancedByOrg[result.workflow.heavyOrg] ?? 0).toBeGreaterThan(0);
    expect(
      Object.values(result.workflow.advancedByOrg).reduce((total, count) => total + count, 0),
    ).toBe(result.workflow.resumed);
    expect(result.workflow.backlogAfter[result.workflow.heavyOrg]?.waiting ?? 0).toBeGreaterThan(0);
    expect(result.cleanup.workflowRowsRemaining).toBe(0);
    expect(result.cleanup.redisKeysDeleted).toBeGreaterThan(0);

    // Due-queue depth/oldest age from the real Postgres backlog + ClickHouse connectivity.
    expect(result.workflowQueue.due).toBe(20);
    expect(result.workflowQueue.waiting).toBe(20);
    expect(result.workflowQueue.oldestDueAgeSeconds).toBeGreaterThanOrEqual(0);
    expect(result.clickhouse.ok).toBe(true);

    // The histogram parse helper used for the sweep's advance-latency report.
    const body = [
      'noname_workflow_resume_advance_seconds_bucket{outcome="resumed",le="0.005"} 5',
      'noname_workflow_resume_advance_seconds_bucket{outcome="resumed",le="0.01"} 10',
      'noname_workflow_resume_advance_seconds_bucket{outcome="resumed",le="+Inf"} 10',
    ].join("\n");
    expect(
      histogramQuantile(body, "noname_workflow_resume_advance_seconds", 'outcome="resumed"', 0.5),
    ).toBeGreaterThanOrEqual(0);
  }, 120_000);
});
