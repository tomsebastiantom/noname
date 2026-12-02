import type { Hono } from "hono";
import { getClickHouseReadiness } from "../domains/analytics/adapters/clickhouse";
import { isDraining } from "../platform/lifecycle";
import { recordDatabaseProbe, registry, renderMetrics } from "../platform/metrics";
import type { ObservabilityInput } from "../platform/observability";
import { buildReadiness } from "../platform/observability";
import { getRedisFanoutStatus } from "../platform/redis-fanout-status";

/**
 * Mounts `/ready` and `/metrics`. Extracted from `bootstrap.ts` (SRV-C-01): the block needs a database probe and the observability readers, all of which are
 * parameters, so it does not have to live in the file that composes thirty domains.
 *
 * The probe is set once composition knows the pool, so it arrives as a mutable slot the caller assigns rather than a value.
 */
export type DatabaseProbe = { current: () => Promise<boolean> };

export function createDatabaseProbe(): DatabaseProbe {
  return { current: async () => false };
}

export function mountHealthRoutes(
  app: Hono,
  options: { probe: DatabaseProbe; startedAt: number },
): void {
  const { probe, startedAt } = options;

  function observabilityInput(databaseOk: boolean): ObservabilityInput {
    const { degraded, subsystems } = getRedisFanoutStatus();
    const ch = getClickHouseReadiness();
    return {
      draining: isDraining(),
      databaseOk,
      redis: { degraded, subsystems },
      analytics: { ready: ch.ready, attempts: ch.attempts, lastError: ch.lastError },
      startedAt,
      now: Date.now(),
    };
  }

  /** Readiness — what an orchestrator may act on. Unlike `/health`, this can fail. */
  app.get("/ready", async (c) => {
    const databaseOk = await probe.current();
    // The gauge reads this rather than probing again, so a scrape stays cheap.
    recordDatabaseProbe(databaseOk);
    const payload = buildReadiness(observabilityInput(databaseOk));
    return c.json(payload, payload.ready ? 200 : 503);
  });

  /** Prometheus scrape target, published through prom-client (see `shared/metrics.ts`). */
  app.get("/metrics", async (c) => {
    // Deliberately does not probe the database: a scrape must be cheap and must not fail because
    // Postgres blipped. `noname_ready` reflects the most recent readiness probe instead.
    return c.text(await renderMetrics(), 200, {
      "Content-Type": registry.contentType,
    });
  });
}
