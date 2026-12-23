import type { Hono } from "hono";
// Register the agent-eval metric families on the shared registry that /metrics serves.
// The CLI is a separate short-lived process, so without this the `noname_agent_eval_*`
// instruments would never be present in a scraped server/worker process.
import "../domains/agent-eval/metrics";
import {
  getClickHouseReadiness,
  getClickHouseSchemaStatus,
} from "../domains/analytics/adapters/clickhouse";
import {
  createZitadelReadinessProbe,
  type IdentityReadinessProbe,
} from "../kernel/auth/zitadel/issuer-readiness";
import { isDraining } from "../kernel/runtime/lifecycle";
import { recordDatabaseProbe, registry, renderMetrics } from "../kernel/runtime/metrics";
import { getRedisFanoutStatus } from "../kernel/runtime/redis-fanout-status";
import type { ObservabilityInput } from "../platform/observability";
import { buildReadiness } from "../platform/observability";
import { replicaRole } from "../platform/worker-runtime";
import { mountAdminStatusRoute } from "./admin-status";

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
  options: { probe: DatabaseProbe; startedAt: number; identityProbe?: IdentityReadinessProbe },
): void {
  const { probe, startedAt } = options;
  const identityProbe = options.identityProbe ?? createZitadelReadinessProbe();

  function observabilityInput(databaseOk: boolean, identityReady: boolean): ObservabilityInput {
    const { degraded, subsystems } = getRedisFanoutStatus();
    const ch = getClickHouseReadiness();
    return {
      draining: isDraining(),
      databaseOk,
      identityReady,
      redis: { degraded, subsystems },
      analytics: { ready: ch.ready, attempts: ch.attempts, lastError: ch.lastError },
      startedAt,
      now: Date.now(),
    };
  }

  /**
   * Liveness — always 200: neither a degraded fan-out nor an unreachable ClickHouse makes a replica unable to serve requests, and a probe that restarts it would
   * be wrong. They are reported for alerting, not acted on by the orchestrator.
   *
   * Moved here from `bootstrap.ts`: the payload reads the same two status sources `/ready` already needs, and `bootstrap` should not grow for it.
   */
  app.get("/health", (c) => {
    const { degraded, subsystems } = getRedisFanoutStatus();
    const ch = getClickHouseReadiness();
    const schema = getClickHouseSchemaStatus();
    return c.json({
      status: "ok",
      version: "0.0.1",
      redis: { degraded, subsystems },
      analytics: {
        ready: ch.ready,
        attempts: ch.attempts,
        lastError: ch.lastError,
        // The deploy step owns the schema; this says whether it has run (and at which head).
        schema,
      },
      // SRV-DO-12: what this replica is for, stated rather than inferred from which factories happened to start.
      role: replicaRole(),
    });
  });

  /** Readiness — what an orchestrator may act on. Unlike `/health`, this can fail. */
  app.get("/ready", async (c) => {
    const [databaseOk, identityReady] = await Promise.all([
      probe.current(),
      identityProbe().catch(() => false),
    ]);
    // The gauge reads this rather than probing again, so a scrape stays cheap.
    recordDatabaseProbe(databaseOk);
    const payload = buildReadiness(observabilityInput(databaseOk, identityReady));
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

  mountAdminStatusRoute(app, { probe });
}
