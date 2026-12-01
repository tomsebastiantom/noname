import { onUnload } from "../core/lifecycle";
import { sendBeacon } from "../core/transport";
import type { ErrorReport, ErrorsModule } from "../types";

const EXACT_IGNORE = new Set([
  '"Script error."',
  '"Load failed."',
  '"Network request failed."',
  '{"isTrusted":true}',
]);

const PATTERN_IGNORE = [
  /ResizeObserver loop/,
  /websocket error/i,
  /chrome-extension:\/\//,
  /moz-extension:\/\//,
  /safari-extension:\/\//,
];

const MAX_BREADCRUMBS = 20;
/** Queued-for-unload reports and dedup identities are bounded: a page that throws in a loop must not grow them. */
const MAX_QUEUED_ERRORS = 200;
const MAX_DEDUP_ENTRIES = 500;
/** Error POSTs get a deadline; a hung endpoint must not leave the request pending forever. */
const ERROR_SEND_TIMEOUT_MS = 10_000;

interface ErrorDedupEntry {
  count: number;
  lastSent: number;
}

export function createErrorsModule(
  endpoint: string,
  getSessionId: () => string,
  getTraceContext: () => { traceId: string; spanId: string },
  getHeaders: () => Record<string, string>,
  dedupWindowMs = 60_000,
  captureConsoleError = true,
  breadcrumbsEnabled = true,
): ErrorsModule & { dispose: () => void } {
  const dedupMap = new Map<string, ErrorDedupEntry>();
  const breadcrumbs: ErrorReport["breadcrumbs"] = [];
  let user: ErrorReport["user"];
  const queuedErrors: ErrorReport[] = [];

  function hashError(message: string, stack: string): string {
    return `${message}|${stack.split("\n").slice(0, 3).join("\n")}`;
  }

  function sanitizeStack(stack: string): string {
    return stack
      .split("\n")
      .filter((line) => !line.includes("/noname/browser-sdk") && !line.includes("noname.js"))
      .join("\n");
  }

  function shouldCapture(message: string): boolean {
    if (EXACT_IGNORE.has(message)) return false;
    if (PATTERN_IGNORE.some((p) => p.test(message))) return false;
    return true;
  }

  function buildReport(
    error: Error,
    type: ErrorReport["type"],
    context?: Record<string, unknown>,
  ): ErrorReport {
    const trace = getTraceContext();
    return {
      errorId: crypto.randomUUID(),
      sessionId: getSessionId(),
      traceId: trace.traceId,
      spanId: trace.spanId,
      timestamp: Date.now(),
      message: error.message || "Unknown error",
      stack: sanitizeStack(error.stack || ""),
      type,
      // A visitor who disabled breadcrumbs gets reports without the trail; the field stays present so consumers can rely on it.
      breadcrumbs: breadcrumbsEnabled ? [...breadcrumbs] : [],
      url: typeof window !== "undefined" ? window.location.href : "",
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
      user: user ? { ...user } : undefined,
      tags: (context || {}) as Record<string, string>,
      count: 1,
    };
  }

  function ingest(report: ErrorReport): void {
    const key = hashError(report.message, report.stack);
    const existing = dedupMap.get(key);
    const now = Date.now();

    if (existing && now - existing.lastSent < dedupWindowMs) {
      existing.count++;
      return;
    }

    dedupMap.set(key, { count: (existing?.count || 0) + 1, lastSent: now });
    while (dedupMap.size > MAX_DEDUP_ENTRIES) {
      const oldest = dedupMap.keys().next().value;
      if (oldest === undefined) break;
      dedupMap.delete(oldest);
    }
    report.count = (existing?.count || 0) + 1;

    queuedErrors.push(report);
    while (queuedErrors.length > MAX_QUEUED_ERRORS) queuedErrors.shift();

    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...getHeaders() },
      body: JSON.stringify({ report }),
      keepalive: true,
      signal: AbortSignal.timeout(ERROR_SEND_TIMEOUT_MS),
    }).catch(() => {
      // Error reporting failure — queue for retry on unload
    });
  }

  const unregisterUnload = onUnload(() => {
    if (queuedErrors.length > 0) {
      sendBeacon(endpoint, JSON.stringify({ reports: queuedErrors }));
    }
  });

  const mod: ErrorsModule = {
    capture(error, context) {
      if (!shouldCapture(error.message || "")) return;
      ingest(buildReport(error, "manual", context));
      // The trail belongs to the error that just happened; reset after the report snapshotted it.
      breadcrumbs.length = 0;
    },

    breadcrumb(message, data) {
      if (!breadcrumbsEnabled) return;
      breadcrumbs.push({ message, data, timestamp: Date.now() });
      if (breadcrumbs.length > MAX_BREADCRUMBS) {
        breadcrumbs.shift();
      }
    },

    setUser(u) {
      user = u ?? undefined;
    },
  };

  if (typeof window !== "undefined") {
    window.addEventListener("error", (event: ErrorEvent) => {
      if (!shouldCapture(event.message || "")) return;
      breadcrumbs.length = 0;
      const error = event.error instanceof Error ? event.error : new Error(event.message);
      ingest(buildReport(error, "unhandled"));
    });

    window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
      const message = event.reason?.message || String(event.reason);
      if (!shouldCapture(message)) return;
      breadcrumbs.length = 0;
      const error = event.reason instanceof Error ? event.reason : new Error(message);
      ingest(buildReport(error, "unhandledrejection"));
    });

    if (captureConsoleError) {
      const orig = console.error;
      console.error = (...args: unknown[]) => {
        orig.apply(console, args);
        for (const arg of args) {
          if (arg instanceof Error) {
            if (shouldCapture(arg.message || "")) {
              ingest(buildReport(arg, "console"));
              breadcrumbs.length = 0;
            }
          }
        }
      };
    }
  }

  return { ...mod, dispose: unregisterUnload };
}
