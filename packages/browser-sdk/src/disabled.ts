import type {
  AnalyticsModule,
  BrowserSDK,
  ErrorsModule,
  FlagsModule,
  PerformanceModule,
  ReplayModule,
  TraceModule,
} from "./types";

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
const noopAnalytics: AnalyticsModule = {
  track: () => undefined,
  pageView: () => undefined,
  identify: () => undefined,
  setContext: () => undefined,
  flush: async () => undefined,
};

const noopErrors: ErrorsModule = {
  capture: () => undefined,
  breadcrumb: () => undefined,
  setUser: () => undefined,
};

const noopTrace: TraceModule = {
  startSpan: () => ({
    traceId: "",
    spanId: "",
    setAttribute: () => undefined,
    end: () => undefined,
  }),
  getTraceHeaders: () => ({ traceparent: "" }),
  flush: async () => undefined,
};

const noopPerformance: PerformanceModule = {
  report: () => undefined,
  reportNavigation: () => undefined,
};

const noopFlags: FlagsModule = {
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

const noopReplay: ReplayModule = {
  start: () => undefined,
  stop: () => undefined,
  mask: () => undefined,
  unmask: () => undefined,
  getSessionId: () => "",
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
