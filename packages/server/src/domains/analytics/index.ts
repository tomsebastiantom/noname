import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import { registerReadinessProbe } from "../../platform/readiness";
import type { SpanStore } from "../../platform/tracing/observability-spans";
import { getClickHouseReadiness } from "./adapters/clickhouse";
import { createAnalyticsRoutes } from "./http/api";
import { registerAnalyticsListeners } from "./listeners";
import type { AnalyticsStorage, AudiencePerformanceLookup } from "./ports";
import type { getAnalyticsQueue } from "./queue";
import type { ReplayBlobStorage } from "./replay-storage";
import { createAnalyticsService } from "./service";
import { startAnalyticsWorker } from "./worker";

/**
 * The analytics domain (ClickHouse sink). Its adapters are built by the composition root
 * (`bootstrap.ts`), which also kicks off the schema ensure at boot.
 */
export async function createAnalyticsDomain(deps: {
  storage: AnalyticsStorage;
  replayStorage: ReplayBlobStorage | null;
  queue: ReturnType<typeof getAnalyticsQueue>;
  getAudiencePerformance: AudiencePerformanceLookup;
  spanStore: SpanStore;
  workerErrorSink?: ErrorObservationSink | null;
}) {
  const { storage, replayStorage, queue } = deps;
  const service = createAnalyticsService(storage, queue);
  const routes = createAnalyticsRoutes(
    service,
    replayStorage,
    deps.getAudiencePerformance,
    {},
    {
      spanStore: deps.spanStore,
    },
  );
  const worker = startAnalyticsWorker(storage, deps.workerErrorSink ?? null);

  registerAnalyticsListeners(service);

  // The domain that owns the client reports its readiness; `shared` only reads it (SRV-C-07).
  registerReadinessProbe("clickhouse", getClickHouseReadiness);

  return { storage, service, routes, worker };
}
