import {
  TRACE_ID_RE,
  observabilityRequestsRouteTable,
  requestListQuerySchema,
  requestTraceDetailQuerySchema,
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
  lazyObservabilityCursorCodec,
  requestsFingerprint,
} from "../../pagination";
import { TRACES_VIEW_ONLY, resolveObservabilityAccess } from "../access";
import { parseObservabilityWindow, parseOptionalObservabilityWindow } from "../window";
import type { ObservabilityReadRouteDeps } from "./read-deps";

export function registerObservabilityRequestRoutes(
  routes: Hono,
  deps: ObservabilityReadRouteDeps,
): void {
  const { service } = deps;
  const cursorCodec = deps.cursorCodec ?? lazyObservabilityCursorCodec();
  const now = deps.now ?? (() => new Date());

  routes.get("/requests", async (c) => {
    const resolved = await resolveObservabilityAccess(c, TRACES_VIEW_ONLY);
    if (resolved instanceof Response) return resolved;
    const { orgId, access } = resolved;

    const parsed = requestListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 25, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability requests query",
      );
    }
    const window = parseObservabilityWindow(parsed.data.from, parsed.data.to, now());
    if (
      parsed.data.minDurationMs !== undefined &&
      parsed.data.maxDurationMs !== undefined &&
      parsed.data.minDurationMs > parsed.data.maxDurationMs
    ) {
      throw new ValidationError("minDurationMs", "minDurationMs must not exceed maxDurationMs");
    }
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
      ...(parsed.data.sessionId ? { sessionId: parsed.data.sessionId.toLowerCase() } : {}),
    };
    const page = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec,
      kind: OBSERVABILITY_REQUESTS_CURSOR_KIND,
      fingerprint: requestsFingerprint({
        orgId,
        from: window.from,
        to: window.to,
        sessionId: filters.sessionId ?? null,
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
        observabilityRequestsRouteTable.requests.response,
        result,
        "observability requests",
      ),
    );
  });

  routes.get("/requests/:traceId", async (c) => {
    const resolved = await resolveObservabilityAccess(c, TRACES_VIEW_ONLY);
    if (resolved instanceof Response) return resolved;
    const { orgId, access } = resolved;
    const traceId = c.req.param("traceId");
    if (!TRACE_ID_RE.test(traceId)) {
      throw new ValidationError("traceId", "traceId must be a 32-character lowercase W3C trace id");
    }
    const parsed = requestTraceDetailQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability trace detail query",
      );
    }
    const window = parseOptionalObservabilityWindow(parsed.data.from, parsed.data.to, now());
    const detail = await service.getRequestTrace(orgId, traceId, window, access);
    if (!detail) return notFound(c, "Trace not found");
    return ok(
      c,
      parseWire(
        observabilityRequestsRouteTable.requestTrace.response,
        detail,
        "observability request trace",
      ),
    );
  });
}
