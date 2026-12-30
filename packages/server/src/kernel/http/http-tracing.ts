import {
  context as otelContext,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
} from "@opentelemetry/api";
import type { Context, MiddlewareHandler, Hono } from "hono";
import { ORG_ID_KEY, orgMiddleware, USER_ID_KEY } from "../../platform/org";
import { classifyRequestError } from "../errors/error-handler";
import { requestIdMiddleware } from "./request-id";

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The request middleware owns the server span.
 *
 * The OTel `HttpInstrumentation` creates its span by patching `node:http` through a module-load hook
 * (require-in-the-middle / import-in-the-middle). Under Bun a builtin that was already loaded before
 * `enable()` — a reused test worker, another preload — never passes through that hook, so the hook
 * is a load-order race, not an instrumentation guarantee. Here the Hono boundary itself starts the
 * SERVER span: it extracts the incoming W3C context from the request headers, runs the rest of the
 * request inside that context, names the span from the matched route, sets verified identity, and
 * ends it. No module ordering is involved.
 *
 * The URL query never appears here: no raw URL/path attribute is set, and the span processor in
 * platform/tracing/span-attributes also drops any raw server path attributes if another producer
 * adds one.
 */

function routePattern(c: Context): string {
  try {
    return c.req.matchedRoutes.at(-1)?.path ?? "unmatched";
  } catch {
    console.warn("[tracing] could not inspect matched routes; using unmatched");
    return "unmatched";
  }
}

function normaliseError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Called from `app.onError`, where Hono still has the thrown error. The middleware resumes with a
 * Response, so classifying from the response alone would lose the domain code/handled-vs-unhandled
 * distinction. 4xx stays UNSET; only 5xx/unhandled are errors.
 */
export function recordHttpError(error: unknown, target?: Span): void {
  const span = target ?? trace.getActiveSpan();
  if (!span) return;

  const classified = classifyRequestError(error);
  if (classified) {
    span.setAttribute("error.type", classified.code);
    if (classified.status >= 500) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.recordException(normaliseError(error));
    }
    return;
  }
  span.setAttribute("error.type", error instanceof Error ? error.name : "UnhandledError");
  span.setStatus({ code: SpanStatusCode.ERROR });
  span.recordException(normaliseError(error));
}

function identityAttributes(c: Context): Record<string, string> {
  const attributes: Record<string, string> = {};
  const orgId = c.get(ORG_ID_KEY);
  if (typeof orgId === "string" && orgId.length > 0) attributes["org.id"] = orgId;
  const userId = c.get(USER_ID_KEY);
  if (typeof userId === "string" && userId.length > 0) attributes["user.id"] = userId;
  const requestId = c.get("requestId");
  if (typeof requestId === "string" && requestId.length > 0) {
    attributes["request.id"] = requestId;
  }
  // Opaque correlation only, never authorization. Validated so arbitrary header text is not stored;
  // the same UUID form the error boundary (L163) accepts on x-session-id.
  const sessionId = c.req.header("x-session-id");
  if (typeof sessionId === "string" && SESSION_ID_RE.test(sessionId)) {
    attributes["session.id"] = sessionId;
  }
  return attributes;
}

function setIdentityAttributes(c: Context, span: Span): void {
  for (const [key, value] of Object.entries(identityAttributes(c))) span.setAttribute(key, value);
}

function finishHttpSpan(c: Context, span: Span, failure: { error: unknown } | null): void {
  const route = routePattern(c);
  span.setAttribute("http.route", route);
  span.updateName(`${c.req.method} ${route}`);
  setIdentityAttributes(c, span);

  if (failure) {
    // Hono's onError has not produced c.res yet when the middleware unwinds, so the status comes
    // from the same classifier the error handler uses: a domain 4xx keeps its status and stays
    // UNSET; anything unclassified is the 500 the boundary will return.
    const classified = classifyRequestError(failure.error);
    span.setAttribute("http.response.status_code", classified?.status ?? 500);
    recordHttpError(failure.error, span);
    return;
  }

  const status = c.res.status;
  span.setAttribute("http.response.status_code", status);
  if (status >= 500) {
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
}

/**
 * Installed after requestIdMiddleware and orgMiddleware so the request/tenant/user/session identity
 * already exists when the span starts. The span store's trace-level propagation reads root
 * identity at `onStart`; children (SQL/ClickHouse/queue) inherit it without their own attributes.
 *
 * The span starts before `next()` and ends after it settles. Ending at the middleware boundary is
 * deterministic: the status/error classification is final by then, and the exporter is notified
 * before the response is written, so no caller needs a sleep before asserting a finished span.
 */
export const httpTracingMiddleware: MiddlewareHandler = async (c, next) => {
  const tracer = trace.getTracer("noname-server");
  // Hono hands us a fetch Headers, which is not an indexable carrier; give the propagator typed
  // accessors so the W3C traceparent is read from the request instead of silently missing.
  const parent = propagation.extract(ROOT_CONTEXT, c.req.raw.headers, {
    get: (carrier, key) => carrier.get(key) ?? undefined,
    keys: (carrier) => [...carrier.keys()],
  });
  const span = tracer.startSpan(
    `${c.req.method} unmatched`,
    {
      kind: SpanKind.SERVER,
      attributes: {
        "http.request.method": c.req.method,
        ...identityAttributes(c),
      },
    },
    parent,
  );

  let failure: { error: unknown } | null = null;
  try {
    await otelContext.with(trace.setSpan(parent, span), async () => {
      await next();
    });
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    finishHttpSpan(c, span, failure);
    span.end();
  }
};

/** One install point for the middleware stack the HTTP trace span depends on. */
export function installHttpTracing(app: Hono): void {
  app.use("*", requestIdMiddleware);
  app.use("*", orgMiddleware);
  app.use("*", httpTracingMiddleware);
}
