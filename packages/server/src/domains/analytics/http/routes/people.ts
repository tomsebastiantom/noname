import {
  type AnalyticsPerson,
  analyticsQueryRouteTable,
  analyticsRecentPeopleQuerySchema,
  analyticsSessionsQuerySchema,
} from "@noname/contracts";
import type { Hono } from "hono";
import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import {
  ANALYTICS_SESSIONS_CURSOR_KIND,
  analyticsSessionsFingerprint,
  assertAnalyticsSessionCursorPosition,
  lazyAnalyticsCursorCodec,
} from "../../pagination";
import { parseReplayUserFilter } from "../../replay-user-filter";
import { dateRangeFromQuery } from "../query-filters";
import { denyUnlessAnalyticsView, requireTrustedOrgId } from "../read-guards";
import type { AnalyticsRouteDeps } from "./deps";

function personDto(
  row: {
    userId: string;
    firstSeen: string;
    lastSeen: string;
    sessionCount: number;
    eventCount: number;
  },
  profile: { email: string | null; displayName: string | null } | null | undefined,
): AnalyticsPerson {
  return {
    userId: row.userId,
    userEmail: profile?.email ?? null,
    userDisplayName: profile?.displayName ?? null,
    firstSeen: row.firstSeen,
    lastSeen: row.lastSeen,
    sessionCount: row.sessionCount,
    eventCount: row.eventCount,
  };
}

export function registerAnalyticsPeopleRoutes(routes: Hono, deps: AnalyticsRouteDeps): void {
  const { service } = deps;
  const identity: UserIdentityResolver = deps.replay!.identity;
  const cursorCodec = deps.cursorCodec ?? lazyAnalyticsCursorCodec();

  routes.get("/sessions", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const parsed = analyticsSessionsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 20, maxLimit: 50 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid analytics sessions query",
      );
    }
    const data = parsed.data;
    const search = data.user ? parseReplayUserFilter({ q: data.user }) : null;
    if (data.user && search === null) {
      throw new ValidationError("user", "user must be an email or user ID");
    }
    // Validate the window and page request before the directory lookup: an unknown email
    // must not turn a bad date or cursor into a successful empty page.
    const { from, to } = data.user ? dateRangeFromQuery(c) : { from: undefined, to: undefined };
    let userId = search?.userId;
    const request = parsePageRequest(c, {
      codec: cursorCodec,
      kind: ANALYTICS_SESSIONS_CURSOR_KIND,
      fingerprint: analyticsSessionsFingerprint({
        userId: userId ?? null,
        user: data.user ?? null,
        sessionId: data.sessionId ?? null,
        from: from ?? null,
        to: to ?? null,
      }),
      defaultLimit: 20,
      maxLimit: 50,
    });
    if (search?.userEmail) {
      const resolved = await identity.findIdByEmail(orgId, search.userEmail);
      if (!resolved) {
        return ok(
          c,
          parseWire(
            analyticsQueryRouteTable.sessions.response,
            { items: [], nextCursor: null, person: null },
            "analytics sessions",
          ),
        );
      }
      userId = resolved;
    }
    // A direct session lookup is a journey for that one session regardless of the shared date window;
    // a person lookup is filtered by the window so the session list and the summary counts agree.
    const position =
      request.position === null ? null : assertAnalyticsSessionCursorPosition(request.position);
    const page = await service.listAnalyticsSessions(
      { orgId, userId, sessionId: data.sessionId, from, to },
      {
        limit: request.limit,
        position: position ? { lastTimestamp: position[0], sessionId: position[1] } : null,
      },
    );

    const identities = await service.loadReplaySessionIdentities(
      orgId,
      page.items.map((session) => session.sessionId),
    );
    const personUserId =
      userId ??
      page.items
        .map((session) => identities[session.sessionId]?.userId)
        .find((value): value is string => typeof value === "string" && value.length > 0);

    let person: AnalyticsPerson | null = null;
    if (personUserId) {
      const rows = await service.listAnalyticsPeople({
        orgId,
        userId: personUserId,
        from,
        to,
        limit: 1,
      });
      const row = rows[0];
      if (row) {
        const profile = await identity.resolve(orgId, personUserId);
        person = personDto(row, profile);
      }
    }

    return ok(
      c,
      parseWire(
        analyticsQueryRouteTable.sessions.response,
        {
          items: page.items.map((session) => ({
            ...session,
            userId: identities[session.sessionId]?.userId ?? null,
            identifiedMidSession: identities[session.sessionId]?.identifiedMidSession ?? false,
          })),
          nextCursor: page.nextCursor,
          person,
        },
        "analytics sessions",
      ),
    );
  });

  routes.get("/people", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;
    const parsed = analyticsRecentPeopleQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid analytics people query",
      );
    }
    const { from, to } = dateRangeFromQuery(c);
    const rows = await service.listAnalyticsPeople({ orgId, from, to, limit: 10 });
    const profiles = await identity.resolveMany(
      orgId,
      rows.map((row) => row.userId),
    );
    return ok(
      c,
      parseWire(
        analyticsQueryRouteTable.recentPeople.response,
        { items: rows.map((row) => personDto(row, profiles[row.userId])) },
        "analytics recent people",
      ),
    );
  });
}
