import { createIdentity } from "./core/identity";
import { setDebug } from "./core/logger";
import { isBot, trackingForbidden } from "./core/privacy";
import { resolveReplayPrivacyPolicy } from "./core/replay-policy";
import { getOrCreateSession, touchSession } from "./core/session";
import {
  disabledBrowserSDK,
  noopAnalytics,
  noopErrors,
  noopFlags,
  noopPerformance,
  noopReplay,
} from "./disabled";
import { createAnalyticsModule } from "./modules/analytics";
import { createErrorsModule } from "./modules/errors";
import { createFlagsModule } from "./modules/flags";
import { createPerformanceModule } from "./modules/performance";
import { createReplayModule } from "./modules/replay";
import { createTraceModule } from "./modules/trace";
import type {
  AnalyticsAttributionContext,
  BrowserSDK,
  BrowserSDKOptions,
  ObservabilityUser,
  PerformanceModule,
} from "./types";

const DEFAULT_ANALYTICS_ENDPOINT = "/api/analytics/track";
const DEFAULT_ERRORS_ENDPOINT = "/api/analytics/error";
const DEFAULT_FLAGS_ENDPOINT = "/api/flags/evaluate";
const DEFAULT_REPLAY_ENDPOINT = "/api/analytics/replay";
const DEFAULT_SPANS_ENDPOINT = "/api/analytics/spans";

export async function init(options: BrowserSDKOptions): Promise<BrowserSDK> {
  if (typeof window === "undefined") {
    throw new Error("browser-sdk: init() can only be called in a browser environment");
  }

  setDebug(options.debug ?? false);

  // Opt-out is a normal outcome, not an error: the caller gets a disabled SDK it can hold without a try/catch.
  // GPC and DNT are consulted separately, so a caller can honour one without the other (BSDK-02).
  if (isBot() || trackingForbidden(options.privacy)) {
    return disabledBrowserSDK();
  }

  const session = getOrCreateSession();

  let analyticsContext: AnalyticsAttributionContext = {
    schemaId: null,
    variantId: null,
    audienceKey: null,
    audienceDefinitionVersion: null,
    bindingId: null,
    bindingVersion: null,
    decisionId: null,
    pageKey: null,
    locale: null,
    preview: false,
  };
  const identity = createIdentity(session.id);

  const getAnalyticsContext = () => ({
    sessionId: identity.getSessionId(),
    ...analyticsContext,
  });

  const getHeaders = options.getHeaders ?? (() => ({}));
  // The SDK's own transport requests must be invisible to its resource observer; otherwise an analytics POST
  // creates a resource entry, which emits another event and another POST. Include every configured telemetry
  // endpoint, not only the defaults.
  const telemetryEndpoints = [
    options.analytics?.endpoint ?? DEFAULT_ANALYTICS_ENDPOINT,
    options.errors?.endpoint ?? DEFAULT_ERRORS_ENDPOINT,
    options.trace?.endpoint ?? DEFAULT_SPANS_ENDPOINT,
    options.flags?.endpoint ?? DEFAULT_FLAGS_ENDPOINT,
    options.replay?.endpoint ?? DEFAULT_REPLAY_ENDPOINT,
  ];

  const trace = createTraceModule({
    enabled: options.trace?.enabled ?? true,
    propagateFetch: options.trace?.propagateFetch ?? true,
    exportSpans: options.trace?.exportSpans ?? true,
    sampleRate: options.trace?.sampleRate,
    endpoint: options.trace?.endpoint ?? DEFAULT_SPANS_ENDPOINT,
    getHeaders,
    getSessionId: () => identity.getSessionId(),
    getPageKey: () => analyticsContext.pageKey,
    ignoreUrls: telemetryEndpoints,
    batchSize: options.trace?.batchSize,
    flushIntervalMs: options.trace?.flushIntervalMs,
  });
  trace.setPageKey(analyticsContext.pageKey);

  // Each leaf switches its own subsystem (BSDK-02). Before this, the SDK accepted the options and always constructed the real
  // module, so "disable telemetry" was a lie for everything except tracing.
  const analytics =
    options.analytics?.enabled === false
      ? noopAnalytics
      : createAnalyticsModule(
          options.analytics?.endpoint ?? DEFAULT_ANALYTICS_ENDPOINT,
          getAnalyticsContext,
          getHeaders,
          () => identity.getUser(),
          () => trace.getContext(),
          options.analytics?.batchSize,
          options.analytics?.flushIntervalMs,
        );

  const errors =
    options.errors?.enabled === false
      ? noopErrors
      : createErrorsModule(
          options.errors?.endpoint ?? DEFAULT_ERRORS_ENDPOINT,
          () => identity.getSessionId(),
          () => trace.getContext(),
          getHeaders,
          options.errors?.dedupWindowMs,
          options.errors?.captureConsoleError ?? true,
          options.errors?.breadcrumbsEnabled ?? true,
        );

  const performance: PerformanceModule & { dispose: () => void } =
    options.performance?.enabled === false
      ? { ...noopPerformance, dispose: () => undefined }
      : createPerformanceModule(
          (eventType, meta) => analytics.track(eventType, meta),
          options.performance?.captureWebVitals ?? true,
          options.performance?.captureNavigationTiming ?? true,
          options.performance?.captureResourceTiming ?? true,
          telemetryEndpoints,
        );

  const flags =
    options.flags?.enabled === false
      ? noopFlags
      : createFlagsModule(
          options.flags?.endpoint ?? DEFAULT_FLAGS_ENDPOINT,
          () => ({
            subject: { kind: "session" as const, key: identity.getSessionId() },
            schemaId: analyticsContext.schemaId,
            variantId: analyticsContext.variantId,
            contextProperties: Object.fromEntries(
              Object.entries({
                pageKey: analyticsContext.pageKey,
                locale: analyticsContext.locale,
              }).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
            ),
          }),
          getHeaders,
        );

  // Replay is the one subsystem with a side effect at construction (the recorder starts), so it must short-circuit *before*
  // the await rather than be swapped afterwards.
  const replayPolicy = resolveReplayPrivacyPolicy(options.replay, options.privacy);
  const replay = !replayPolicy.enabled
    ? noopReplay
    : await createReplayModule(
        options.replay?.endpoint ?? DEFAULT_REPLAY_ENDPOINT,
        () => identity.getSessionId(),
        replayPolicy.sampleRate,
        replayPolicy.maskAllInputs,
        replayPolicy.maxDurationMs,
        getHeaders,
      );

  const sdk: BrowserSDK = {
    enabled: true,
    analytics: {
      track: analytics.track.bind(analytics),
      pageView: analytics.pageView.bind(analytics),
      identify(id: string) {
        identity.identify(id);
      },
      setContext(context) {
        analyticsContext = {
          schemaId: context.schemaId,
          variantId: context.variantId,
          audienceKey: context.audienceKey,
          audienceDefinitionVersion: context.audienceDefinitionVersion,
          bindingId: context.bindingId,
          bindingVersion: context.bindingVersion,
          decisionId: context.decisionId,
          pageKey: context.pageKey,
          locale: context.locale,
          // Explicit false on a normal page, so a client-side navigation out of a preview drops the tag.
          preview: context.preview ?? false,
        };
        trace.setPageKey(analyticsContext.pageKey);
      },
      flush: analytics.flush.bind(analytics),
    },
    errors: {
      capture: errors.capture.bind(errors),
      breadcrumb: errors.breadcrumb.bind(errors),
      setUser: errors.setUser.bind(errors),
    },
    trace: {
      runAction: trace.runAction.bind(trace),
      runBackground: trace.runBackground.bind(trace),
      getTraceHeaders: trace.getTraceHeaders.bind(trace),
      getContext: trace.getContext.bind(trace),
      setPageKey: trace.setPageKey.bind(trace),
      flush: trace.flush.bind(trace),
    },
    performance: {
      report: performance.report.bind(performance),
      reportNavigation: performance.reportNavigation.bind(performance),
    },
    flags: {
      get: flags.get.bind(flags),
      getAll: flags.getAll.bind(flags),
      seed: flags.seed.bind(flags),
      onUpdate: flags.onUpdate.bind(flags),
      onAnyUpdate: flags.onAnyUpdate.bind(flags),
      evaluate: flags.evaluate.bind(flags),
      isReady: flags.isReady.bind(flags),
      getStatus: flags.getStatus.bind(flags),
      getLastError: flags.getLastError.bind(flags),
    },
    replay: {
      start: replay.start.bind(replay),
      stop: replay.stop.bind(replay),
      mask: replay.mask.bind(replay),
      unmask: replay.unmask.bind(replay),
      getSessionId: replay.getSessionId.bind(replay),
    },
    setUser(user: ObservabilityUser) {
      if (identity.getUser()?.id === user.id) return;
      const first = identity.setUser(user);
      errors.setUser(user);
      if (first) analytics.track("user_identified");
    },
    clearUser() {
      identity.clearUser();
      errors.setUser(null);
    },
    destroy() {
      // Undo what the SDK patched, held or subscribed: the fetch wrapper, every unload hook, the account, queued spans.
      trace.dispose();
      analytics.dispose();
      errors.dispose();
      replay.dispose();
      performance.dispose();
      identity.clearUser();
      errors.setUser(null);
    },
  };

  return sdk;
}

/**
 * The browser session id `init()` will use, without starting the SDK.
 *
 * The page loader sends this id with its first schema request so the edge evaluates session-scoped
 * experiences/flags for the same session telemetry attributes to. Reading it must stay cheap: `init()`
 * resolves the host, imports the replay recorder (rrweb) and starts the recorder before it settles, and
 * the page must not wait for that. The id is the same `getOrCreateSession()` record `init()` adopts.
 * Privacy opt-outs and bots stay unidentified — `init()` hands them a disabled SDK for the same signals.
 */
export function getBrowserSessionId(): string | null {
  if (typeof window === "undefined") return null;
  if (isBot() || trackingForbidden()) return null;
  const session = getOrCreateSession();
  // Reading the id is activity. Refresh the same record init() will read: a read just inside the 30-minute
  // idle boundary must not be followed by init() seeing an expired session and minting a fresh id, which would
  // put one session in the schema header and another in telemetry.
  touchSession(session);
  return session.id;
}

export type {
  AnalyticsAttributionContext,
  BrowserSDK,
  BrowserSDKOptions,
  FlagEvaluationClientContext,
} from "./types";
export {
  REPLAY_ALWAYS_MASKED_INPUTS,
  REPLAY_BLOCK_CLASS,
  REPLAY_DEFAULTS,
  REPLAY_IGNORE_CLASS,
  REPLAY_MASK_INPUT_OPTIONS,
  REPLAY_MASK_TEXT_CLASS,
  type ReplayPrivacyPolicy,
  type ReplayPrivacySignals,
  type ReplayZeroSamplingReason,
  resolveReplayMaskInputOptions,
  resolveReplayPrivacyPolicy,
} from "./core/replay-policy";
