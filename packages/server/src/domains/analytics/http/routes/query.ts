import {
  analyticsEventsQuerySchema,
  analyticsQueryRouteTable,
  analyticsSummaryQuerySchema,
  audiencePerformanceRouteTable,
} from "@noname/contracts";
import type { Context, Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { suppressSmallAudiencePerformance } from "../../audience-performance";
import {
  ANALYTICS_EVENTS_CURSOR_KIND,
  type AnalyticsEventCursorPosition,
  analyticsEventsFingerprint,
  assertAnalyticsEventCursorPosition,
  lazyAnalyticsCursorCodec,
} from "../../pagination";
import type { AnalyticsEventCursor, AnalyticsGroupBy, EventQueryFilters } from "../../ports";
import { dateRangeFromQuery, parseLimit, parseOptionalDate } from "../query-filters";
import { denyUnlessAnalyticsView, requireTrustedOrgId } from "../read-guards";
import type { AnalyticsRouteDeps } from "./deps";

const AUDIENCE_KEY_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;
const MAX_PERFORMANCE_RANGE_MS = 30 * 24 * 60 * 60 * 1000;
const EVENTS_DEFAULT_LIMIT = 50;
const EVENTS_MAX_LIMIT = 200;
const INTERNAL_ANALYTICS_EVENTS = ["session_replay.chunk"];

function internalEventExclusion(includeInternal: boolean | undefined): string[] | undefined {
  return includeInternal === true ? undefined : INTERNAL_ANALYTICS_EVENTS;
}

function eventReadFilters(
  data: {
    eventType?: string;
    eventSource?: "server" | "frontend";
    from?: string;
    to?: string;
    sessionId?: string;
    schemaId?: string;
    variantId?: string;
    audienceKey?: string;
    audienceDefinitionVersion?: number;
    bindingId?: string;
    bindingVersion?: number;
    decisionId?: string;
    pageKey?: string;
    locale?: string;
    includeInternal?: boolean;
  },
  from: Date | undefined,
  to: Date | undefined,
) {
  return {
    eventType: data.eventType,
    eventSource: data.eventSource,
    excludeEventTypes: internalEventExclusion(data.includeInternal),
    from,
    to,
    sessionId: data.sessionId,
    schemaId: data.schemaId,
    variantId: data.variantId,
    audienceKey: data.audienceKey,
    audienceDefinitionVersion: data.audienceDefinitionVersion,
    bindingId: data.bindingId,
    bindingVersion: data.bindingVersion,
    decisionId: data.decisionId,
    pageKey: data.pageKey,
    locale: data.locale,
  };
}

/** Parse the shared event-filter subset from a route query (for endpoints whose contract has extra fields). */
function parseSharedEventFilters(c: Context) {
  const raw = c.req.query();
  const picked = Object.fromEntries(
    Object.keys(analyticsSummaryQuerySchema.shape).map((key) => [key, raw[key]]),
  );
  const parsed = analyticsSummaryQuerySchema.safeParse(picked);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ValidationError(
      issue?.path.join(".") || "query",
      issue?.message ?? "invalid analytics filter",
    );
  }
  const { from, to } = dateRangeFromQuery(c);
  return eventReadFilters(parsed.data, from, to);
}

function performanceDateRange(
  fromRaw: string | undefined,
  toRaw: string | undefined,
  now = new Date(),
): { from: Date; to: Date } | null {
  const cutoff = now.getTime() - MAX_PERFORMANCE_RANGE_MS;
  const from = fromRaw ? new Date(fromRaw) : new Date(cutoff);
  const to = toRaw ? new Date(toRaw) : now;
  const fromMs = from.getTime();
  const toMs = to.getTime();
  if (
    !Number.isFinite(fromMs) ||
    !Number.isFinite(toMs) ||
    fromMs < cutoff ||
    toMs > now.getTime() ||
    fromMs > toMs ||
    toMs - fromMs > MAX_PERFORMANCE_RANGE_MS
  ) {
    return null;
  }
  return { from, to };
}

export function registerAnalyticsQueryRoutes(routes: Hono, deps: AnalyticsRouteDeps): void {
  const { service, getAudiencePerformance } = deps;

  routes.get("/audiences/:key/performance", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const audienceKey = c.req.param("key");
    if (!AUDIENCE_KEY_PATTERN.test(audienceKey)) {
      return c.json({ error: "invalid audience key" }, 400);
    }
    const range = performanceDateRange(c.req.query("from"), c.req.query("to"));
    if (!range) {
      return c.json({ error: "date range must be valid and within the last 30 days" }, 400);
    }

    const bindings = await getAudiencePerformance({ orgId, audienceKey, ...range });
    const result = suppressSmallAudiencePerformance({ audienceKey, ...range, bindings });
    return ok(
      c,
      parseWire(audiencePerformanceRouteTable.performance.response, result, "audience performance"),
    );
  });

  routes.get("/events", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const parsed = analyticsEventsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        // Re-run through the shared parser so the wire gets the named
        // INVALID_PAGE_LIMIT / INVALID_CURSOR 400 rather than a generic validation error.
        parsePageQuery(c, { defaultLimit: EVENTS_DEFAULT_LIMIT, maxLimit: EVENTS_MAX_LIMIT });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid analytics events query",
      );
    }
    const data = parsed.data;
    const { from, to } = dateRangeFromQuery(c);
    const filters: Omit<EventQueryFilters, "limit" | "cursor"> = {
      ...eventReadFilters(data, from, to),
      orgId,
      order: data.order ?? "desc",
    };
    const request = parsePageRequest<AnalyticsEventCursorPosition>(c, {
      codec: deps.cursorCodec ?? lazyAnalyticsCursorCodec(),
      kind: ANALYTICS_EVENTS_CURSOR_KIND,
      fingerprint: analyticsEventsFingerprint(filters),
      defaultLimit: EVENTS_DEFAULT_LIMIT,
      maxLimit: EVENTS_MAX_LIMIT,
    });
    const decoded =
      request.position === null ? null : assertAnalyticsEventCursorPosition(request.position);
    const position: AnalyticsEventCursor | null = decoded
      ? { lastTimestamp: decoded[0], eventId: decoded[1] }
      : null;
    const page = await service.listEvents(filters, { limit: request.limit, position });
    const userIds = [
      ...new Set(
        page.items
          .map((event) => event.meta.userId)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    ];
    const profiles =
      userIds.length > 0 ? await deps.replay!.identity.resolveMany(orgId, userIds) : {};
    const items = page.items.map((event) => {
      const userId = typeof event.meta.userId === "string" ? event.meta.userId : "";
      const profile = userId ? profiles[userId] : null;
      return {
        ...event,
        userEmail: profile?.email ?? null,
        userDisplayName: profile?.displayName ?? null,
      };
    });
    return ok(
      c,
      parseWire(
        analyticsQueryRouteTable.events.response,
        { items, nextCursor: page.nextCursor },
        "analytics events",
      ),
    );
  });

  routes.get("/aggregations", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const limit = parseLimit(c.req.query("limit"), 200) ?? 20;
    const eventFilters = parseSharedEventFilters(c);
    const filters = {
      orgId,
      ...eventFilters,
      groupBy: c.req.query("groupBy") as AnalyticsGroupBy | undefined,
      limit,
    };
    const results = await service.aggregate(filters);
    return ok(
      c,
      parseWire(analyticsQueryRouteTable.aggregations.response, results, "analytics aggregations"),
    );
  });

  routes.get("/summary", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const filters = parseSharedEventFilters(c);
    const current = await service.summarize({ ...filters, orgId });
    let comparison: {
      totalEvents: number;
      totalSessions: number;
      totalPeople: number;
      from: string;
      to: string;
    } | null = null;
    if (filters.from && filters.to) {
      const spanMs = Math.max(0, filters.to.getTime() - filters.from.getTime());
      const previousTo = new Date(filters.from.getTime() - 1);
      const previousFrom = new Date(previousTo.getTime() - spanMs);
      const previous = await service.summarize({
        ...filters,
        orgId,
        from: previousFrom,
        to: previousTo,
      });
      comparison = {
        totalEvents: previous.totalEvents,
        totalSessions: previous.totalSessions,
        totalPeople: previous.totalPeople,
        from: previousFrom.toISOString(),
        to: previousTo.toISOString(),
      };
    }
    return ok(
      c,
      parseWire(
        analyticsQueryRouteTable.summary.response,
        { ...current, comparison },
        "analytics summary",
      ),
    );
  });

  routes.get("/conversions", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const { from, to } = dateRangeFromQuery(c);
    const filters = {
      orgId,
      schemaId: c.req.query("schemaId") || undefined,
      variantId: c.req.query("variantId") || undefined,
      from,
      to,
    };
    const results = await service.conversionRates(filters);
    return ok(
      c,
      parseWire(analyticsQueryRouteTable.conversions.response, results, "analytics conversions"),
    );
  });

  routes.post("/segment-events", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const body = await c.req.json();
    const filters = {
      orgId,
      signalCategories: body.signalCategories || undefined,
      from: parseOptionalDate(body.from, "from"),
      to: parseOptionalDate(body.to, "to"),
      limit: parseLimit(body.limit),
    };
    const results = await service.segmentEvents(filters);
    return ok(
      c,
      parseWire(
        analyticsQueryRouteTable.segmentEvents.response,
        results,
        "analytics segment events",
      ),
    );
  });
}
