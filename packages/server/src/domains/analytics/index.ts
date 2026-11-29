import { createAnalyticsRoutes } from "./api";
import { registerAnalyticsListeners } from "./listeners";
import type { AnalyticsStorage } from "./ports";
import type { getAnalyticsQueue } from "./queue";
import type { ReplayBlobStorage } from "./replay-storage";
import type { AnalyticsRouteDeps } from "./routes/deps";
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
  getAudiencePerformance: AnalyticsRouteDeps["getAudiencePerformance"];
}) {
  const { storage, replayStorage, queue } = deps;
  const service = createAnalyticsService(storage, queue);
  const routes = createAnalyticsRoutes(service, replayStorage, deps.getAudiencePerformance);
  const worker = startAnalyticsWorker(storage);

  registerAnalyticsListeners(service);

  return { storage, service, routes, worker };
}
