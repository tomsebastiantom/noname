import type { AnalyticsService, AudiencePerformanceLookup } from "../../ports";
import type { ReplayBlobStorage } from "../../replay-storage";

export interface AnalyticsRouteDeps {
  service: AnalyticsService;
  replayStorage: ReplayBlobStorage | null;
  getAudiencePerformance: AudiencePerformanceLookup;
}
