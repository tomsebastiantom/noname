import {
  ERROR_ISSUE_FINGERPRINT_RE,
  analyticsErrorsRouteTable,
  errorIssueDetailQuerySchema,
  errorIssuesQuerySchema,
} from "@noname/contracts";
import type { Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import {
  ANALYTICS_ERROR_ISSUES_CURSOR_KIND,
  assertErrorIssueCursorPosition,
  errorIssuesFingerprint,
  lazyAnalyticsCursorCodec,
} from "../../pagination";
import type { ErrorIssueFilters } from "../../ports";
import { errorRouteFromUrl, sanitizeErrorText, sanitizeErrorUrl } from "../../error-issues";
import { dateRangeFromQuery } from "../query-filters";
import { denyUnlessAnalyticsView, requireTrustedOrgId } from "../read-guards";
import type { AnalyticsRouteDeps } from "./deps";

const ISSUE_DEFAULT_LIMIT = 25;
const ISSUE_MAX_LIMIT = 100;
const NOT_A_SESSION = "00000000-0000-0000-0000-000000000000";

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function redactedMessage(value: unknown): string {
  return sanitizeErrorText(value, 500);
}

function redactedStack(value: unknown): string {
  return sanitizeErrorText(value, 4000);
}

function reportCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return 1;
  return Math.max(1, Math.trunc(value));
}

export function registerAnalyticsErrorRoutes(routes: Hono, deps: AnalyticsRouteDeps): void {
  const { service } = deps;
  const cursorCodec = deps.cursorCodec ?? lazyAnalyticsCursorCodec();

  routes.get("/errors", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const parsed = errorIssuesQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, {
          defaultLimit: ISSUE_DEFAULT_LIMIT,
          maxLimit: ISSUE_MAX_LIMIT,
        });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid analytics errors query",
      );
    }
    const data = parsed.data;
    const { from, to } = dateRangeFromQuery(c);
    const filters: ErrorIssueFilters = {
      orgId,
      from,
      to,
      q: data.q,
      type: data.type,
      route: data.route,
    };
    const request = parsePageRequest(c, {
      codec: cursorCodec,
      kind: ANALYTICS_ERROR_ISSUES_CURSOR_KIND,
      fingerprint: errorIssuesFingerprint(filters),
      defaultLimit: ISSUE_DEFAULT_LIMIT,
      maxLimit: ISSUE_MAX_LIMIT,
    });
    const position =
      request.position === null
        ? null
        : (() => {
            const [lastSeen, issueId] = assertErrorIssueCursorPosition(request.position);
            return { lastSeen, issueId };
          })();
    const page = await service.listErrorIssues(filters, { limit: request.limit, position });
    return ok(
      c,
      parseWire(
        analyticsErrorsRouteTable.issues.response,
        { items: page.items, nextCursor: page.nextCursor },
        "analytics error issues",
      ),
    );
  });

  routes.get("/errors/:issueId", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const issueId = c.req.param("issueId");
    if (!ERROR_ISSUE_FINGERPRINT_RE.test(issueId)) {
      throw new ValidationError("issueId", "issueId must be a 64-character fingerprint");
    }
    const parsed = errorIssueDetailQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid analytics error detail query",
      );
    }
    const data = parsed.data;
    const { from, to } = dateRangeFromQuery(c);
    const filters: ErrorIssueFilters = { orgId, from, to, issueFingerprint: issueId };
    const issuePage = await service.listErrorIssues(filters, { limit: 1, position: null });
    const issue = issuePage.items[0];
    if (!issue) return notFound(c, "Error issue not found");

    const events = await service.query({
      orgId,
      eventType: "frontend.error",
      issueFingerprint: issueId,
      from,
      to,
      order: "desc",
      limit: data.limit,
    });
    const occurrences = events.map((event) => {
      const meta = event.meta;
      const url = sanitizeErrorUrl(meta.url);
      const sessionId = event.sessionId === NOT_A_SESSION ? "" : event.sessionId;
      return {
        eventId: event.eventId,
        timestamp: event.timestamp.toISOString(),
        sessionId,
        traceId: nonEmptyString(meta.traceId),
        spanId: nonEmptyString(meta.spanId),
        type: nonEmptyString(meta.type) ?? "error",
        message: redactedMessage(meta.message),
        stack: redactedStack(meta.stack),
        url,
        userAgent: nonEmptyString(meta.userAgent),
        route: nonEmptyString(meta.errorRoute) ?? errorRouteFromUrl(url),
        count: reportCount(meta.count),
      };
    });
    return ok(
      c,
      parseWire(
        analyticsErrorsRouteTable.issue.response,
        { issue, occurrences },
        "analytics error issue",
      ),
    );
  });
}
