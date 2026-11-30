/**
 * Request context for the edge.
 *
 * The worker had eight `console.*` sites and no structured field, request id or span: an incident could not be tied to
 * a tenant, a path or an identity lane from the edge's own output (WRK-10). One wrapper stamps the context, emits one
 * line per request and exposes it to the log sites through the Hono context.
 */

export type IdentityLane = "assertion" | "hmac" | "anonymous";

export type RequestContext = {
  requestId: string;
  /** Parsed `traceparent` trace id, when the caller sent a valid one. */
  traceId: string | null;
  method: string;
  path: string;
  siteId: string | null;
  orgSource: "host" | "header" | "none";
  lane: IdentityLane;
  startedAt: number;
};

const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

/** Parse an inbound `traceparent`; anything malformed is ignored rather than trusted. */
export function traceIdFromTraceparent(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = TRACEPARENT.exec(value.trim());
  if (!match) return null;
  const traceId = (match[2] ?? "").toLowerCase();
  // All-zero ids are explicitly invalid in the spec.
  return /^0+$/.test(traceId) ? null : traceId;
}

export type RequestContextInit = {
  requestId?: string;
  traceparent?: string | null;
  host?: string | null;
  siteId?: string | null;
  orgSource?: "host" | "header" | "none";
  lane?: IdentityLane;
};

export function createRequestContext(
  method: string,
  path: string,
  init: RequestContextInit = {},
): RequestContext {
  return {
    requestId: init.requestId ?? crypto.randomUUID(),
    traceId: traceIdFromTraceparent(init.traceparent),
    method,
    path,
    siteId: init.siteId ?? null,
    orgSource: init.orgSource ?? "none",
    lane: init.lane ?? "anonymous",
    startedAt: Date.now(),
  };
}

export type LogLine = {
  level: "info" | "warn" | "error";
  message: string;
  requestId: string;
  traceId?: string;
  method: string;
  path: string;
  siteId?: string;
  orgSource: string;
  lane: IdentityLane;
  durationMs?: number;
  error?: string;
};

/** One JSON object per line: a log pipeline can filter on every field. */
export function logLine(
  context: RequestContext,
  line: Omit<LogLine, keyof RequestContext | "level" | "message"> & {
    level: LogLine["level"];
    message: string;
  },
): void {
  const entry: LogLine = {
    level: line.level,
    message: line.message,
    requestId: context.requestId,
    ...(context.traceId ? { traceId: context.traceId } : {}),
    method: context.method,
    path: context.path,
    ...(context.siteId ? { siteId: context.siteId } : {}),
    orgSource: context.orgSource,
    lane: context.lane,
    ...(line.durationMs !== undefined ? { durationMs: line.durationMs } : {}),
    ...(line.error ? { error: line.error } : {}),
  };
  const text = JSON.stringify(entry);
  if (entry.level === "error") console.error(text);
  else if (entry.level === "warn") console.warn(text);
  else console.info(text);
}

/** The context the request middleware stamped; routes read it instead of re-deriving their own fields. */
export const REQUEST_CONTEXT_KEY = "requestContext";

type ContextLike = { get(key: string): unknown };

export function requestContextOf(c: ContextLike): RequestContext {
  const context = c.get(REQUEST_CONTEXT_KEY) as RequestContext | undefined;
  if (context) return context;
  // A route reached outside the middleware (a unit test, a direct call) still gets a well-formed line.
  return createRequestContext("UNKNOWN", "unknown");
}

/**
 * A log line for work that has no request: a KV failure inside a cache fill, an origin lookup from a scheduled path.
 * It carries a scope and the same JSON shape, so one log pipeline reads both.
 */
export function logInfrastructure(
  scope: string,
  level: "warn" | "error",
  message: string,
  error?: unknown,
): void {
  const entry = {
    level,
    scope,
    message,
    ...(error !== undefined
      ? { error: error instanceof Error ? error.message : String(error) }
      : {}),
  };
  const text = JSON.stringify(entry);
  if (level === "error") console.error(text);
  else console.warn(text);
}
