import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import type { CursorCodec } from "../../../../kernel/http/pagination";
import type { AnalyticsService, AudiencePerformanceLookup } from "../../ports";
import type { ReplayRetentionStore } from "../../replay-retention-store";
import type { ReplayBlobStorage } from "../../replay-storage";
import type { SpanStore } from "../../../../platform/tracing/observability-spans";

export interface AnalyticsRouteDeps {
  service: AnalyticsService;
  replayStorage: ReplayBlobStorage | null;
  getAudiencePerformance: AudiencePerformanceLookup;
  /** Test/deployment injection; production resolves the shared env codec lazily. */
  cursorCodec?: CursorCodec;
  /** Span read-model writer; tests inject a fake and production resolves the lazy ClickHouse store. */
  spanStore?: SpanStore;
  /**
   * Replay's identity + retention collaborators.
   *
   * Optional so the non-replay route tests do not have to build an object store and a ZITADEL directory to exercise a query
   * route; the composition root (`http/api.ts`) always supplies them, so the mounted routes never run on the defaults.
   */
  replay?: {
    retention: ReplayRetentionStore;
    identity: UserIdentityResolver;
    now?: () => Date;
  };
}
