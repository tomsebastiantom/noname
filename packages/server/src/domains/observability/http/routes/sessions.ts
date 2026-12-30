import {
  isObservabilitySessionId,
  observabilitySessionsRouteTable,
  sessionDetailQuerySchema,
  sessionErrorsQuerySchema,
  sessionRequestsQuerySchema,
  sessionsQuerySchema,
  sessionTimelineQuerySchema,
} from "@noname/contracts";
import type { Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import {
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import {
  OBSERVABILITY_REQUESTS_CURSOR_KIND,
  OBSERVABILITY_SESSIONS_CURSOR_KIND,
  OBSERVABILITY_SESSION_ERRORS_CURSOR_KIND,
  OBSERVABILITY_SESSION_TIMELINE_CURSOR_KIND,
  lazyObservabilityCursorCodec,
  requestsFingerprint,
  sessionErrorsFingerprint,
  sessionTimelineFingerprint,
  sessionsFingerprint,
} from "../../pagination";
import {
  ANALYTICS_VIEW_ONLY,
  SESSION_ANY_ACCESS,
  TRACES_VIEW_ONLY,
  resolveObservabilityAccess,
} from "../access";
import { parseObservabilityWindow } from "../window";
import type { ObservabilityReadRouteDeps } from "./read-deps";

function assertSessionId(sessionId: string): string {
  if (!isObservabilitySessionId(sessionId)) {
    throw new ValidationError("sessionId", "sessionId must be a valid non-nil UUID");
  }
  return sessionId.toLowerCase();
}

function assertDurationBounds(minDurationMs?: number, maxDurationMs?: number): void {
  if (minDurationMs !== undefined && maxDurationMs !== undefined && minDurationMs > maxDurationMs) {
    throw new ValidationError("minDurationMs", "minDurationMs must not exceed maxDurationMs");
  }
}

export function registerObservabilitySessionRoutes(
  routes: Hono,
  deps: ObservabilityReadRouteDeps,
): void {
  const { service } = deps;
  const cursorCodec = deps.cursorCodec ?? lazyObservabilityCursorCodec();
  const now = deps.now ?? (() => new Date());

  routes.get("/sessions", async (c) => {
    const resolved = await resolveObservabilityAccess(c, SESSION_ANY_ACCESS);
    if (resolved instanceof Response) return resolved;
    const { orgId, access } = resolved;

    const parsed = sessionsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability sessions query",
      );
    }
    const window = parseObservabilityWindow(parsed.data.from, parsed.data.to, now());
    const filters = { ...window, ...(parsed.data.q ? { q: parsed.data.q } : {}) };
    const page = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec,
      kind: OBSERVABILITY_SESSIONS_CURSOR_KIND,
      fingerprint: sessionsFingerprint({ orgId, ...window, q: filters.q ?? null }),
      defaultLimit: 50,
      maxLimit: 100,
    });
    const result = await service.listSessions(
      orgId,
      filters,
      { limit: page.limit, position: page.position },
      access,
    );
    return ok(
      c,
      parseWire(
        observabilitySessionsRouteTable.sessions.response,
        result,
        "observability sessions",
      ),
    );
  });

  routes.get("/sessions/:sessionId", async (c) => {
    const resolved = await resolveObservabilityAccess(c, SESSION_ANY_ACCESS);
    if (resolved instanceof Response) return resolved;
    const { orgId, access } = resolved;
    const sessionId = assertSessionId(c.req.param("sessionId"));

    const parsed = sessionDetailQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability session detail query",
      );
    }
    const window = parseObservabilityWindow(parsed.data.from, parsed.data.to, now());
    const detail = await service.getSession(orgId, sessionId, window, access);
    if (!detail) return notFound(c, "Session not found");
    return ok(
      c,
      parseWire(observabilitySessionsRouteTable.session.response, detail, "observability session"),
    );
  });

  routes.get("/sessions/:sessionId/timeline", async (c) => {
    const resolved = await resolveObservabilityAccess(c, ANALYTICS_VIEW_ONLY);
    if (resolved instanceof Response) return resolved;
    const { orgId, access } = resolved;
    const sessionId = assertSessionId(c.req.param("sessionId"));

    const parsed = sessionTimelineQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability session timeline query",
      );
    }
    const window = parseObservabilityWindow(parsed.data.from, parsed.data.to, now());
    const page = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec,
      kind: OBSERVABILITY_SESSION_TIMELINE_CURSOR_KIND,
      fingerprint: sessionTimelineFingerprint({
        orgId,
        sessionId,
        from: window.from,
        to: window.to,
      }),
      defaultLimit: 50,
      maxLimit: 100,
    });
    const result = await service.getSessionTimeline(
      orgId,
      sessionId,
      window,
      {
        limit: page.limit,
        position: page.position,
      },
      access,
    );
    if (!result) return notFound(c, "Session not found");
    return ok(
      c,
      parseWire(
        observabilitySessionsRouteTable.timeline.response,
        result,
        "observability session timeline",
      ),
    );
  });

  routes.get("/sessions/:sessionId/errors", async (c) => {
    const resolved = await resolveObservabilityAccess(c, ANALYTICS_VIEW_ONLY);
    if (resolved instanceof Response) return resolved;
    const { orgId, access } = resolved;
    const sessionId = assertSessionId(c.req.param("sessionId"));

    const parsed = sessionErrorsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability session errors query",
      );
    }
    const window = parseObservabilityWindow(parsed.data.from, parsed.data.to, now());
    const page = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec,
      kind: OBSERVABILITY_SESSION_ERRORS_CURSOR_KIND,
      fingerprint: sessionErrorsFingerprint({
        orgId,
        sessionId,
        from: window.from,
        to: window.to,
      }),
      defaultLimit: 50,
      maxLimit: 200,
    });
    const result = await service.getSessionErrors(
      orgId,
      sessionId,
      window,
      {
        limit: page.limit,
        position: page.position,
      },
      access,
    );
    if (!result) return notFound(c, "Session not found");
    return ok(
      c,
      parseWire(
        observabilitySessionsRouteTable.errors.response,
        result,
        "observability session errors",
      ),
    );
  });

  routes.get("/sessions/:sessionId/requests", async (c) => {
    const resolved = await resolveObservabilityAccess(c, TRACES_VIEW_ONLY);
    if (resolved instanceof Response) return resolved;
    const { orgId, access } = resolved;
    const sessionId = assertSessionId(c.req.param("sessionId"));

    const parsed = sessionRequestsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 25, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability session requests query",
      );
    }
    const window = parseObservabilityWindow(parsed.data.from, parsed.data.to, now());
    assertDurationBounds(parsed.data.minDurationMs, parsed.data.maxDurationMs);
    const filters = {
      ...window,
      ...(parsed.data.outcome ? { outcome: parsed.data.outcome } : {}),
      ...(parsed.data.route ? { route: parsed.data.route } : {}),
      ...(parsed.data.minDurationMs !== undefined
        ? { minDurationMs: parsed.data.minDurationMs }
        : {}),
      ...(parsed.data.maxDurationMs !== undefined
        ? { maxDurationMs: parsed.data.maxDurationMs }
        : {}),
      ...(parsed.data.traceId ? { traceId: parsed.data.traceId } : {}),
      sessionId,
    };
    const page = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec,
      kind: OBSERVABILITY_REQUESTS_CURSOR_KIND,
      fingerprint: requestsFingerprint({
        orgId,
        from: window.from,
        to: window.to,
        sessionId,
        outcome: filters.outcome ?? null,
        route: filters.route ?? null,
        minDurationMs: filters.minDurationMs ?? null,
        maxDurationMs: filters.maxDurationMs ?? null,
        traceId: filters.traceId ?? null,
      }),
      defaultLimit: 25,
      maxLimit: 100,
    });
    const result = await service.listRequests(
      orgId,
      filters,
      {
        limit: page.limit,
        position: page.position,
      },
      access,
    );
    if (!result) return notFound(c, "Session not found");
    return ok(
      c,
      parseWire(
        observabilitySessionsRouteTable.requests.response,
        result,
        "observability session requests",
      ),
    );
  });
}
