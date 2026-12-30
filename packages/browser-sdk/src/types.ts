export interface AnalyticsAttributionContext {
  schemaId: string | null;
  variantId: string | null;
  audienceKey: string | null;
  audienceDefinitionVersion: number | null;
  bindingId: string | null;
  bindingVersion: number | null;
  decisionId: string | null;
  pageKey: string | null;
  locale: string | null;
  /**
   * True while an admin is previewing an audience (RFC-PREVIEW-002). The tag is **advisory**: any
   * client can set it, so it may filter reports but must never authorize or bill.
   */
  preview?: boolean;
}

export interface BrowserAnalyticsEvent extends AnalyticsAttributionContext {
  eventType: string;
  sessionId: string;
  meta: Record<string, unknown>;
  timestamp: number;
}

/** Client-supplied rollout context is never authoritative; the server re-derives identity/audiences. */
export interface FlagEvaluationClientContext {
  subject?: { kind: "session"; key: string };
  schemaId?: string | null;
  variantId?: string | null;
  contextProperties?: Record<string, string | number | boolean>;
}

export interface ErrorReport {
  errorId: string;
  sessionId: string;
  traceId: string;
  spanId: string;
  timestamp: number;
  message: string;
  stack: string;
  type: "unhandled" | "unhandledrejection" | "console" | "manual";
  breadcrumbs: Array<{ message: string; data?: Record<string, unknown>; timestamp: number }>;
  url: string;
  userAgent: string;
  user?: { id: string; email?: string; name?: string };
  tags: Record<string, string>;
  count: number;
}

export type BrowserSpanKind = "page_load" | "action" | "fetch";
export type BrowserSpanStatus = "ok" | "error";
export type BrowserSpanAttributeKey =
  "action.name" | "page.key" | "http.method" | "http.status_code";

/** Finished browser span exported to `POST /api/analytics/spans` (strict safe shape). */
export interface BrowserSpanExport {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  sessionId: string;
  kind: BrowserSpanKind;
  /** Closed name vocabulary: exactly the kind. */
  name: BrowserSpanKind;
  startTimeMs: number;
  durationMs: number;
  status: BrowserSpanStatus;
  attributes?: Partial<Record<BrowserSpanAttributeKey, string>>;
}

export interface TraceContext {
  traceId: string;
  spanId: string;
}

export interface WebVitalMetric {
  name: "LCP" | "INP" | "CLS" | "TTFB" | "FCP";
  value: number;
  rating: "good" | "needs-improvement" | "poor";
  delta?: number;
}

export interface ObservabilityUser {
  id: string;
  email?: string;
  name?: string;
}

export interface AnalyticsModule {
  track(eventType: string, meta?: Record<string, unknown>): void;
  pageView(): void;
  identify(sessionId: string): void;
  setContext(context: AnalyticsAttributionContext): void;
  flush(): Promise<void>;
}

export interface ErrorsModule {
  capture(error: Error, context?: Record<string, unknown>): void;
  breadcrumb(message: string, data?: Record<string, unknown>): void;
  setUser(user: ObservabilityUser | null): void;
}

export interface TraceModule {
  /** Run one explicit user action in its own trace; fetches started while it is open are children. */
  runAction<T>(name: string, work: () => T | Promise<T>): Promise<T>;
  /** Mark work as background (polling/mount), so its fetches are not attributed to a user action. */
  runBackground<T>(work: () => T | Promise<T>): Promise<T>;
  /** W3C headers for a manual request that should join the current action/page-load trace. */
  getTraceHeaders(): { traceparent?: string; tracestate?: string; "x-session-id"?: string };
  /** Current trace/span for event/error correlation; empty ids when no context is active. */
  getContext(): TraceContext;
  /** The app's current page key (never a raw URL); null clears it. */
  setPageKey(key: string | null): void;
  flush(): Promise<void>;
}

export interface PerformanceModule {
  report(callback: (metric: WebVitalMetric) => void): void;
  reportNavigation(): void;
}

/**
 * The outcome of the initial flag fetch. "failed" means the flags could not be loaded, which must not look the
 * same as "the org has no flags" — the difference decides whether a caller uses defaults deliberately.
 */
export type FlagStatus = "loading" | "ready" | "failed" | "disabled";

export interface FlagsModule {
  get(key: string): unknown;
  getAll(): Record<string, unknown>;
  seed(values: Record<string, unknown>): void;
  onUpdate(key: string, callback: (value: unknown) => void): () => void;
  onAnyUpdate(callback: (key: string, value: unknown) => void): () => void;
  evaluate(context?: FlagEvaluationClientContext): Promise<void>;
  isReady(): boolean;
  /** Whether flags loaded, failed, are still loading, or the SDK is disabled. */
  getStatus(): FlagStatus;
  /** The failure reason when `getStatus()` is "failed". */
  getLastError(): string | null;
}

export interface ReplayModule {
  start(): void;
  stop(): void;
  mask(selector: string): void;
  unmask(selector: string): void;
  getSessionId(): string;
}

export interface BrowserSDK {
  /** False when the visitor opted out (DNT/GPC) or is a bot: every method is a no-op. */
  readonly enabled: boolean;
  analytics: AnalyticsModule;
  errors: ErrorsModule;
  trace: TraceModule;
  performance: PerformanceModule;
  flags: FlagsModule;
  replay: ReplayModule;
  /** Attach auth account to subsequent events + errors. Emits `user_identified` once. */
  setUser(user: ObservabilityUser): void;
  /** Clear account attribution (logout). */
  clearUser(): void;
  destroy(): void;
}

export interface BrowserSDKOptions {
  analytics?: {
    enabled?: boolean;
    endpoint?: string;
    batchSize?: number;
    flushIntervalMs?: number;
  };
  errors?: {
    enabled?: boolean;
    captureConsoleError?: boolean;
    breadcrumbsEnabled?: boolean;
    dedupWindowMs?: number;
    endpoint?: string;
  };
  trace?: {
    enabled?: boolean;
    propagateFetch?: boolean;
    exportSpans?: boolean;
    sampleRate?: number;
    endpoint?: string;
    batchSize?: number;
    flushIntervalMs?: number;
  };
  performance?: {
    enabled?: boolean;
    captureWebVitals?: boolean;
    captureNavigationTiming?: boolean;
    captureResourceTiming?: boolean;
  };
  flags?: {
    enabled?: boolean;
    endpoint?: string;
  };
  replay?: {
    enabled?: boolean;
    sampleRate?: number;
    maskAllInputs?: boolean;
    maxDurationMs?: number;
    endpoint?: string;
  };
  privacy?: {
    respectDNT?: boolean;
    respectGPC?: boolean;
  };
  /** Merged into SDK fetch calls (e.g. x-org-id, Authorization). sendBeacon uses edge Host org only. */
  getHeaders?: () => Record<string, string>;
  debug?: boolean;
}
