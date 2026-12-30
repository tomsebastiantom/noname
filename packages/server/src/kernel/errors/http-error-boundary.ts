import { trace } from "@opentelemetry/api";
import type { Context, Hono } from "hono";
import { ORG_ID_KEY, USER_ID_KEY } from "../../platform/org";
import { countSwallowed } from "../../platform/swallowed";
import { classifyRequestError } from "./error-handler";
import type { ErrorObservationInput, ErrorObservationSink } from "./error-observation";
import { ERROR_SERVICE_API } from "./error-identity";

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Platform probes are not tenant errors; recording them would flood one invisible issue. */
const EXCLUDED_PATHS = new Set(["/health", "/ready", "/metrics"]);

declare module "hono" {
  interface ContextVariableMap {
    errorOccurrenceRecorded: boolean;
  }
}

function sharedIdentity(
  c: Context,
): Pick<
  ErrorObservationInput,
  "orgId" | "userId" | "sessionId" | "traceId" | "spanId" | "requestId"
> {
  const spanContext = trace.getActiveSpan()?.spanContext();
  const headerSession = c.req.header("x-session-id") ?? "";
  const requestId = c.get("requestId");
  return {
    orgId: c.get(ORG_ID_KEY) ?? "",
    userId: c.get(USER_ID_KEY) ?? "",
    sessionId: SESSION_ID_RE.test(headerSession) ? headerSession : "",
    traceId: spanContext?.traceId ?? "",
    spanId: spanContext?.spanId ?? "",
    requestId: typeof requestId === "string" ? requestId : "",
  };
}

function routePattern(c: Context): string {
  try {
    return c.req.matchedRoutes.at(-1)?.path ?? "unmatched";
  } catch {
    countSwallowed("observability.http-error-route");
    return "unmatched";
  }
}

function errorType(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;
  }
  return "Error";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Called from `app.onError` with the actual thrown error. Records once for unhandled/5xx and sets
 * a context flag so the post-response middleware never writes the same request a second time.
 */
export function recordHttpErrorOccurrence(
  error: unknown,
  c: Context,
  sink: ErrorObservationSink,
): void {
  if (c.get("errorOccurrenceRecorded")) return;
  if (EXCLUDED_PATHS.has(c.req.path)) return;
  const identity = sharedIdentity(c);
  if (!identity.orgId) return;
  const classified = classifyRequestError(error);
  const status = classified?.status ?? 500;
  if (status < 500) return;
  const matched = routePattern(c);
  sink.recordInBackground({
    ...identity,
    source: "server",
    service: ERROR_SERVICE_API,
    route: `${c.req.method} ${matched}`,
    type: classified?.code ?? errorType(error),
    httpStatus: status,
    message: classified?.message ?? errorMessage(error),
    stack: error instanceof Error ? (error.stack ?? "") : "",
  });
  c.set("errorOccurrenceRecorded", true);
}

/**
 * Record exactly one occurrence for every 5xx/unhandled request, thrown or directly returned.
 * Expected 4xx classifications are never recorded. This runs inside the active request span (so the
 * trace/span ids are the server request's), rethrows so Hono's `app.onError` still renders the same
 * response, and never writes anything itself in `app.onError`.
 */
export function installHttpErrorBoundary(app: Hono, sink: ErrorObservationSink): void {
  app.use("*", async (c, next) => {
    try {
      await next();
      if (c.res.status >= 500 && !c.get("errorOccurrenceRecorded")) {
        const identity = sharedIdentity(c);
        if (EXCLUDED_PATHS.has(c.req.path) || !identity.orgId) return;
        const matched = routePattern(c);
        sink.recordInBackground({
          ...identity,
          source: "server",
          service: ERROR_SERVICE_API,
          route: `${c.req.method} ${matched}`,
          type: `http_${c.res.status}`,
          httpStatus: c.res.status,
          message: `HTTP ${c.res.status} for ${c.req.method} ${matched}`,
        });
        c.set("errorOccurrenceRecorded", true);
      }
      return;
    } catch (error) {
      const classified = classifyRequestError(error);
      const status = classified?.status ?? 500;
      if (status >= 500 && !c.get("errorOccurrenceRecorded")) {
        const identity = sharedIdentity(c);
        if (!EXCLUDED_PATHS.has(c.req.path) && identity.orgId) {
          const matched = routePattern(c);
          sink.recordInBackground({
            ...identity,
            source: "server",
            service: ERROR_SERVICE_API,
            route: `${c.req.method} ${matched}`,
            type: classified?.code ?? errorType(error),
            httpStatus: status,
            message: classified?.message ?? errorMessage(error),
            stack: error instanceof Error ? (error.stack ?? "") : "",
          });
          c.set("errorOccurrenceRecorded", true);
        }
      }
      throw error;
    }
  });
}
