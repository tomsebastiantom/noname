import { onUnload } from "../core/lifecycle";
import { Batcher, sendBeacon, sendWithRetry } from "../core/transport";
import type {
  BrowserSpanAttributeKey,
  BrowserSpanExport,
  BrowserSpanKind,
  BrowserSpanStatus,
  TraceContext,
  TraceModule,
} from "../types";

/**
 * The browser trace module: one trace per explicit user action or page load.
 *
 * Shape:
 * - `runAction(name, work)` opens an explicit action root in a fresh trace. Fetches started while
 *   that action is the only open action are children of the root. The parent is captured at fetch
 *   call time in a local closure — there is no shared mutable `currentSpanId`, so concurrent fetches
 *   never re-parent one another and a fetch's traceparent points at the fetch span that produced it.
 * - `runBackground(work)` marks mount/polling/scheduled work. Fetches started inside it become their
 *   own fetch-root traces (or propagate an explicitly supplied traceparent), never a user-action
 *   child or the page-load root.
 * - A page-load root starts at `performance.timeOrigin` and ends on the `load` event; fetches made
 *   before the load completes join it when no action is open.
 * - A fetch made outside both contexts gets its own fetch-root trace, so background polling is
 *   honest rather than labeled as an action.
 * - Sampling is decided once when a trace is created and inherited by every child. Unsampled traces
 *   still propagate a W3C `traceparent` with flags `00`; sampled export is all-or-nothing per trace.
 * - Async scoping is deliberate rather than magical: JS has no browser async context, and zone.js
 *   does not preserve context across `await` under Bun (measured). The action/background lifetime is
 *   the explicit scope; two overlapping actions are treated as ambiguous so neither receives fetch
 *   children (no misattribution). Callers isolate background work with `runBackground`.
 *
 * Strict data: names are the closed kind vocabulary, attributes are limited to the server's closed
 * allowlist with safe patterns, and raw URLs/query/fragment/headers/bodies/cookies/exception text
 * are never read or sent. Server ingest sanitizes again; the server is the untrusted-input boundary.
 */
const MAX_SPAN_DURATION_MS = 10 * 60 * 1000;
/** The wire contract accepts at most 100 spans per ingest request/beacon. */
const MAX_SPANS_PER_BATCH = 100;
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
/** The server side (`x-session-id` / error boundary) accepts UUID session correlation only. */
const SESSION_HEADER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ACTION_NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const PAGE_KEY_RE = /^\/?[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$/;
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

type ActionScope = {
  kind: "action";
  traceId: string;
  spanId: string;
  sampled: boolean;
  actionName: string;
  startTimeMs: number;
  pageKey: string | null;
};

type BackgroundScope = { kind: "background" };

type Scope = ActionScope | BackgroundScope;

type RootContext = {
  traceId: string;
  spanId: string;
  sampled: boolean;
  startTimeMs: number;
  pageKey: string | null;
};

function hexFromRandomBytes(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function generateTraceId(): string {
  for (;;) {
    const id = hexFromRandomBytes(16);
    if (id !== "0".repeat(32)) return id;
  }
}

function generateSpanId(): string {
  for (;;) {
    const id = hexFromRandomBytes(8);
    if (id !== "0".repeat(16)) return id;
  }
}

function buildTraceparent(traceId: string, spanId: string, sampled: boolean): string {
  return `00-${traceId}-${spanId}-${sampled ? "01" : "00"}`;
}

function parseTraceparent(
  value: string | null,
): { traceId: string; spanId: string; sampled: boolean } | null {
  const match = value ? TRACEPARENT_RE.exec(value.trim()) : null;
  if (!match) return null;
  const [, traceId, spanId, flags] = match;
  if (!traceId || !spanId || traceId === "0".repeat(32) || spanId === "0".repeat(16)) return null;
  return { traceId, spanId, sampled: (Number.parseInt(flags ?? "00", 16) & 0x01) === 0x01 };
}

function safeActionName(name: string): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  return ACTION_NAME_RE.test(trimmed) ? trimmed : "action";
}

/** A route/page key only: no scheme, query, fragment, percent escape or parent traversal. */
function safePageKey(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !PAGE_KEY_RE.test(trimmed)) return null;
  if (trimmed.includes("..") || trimmed.includes("//")) return null;
  return trimmed;
}

function safeHttpMethod(method: string): string {
  const upper = method.toUpperCase();
  return HTTP_METHODS.has(upper) ? upper : "GET";
}

function clampDuration(durationMs: number): number {
  return Math.max(0, Math.min(MAX_SPAN_DURATION_MS, Math.round(durationMs)));
}

function urlPath(url: string): string {
  try {
    const base =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "http://localhost";
    return new URL(url, base).pathname;
  } catch {
    return url.split(/[?#]/)[0] ?? url;
  }
}

function pageOrigin(): string {
  if (typeof window === "undefined") return "http://localhost";
  const origin = window.location?.origin;
  if (typeof origin === "string" && origin.length > 0 && origin !== "null") return origin;
  const href = window.location?.href;
  if (typeof href === "string") {
    try {
      return new URL(href).origin;
    } catch {
      // fall through to the relative base
    }
  }
  return "http://localhost";
}

/**
 * Trace headers and fetch spans are only for our own origin. R2 presigned uploads, avatar/CDN
 * origins and third-party APIs must never receive `traceparent`/`x-session-id` nor a browser span.
 */
function isSameOrigin(url: string): boolean {
  try {
    return new URL(url, pageOrigin()).origin === pageOrigin();
  } catch {
    return false;
  }
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (typeof URL !== "undefined" && input instanceof URL) return input.href;
  if (typeof Request !== "undefined" && input instanceof Request) return input.url;
  return String(input);
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return safeHttpMethod(init.method);
  if (typeof Request !== "undefined" && input instanceof Request)
    return safeHttpMethod(input.method);
  return "GET";
}

function requestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  if (init?.headers) return new Headers(init.headers);
  if (typeof Request !== "undefined" && input instanceof Request) return new Headers(input.headers);
  return new Headers();
}

export interface TraceModuleOptions {
  enabled: boolean;
  propagateFetch?: boolean;
  exportSpans?: boolean;
  /** 0..1; decided once per trace. */
  sampleRate?: number;
  endpoint?: string;
  getHeaders?: () => Record<string, string>;
  /** Opaque browser session id (the SDK's own session). Validated before export. */
  getSessionId?: () => string;
  /** App route/page key; never a raw URL. */
  getPageKey?: () => string | null;
  /** SDK-owned telemetry endpoints whose own requests must never be traced. */
  ignoreUrls?: readonly string[];
  batchSize?: number;
  flushIntervalMs?: number;
  now?: () => number;
  random?: () => number;
}

export function createTraceModule(
  options: TraceModuleOptions,
): TraceModule & { flush: () => Promise<void>; dispose: () => void } {
  const enabled = options.enabled;
  const propagateFetch = options.propagateFetch ?? true;
  const exportSpans = options.exportSpans ?? true;
  const sampleRate = Math.min(1, Math.max(0, options.sampleRate ?? 1));
  const requestedBatchSize = Math.trunc(options.batchSize ?? 20);
  const batchSize = Math.min(
    MAX_SPANS_PER_BATCH,
    Math.max(1, Number.isFinite(requestedBatchSize) ? requestedBatchSize : 20),
  );
  const endpoint = options.endpoint ?? "/api/analytics/spans";
  const getHeaders = options.getHeaders ?? (() => ({}));
  const getSessionId = options.getSessionId ?? (() => "");
  const getPageKey = options.getPageKey ?? (() => null);
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? (() => Math.random());
  const ignoredPaths = new Set((options.ignoreUrls ?? []).map(urlPath));

  const scopes: Scope[] = [];
  let pageLoad: (RootContext & { ended: boolean }) | null = null;
  let pageLoadActive = false;
  let removeLoadListener: (() => void) | null = null;
  let restoreFetch: (() => void) | null = null;
  let batcher: Batcher<BrowserSpanExport> | null = null;
  let disposeUnloadRef: (() => void) | null = null;
  let currentPageKey: string | null = safePageKey(getPageKey());

  function shouldSample(): boolean {
    return sampleRate >= 1 || random() < sampleRate;
  }

  /** Parent for a fetch started right now: sole open action, else the active page load, else none. */
  function fetchParent(): RootContext | null {
    const top = scopes[scopes.length - 1];
    if (top?.kind === "background") return null;
    if (top?.kind === "action") {
      const openActions = scopes.filter((scope) => scope.kind === "action").length;
      // Overlapping actions cannot be told apart without async context: do not guess a parent.
      if (openActions > 1) return null;
      return top;
    }
    if (pageLoad && pageLoadActive && !pageLoad.ended) {
      return {
        traceId: pageLoad.traceId,
        spanId: pageLoad.spanId,
        sampled: pageLoad.sampled,
        startTimeMs: pageLoad.startTimeMs,
        pageKey: pageLoad.pageKey,
      };
    }
    return null;
  }

  function currentRoot(): RootContext | null {
    const top = scopes[scopes.length - 1];
    if (top?.kind === "background") return null;
    if (top?.kind === "action") {
      const openActions = scopes.filter((scope) => scope.kind === "action").length;
      return openActions > 1 ? null : top;
    }
    if (pageLoad && pageLoadActive && !pageLoad.ended) {
      return {
        traceId: pageLoad.traceId,
        spanId: pageLoad.spanId,
        sampled: pageLoad.sampled,
        startTimeMs: pageLoad.startTimeMs,
        pageKey: pageLoad.pageKey,
      };
    }
    return null;
  }

  function validSessionId(): string | null {
    const raw = getSessionId();
    return typeof raw === "string" && SESSION_ID_RE.test(raw) ? raw : null;
  }

  function validSessionHeader(): string | null {
    const raw = getSessionId();
    return typeof raw === "string" && SESSION_HEADER_RE.test(raw) ? raw : null;
  }

  function safeAttributes(
    kind: BrowserSpanKind,
    attributes: Partial<Record<BrowserSpanAttributeKey, string | null | undefined>>,
  ): Partial<Record<BrowserSpanAttributeKey, string>> {
    const out: Partial<Record<BrowserSpanAttributeKey, string>> = {};
    for (const [key, raw] of Object.entries(attributes)) {
      if (typeof raw !== "string") continue;
      if (key === "action.name" && kind === "action" && ACTION_NAME_RE.test(raw)) out[key] = raw;
      if (key === "page.key" && safePageKey(raw)) out[key] = raw;
      if (key === "http.method" && kind === "fetch" && HTTP_METHODS.has(raw)) out[key] = raw;
      if (key === "http.status_code" && kind === "fetch" && /^[1-5][0-9]{2}$/.test(raw))
        out[key] = raw;
    }
    return out;
  }

  function enqueueSpan(record: Omit<BrowserSpanExport, "sessionId">, sampled: boolean): void {
    if (!enabled || !exportSpans || !sampled || !batcher) return;
    const sessionId = validSessionId();
    if (!sessionId) return;
    if (
      !disposeUnloadRef &&
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    ) {
      // Registered lazily: a tab that never finishes a sampled span needs no unload listener (and
      // tests that never export never touch the global lifecycle registry).
      disposeUnloadRef = onUnload(() => {
        const batch = batcher?.drainForBeacon() ?? [];
        // navigator.sendBeacon has tight payload limits and the ingest contract caps one request
        // at 100 spans: send bounded chunks instead of one oversized beacon.
        for (let start = 0; start < batch.length; start += MAX_SPANS_PER_BATCH) {
          sendBeacon(
            endpoint,
            JSON.stringify({ spans: batch.slice(start, start + MAX_SPANS_PER_BATCH) }),
          );
        }
      });
    }
    batcher.push({
      ...record,
      sessionId,
      startTimeMs: Math.max(0, Math.round(record.startTimeMs)),
      durationMs: clampDuration(record.durationMs),
      attributes: safeAttributes(record.kind, record.attributes ?? {}),
    });
  }

  if (enabled && exportSpans) {
    batcher = new Batcher<BrowserSpanExport>(
      async (batch) => {
        for (let start = 0; start < batch.length; start += MAX_SPANS_PER_BATCH) {
          await sendWithRetry(
            endpoint,
            JSON.stringify({ spans: batch.slice(start, start + MAX_SPANS_PER_BATCH) }),
            1,
            getHeaders(),
          );
        }
      },
      { batchSize, flushIntervalMs: options.flushIntervalMs ?? 5000 },
    );
  }

  function finishPageLoad(): void {
    if (!pageLoad || pageLoad.ended) return;
    pageLoad.ended = true;
    pageLoadActive = false;
    const root = pageLoad;
    const pageKey = safePageKey(getPageKey()) ?? currentPageKey ?? root.pageKey;
    enqueueSpan(
      {
        traceId: root.traceId,
        spanId: root.spanId,
        kind: "page_load",
        name: "page_load",
        startTimeMs: root.startTimeMs,
        durationMs: clampDuration(now() - root.startTimeMs),
        status: "ok",
        attributes: pageKey ? { "page.key": pageKey } : {},
      },
      root.sampled,
    );
  }

  if (enabled && typeof window !== "undefined" && typeof document !== "undefined") {
    const timeOrigin =
      typeof performance !== "undefined" && typeof performance.timeOrigin === "number"
        ? performance.timeOrigin
        : now();
    pageLoad = {
      traceId: generateTraceId(),
      spanId: generateSpanId(),
      sampled: exportSpans ? shouldSample() : true,
      startTimeMs: Math.round(timeOrigin),
      pageKey: currentPageKey,
      ended: false,
    };
    pageLoadActive = true;
    if (document.readyState === "complete") {
      finishPageLoad();
    } else if (typeof window.addEventListener === "function") {
      const onLoad = () => finishPageLoad();
      window.addEventListener("load", onLoad, { once: true });
      removeLoadListener = () => window.removeEventListener("load", onLoad);
    }
  }

  if (
    enabled &&
    propagateFetch &&
    typeof window !== "undefined" &&
    typeof window.fetch === "function"
  ) {
    const originalFetch = window.fetch;
    const patchedFetch: typeof fetch = (input, init) => {
      const url = requestUrl(input);
      if (ignoredPaths.has(urlPath(url)) || typeof window === "undefined") {
        return originalFetch(input, init);
      }
      // Cross-origin calls (R2 presigned upload, avatar origin, third party) are passed through
      // untouched: no trace headers, no session header and no browser span.
      if (!isSameOrigin(url)) {
        return originalFetch(input, init);
      }
      const headers = requestHeaders(input, init);
      const provided = parseTraceparent(headers.get("traceparent"));
      let traceId: string;
      let parentSpanId: string | undefined;
      let sampled: boolean;
      if (provided) {
        traceId = provided.traceId;
        parentSpanId = provided.spanId;
        sampled = provided.sampled;
      } else {
        const parent = fetchParent();
        if (parent) {
          traceId = parent.traceId;
          parentSpanId = parent.spanId;
          sampled = parent.sampled;
        } else {
          traceId = generateTraceId();
          parentSpanId = undefined;
          sampled = exportSpans ? shouldSample() : true;
        }
      }

      const spanId = generateSpanId();
      headers.set("traceparent", buildTraceparent(traceId, spanId, sampled));
      if (!headers.has("x-session-id")) {
        const sessionHeader = validSessionHeader();
        if (sessionHeader) headers.set("x-session-id", sessionHeader);
      }
      const method = requestMethod(input, init);
      const startTimeMs = now();
      const pageKey = safePageKey(getPageKey());
      const baseAttributes: Partial<Record<BrowserSpanAttributeKey, string>> = {
        "http.method": method,
        ...(pageKey ? { "page.key": pageKey } : {}),
      };

      const finish = (status: BrowserSpanStatus, statusCode?: number): void => {
        enqueueSpan(
          {
            traceId,
            spanId,
            ...(parentSpanId ? { parentSpanId } : {}),
            kind: "fetch",
            name: "fetch",
            startTimeMs,
            durationMs: clampDuration(now() - startTimeMs),
            status,
            attributes: {
              ...baseAttributes,
              ...(statusCode !== undefined ? { "http.status_code": String(statusCode) } : {}),
            },
          },
          sampled,
        );
      };

      let pending: Promise<Response>;
      try {
        pending = originalFetch(input, { ...init, headers });
      } catch (error) {
        finish("error");
        throw error;
      }
      return pending.then(
        (response) => {
          // A 4xx is an expected rejection (the server outcome is "rejected"), not a span error;
          // 5xx and network failures are errors callers need to see.
          finish(response.status >= 500 ? "error" : "ok", response.status);
          return response;
        },
        (error) => {
          finish("error");
          throw error;
        },
      );
    };
    window.fetch = patchedFetch;
    restoreFetch = () => {
      if (window.fetch === patchedFetch) window.fetch = originalFetch;
    };
  }

  async function runAction<T>(name: string, work: () => T | Promise<T>): Promise<T> {
    if (!enabled) return await work();
    // An explicit action always opens its own root, even when a mount/polling background scope is
    // open (a click during background work must still be traced). Pushing/popping restores the
    // background scope afterwards.

    const traceId = generateTraceId();
    const spanId = generateSpanId();
    const sampled = exportSpans ? shouldSample() : true;
    const startTimeMs = now();
    const pageKey = safePageKey(getPageKey());
    const actionName = safeActionName(name);
    const scope: ActionScope = {
      kind: "action",
      traceId,
      spanId,
      sampled,
      actionName,
      startTimeMs,
      pageKey,
    };
    scopes.push(scope);
    let status: BrowserSpanStatus = "ok";
    try {
      return await work();
    } catch (error) {
      status = "error";
      throw error;
    } finally {
      const index = scopes.lastIndexOf(scope);
      if (index >= 0) scopes.splice(index, 1);
      enqueueSpan(
        {
          traceId,
          spanId,
          kind: "action",
          name: "action",
          startTimeMs,
          durationMs: clampDuration(now() - startTimeMs),
          status,
          attributes: {
            "action.name": actionName,
            ...(pageKey ? { "page.key": pageKey } : {}),
          },
        },
        sampled,
      );
    }
  }

  async function runBackground<T>(work: () => T | Promise<T>): Promise<T> {
    if (!enabled) return await work();
    const scope: BackgroundScope = { kind: "background" };
    scopes.push(scope);
    try {
      return await work();
    } finally {
      const index = scopes.lastIndexOf(scope);
      if (index >= 0) scopes.splice(index, 1);
    }
  }

  return {
    async runAction(name, work) {
      return await runAction(name, work);
    },

    async runBackground(work) {
      return await runBackground(work);
    },

    getTraceHeaders() {
      const root = currentRoot();
      if (!root) return {};
      const sessionHeader = validSessionHeader();
      return {
        traceparent: buildTraceparent(root.traceId, root.spanId, root.sampled),
        ...(sessionHeader ? { "x-session-id": sessionHeader } : {}),
      };
    },

    getContext(): TraceContext {
      const root = currentRoot();
      return root ? { traceId: root.traceId, spanId: root.spanId } : { traceId: "", spanId: "" };
    },

    setPageKey(key) {
      currentPageKey = safePageKey(key);
      if (pageLoad && !pageLoad.ended) pageLoad.pageKey = currentPageKey;
    },

    flush() {
      return batcher?.flush() ?? Promise.resolve();
    },

    dispose() {
      finishPageLoad();
      removeLoadListener?.();
      removeLoadListener = null;
      restoreFetch?.();
      restoreFetch = null;
      disposeUnloadRef?.();
      disposeUnloadRef = null;
      scopes.length = 0;
      void batcher?.flush();
    },
  };
}
