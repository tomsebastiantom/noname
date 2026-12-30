import { Hono } from "hono";
import type { UserIdentityResolver } from "../../../kernel/auth/user-identity";
import { createZitadelIdentityResolver } from "../../../kernel/auth/zitadel/user-directory";
import type { CursorCodec } from "../../../kernel/http/pagination";
import { noteSwallowed, noteSwallowedUnreachable } from "../../../platform/swallowed";
import type { AnalyticsService } from "../ports";
import type { SpanStore } from "../../../platform/tracing/observability-spans";
import { createReplayRetentionStore, type ReplayRetentionStore } from "../replay-retention-store";
import type { ReplayBlobStorage } from "../replay-storage";
import { describeReplayStorage, replayStorageUnavailableMessage } from "../replay-storage";
import type { AnalyticsRouteDeps } from "./routes/deps";
import { registerAnalyticsIngestRoutes } from "./routes/ingest";
import { registerAnalyticsPeopleRoutes } from "./routes/people";
import { registerAnalyticsQueryRoutes } from "./routes/query";
import { registerAnalyticsReplayRoutes } from "./routes/replay";
import { registerAnalyticsTracesRoutes } from "./routes/traces";

export interface AnalyticsReplayCollaborators {
  retention?: ReplayRetentionStore;
  identity?: UserIdentityResolver;
  now?: () => Date;
}

export function createAnalyticsRoutes(
  service: AnalyticsService,
  replayStorage: ReplayBlobStorage | null,
  getAudiencePerformance: AnalyticsRouteDeps["getAudiencePerformance"],
  replay: AnalyticsReplayCollaborators = {},
  options: { cursorCodec?: CursorCodec; spanStore?: SpanStore } = {},
) {
  const routes = new Hono();
  const deps: AnalyticsRouteDeps = {
    service,
    replayStorage,
    getAudiencePerformance,
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
    ...(options.spanStore ? { spanStore: options.spanStore } : {}),
    replay: {
      retention: replay.retention ?? createReplayRetentionStore(replayStorage),
      identity: replay.identity ?? createZitadelIdentityResolver(),
      now: replay.now,
    },
  };

  /**
   * The boot message, from the composition root rather than `bootstrap.ts` (which this lane does not own).
   *
   * One port, named once: the same `R2_ENDPOINT` the S3 port contract fixes. It is a warning, not a refusal — analytics is a
   * sink and must never gate boot — but a silent object store is what made every replay chunk read return `null` and every
   * player render nothing, with no line saying why.
   */
  if (replayStorage) {
    // `probe` is optional diagnostics: an adapter that cannot probe simply has nothing to report, and must not break the routes.
    void replayStorage
      .probe?.()
      .then((reachable) => {
        if (!reachable) {
          console.warn(
            `[analytics] ${replayStorageUnavailableMessage(describeReplayStorage(replayStorage).endpoint)}`,
          );
        }
      })
      .catch((cause) => {
        // Diagnostics must not break boot, but a failed probe is still signal — put it on the swallowed-event record.
        // A store that has not answered yet is one line, not a signed-request stack trace.
        if (!noteSwallowedUnreachable("analytics.replay-storage-probe", cause)) {
          noteSwallowed("analytics.replay-storage-probe", cause);
        }
      });
  } else {
    console.warn(
      "[analytics] replay storage is not configured (R2_BUCKET / R2_ENDPOINT): session replay chunks cannot be stored or played.",
    );
  }

  registerAnalyticsIngestRoutes(routes, deps);
  registerAnalyticsQueryRoutes(routes, deps);
  registerAnalyticsPeopleRoutes(routes, deps);
  registerAnalyticsReplayRoutes(routes, deps);
  registerAnalyticsTracesRoutes(routes);

  return routes;
}
