import type { Hono } from "hono";
import { createReplayRetentionStore } from "../domains/analytics/replay-retention-store";
import type { ReplayBlobStorage } from "../domains/analytics/replay-storage";
import { createObservabilityReadDomain } from "../domains/observability";
import { createClickHouseObservabilityReadStore } from "../domains/observability/adapters/clickhouse-read";
import { createZitadelIdentityResolver } from "../kernel/auth/zitadel/user-directory";

/**
 * Mount the Sessions/Requests read model under `/api/observability`.
 *
 * Composition lives here so `bootstrap.ts` stays inside its shrinking line ceiling: the ClickHouse
 * read adapter, the server-side identity resolver and the tenant's replay retention store are
 * collaborators, never new domain logic in the root.
 */
export function mountObservabilityReadRoutes(
  app: Hono,
  replayStorage: ReplayBlobStorage | null,
): void {
  const retention = createReplayRetentionStore(replayStorage);
  const observabilityRead = createObservabilityReadDomain({
    store: createClickHouseObservabilityReadStore(),
    identity: createZitadelIdentityResolver(),
    retention: (orgId) => retention.get(orgId),
  });
  app.route("/api/observability", observabilityRead.routes);
}
