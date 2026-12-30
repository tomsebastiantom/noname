import { SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import type { Context, MiddlewareHandler, Hono } from "hono";
import { ORG_ID_KEY, orgMiddleware, USER_ID_KEY } from "../../platform/org";
import { classifyRequestError } from "../errors/error-handler";
import { requestIdMiddleware } from "./request-id";

/**
 * The HTTP instrumentation creates the server span before Hono runs, but only the matched route tells a
 * trace what the request was. This middleware runs inside the request span and fills in the route
 * template, the verified tenant/user identity, and the error classification the response handler used.
 * The URL query never appears here — instrumentation's raw URL attributes are redacted by the span
 * processor in platform/tracing/span-attributes.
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
export function recordHttpError(error: unknown): void {
  const span = trace.getActiveSpan();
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

function setIdentityAttributes(c: Context, span: Span): void {
  const orgId = c.get(ORG_ID_KEY);
  if (typeof orgId === "string" && orgId.length > 0) span.setAttribute("org.id", orgId);
  const userId = c.get(USER_ID_KEY);
  if (typeof userId === "string" && userId.length > 0) span.setAttribute("user.id", userId);
  const requestId = c.get("requestId");
  if (typeof requestId === "string" && requestId.length > 0) {
    span.setAttribute("request.id", requestId);
  }
}

function finishHttpSpan(c: Context, span: Span, failure: { error: unknown } | null): void {
  const route = routePattern(c);
  span.setAttribute("http.route", route);
  span.updateName(`${c.req.method} ${route}`);
  setIdentityAttributes(c, span);

  if (failure) {
    recordHttpError(failure.error);
    return;
  }

  const status = c.res.status;
  if (status >= 500) {
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
}

/** Must wrap requestIdMiddleware and orgMiddleware so their headers/identity are available here. */
export const httpTracingMiddleware: MiddlewareHandler = async (c, next) => {
  const span = trace.getActiveSpan();
  if (!span) {
    await next();
    return;
  }

  let failure: { error: unknown } | null = null;
  try {
    await next();
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    finishHttpSpan(c, span, failure);
  }
};

/** One install point for the middleware stack the HTTP trace span depends on. */
export function installHttpTracing(app: Hono): void {
  app.use("*", httpTracingMiddleware);
  app.use("*", requestIdMiddleware);
  app.use("*", orgMiddleware);
}
