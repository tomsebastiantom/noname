import type {
  AnalyticsModule,
  BrowserSDK,
  ErrorsModule,
  FlagsModule,
  PerformanceModule,
  ReplayModule,
  TraceModule,
} from "./types";

/** A module plus the teardown the SDK's `destroy()` calls. */
type Disposable<T> = T & { dispose: () => void };

/**
 * The SDK a visitor opted out of.
 *
 * Opt-out (DNT/GPC, or a bot) used to be modelled as a thrown exception, so every caller had to wrap `init()` in
 * a try/catch and could not tell "opted out" from "broken". A disabled SDK is the honest shape: `enabled` is
 * false and every method is a no-op.
 *
 * The modules are written out rather than proxied because a proxy returned `undefined` for value-returning calls
 * (`getAll`, `getTraceHeaders`), and callers legitimately spread those.
 */
export const noopAnalytics: Disposable<AnalyticsModule> = {
  track: () => undefined,
  pageView: () => undefined,
  identify: () => undefined,
  setContext: () => undefined,
  flush: async () => undefined,
  dispose: () => undefined,
};

export const noopErrors: Disposable<ErrorsModule> = {
  capture: () => undefined,
  breadcrumb: () => undefined,
  setUser: () => undefined,
  dispose: () => undefined,
};

export const noopTrace: Disposable<TraceModule> = {
  async runAction(_name, work) {
    return await work();
  },
  async runBackground(work) {
    return await work();
  },
  getTraceHeaders: () => ({}),
  getContext: () => ({ traceId: "", spanId: "" }),
  setPageKey: () => undefined,
  flush: async () => undefined,
  dispose: () => undefined,
};

export const noopPerformance: PerformanceModule = {
  report: () => undefined,
  reportNavigation: () => undefined,
};

export const noopFlags: FlagsModule = {
  get: () => undefined,
  getAll: () => ({}),
  seed: () => undefined,
  onUpdate: () => () => undefined,
  onAnyUpdate: () => () => undefined,
  evaluate: async () => undefined,
  isReady: () => true,
  getStatus: () => "disabled" as const,
  getLastError: () => null,
};

export const noopReplay: Disposable<ReplayModule> = {
  start: () => undefined,
  stop: () => undefined,
  mask: () => undefined,
  unmask: () => undefined,
  getSessionId: () => "",
  dispose: () => undefined,
};

export function disabledBrowserSDK(): BrowserSDK {
  return {
    enabled: false,
    analytics: noopAnalytics,
    errors: noopErrors,
    trace: noopTrace,
    performance: noopPerformance,
    flags: noopFlags,
    replay: noopReplay,
    setUser: () => undefined,
    clearUser: () => undefined,
    destroy: () => undefined,
  };
}
