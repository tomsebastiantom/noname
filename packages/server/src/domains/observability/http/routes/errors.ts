import {
  ERROR_ISSUE_FINGERPRINT_RE,
  errorIssueDetailQuerySchema,
  errorIssueStatusQuerySchema,
  errorIssueStatusUpdateSchema,
  errorIssuesQuerySchema,
  observabilityErrorsRouteTable,
} from "@noname/contracts";
import type { Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import { dateRangeFromQuery } from "../../../analytics/http/query-filters";
import { denyUnlessAnalyticsView, requireTrustedOrgId } from "../../../analytics/http/read-guards";
import type { CursorCodec } from "../../../../kernel/http/pagination";
import { ANALYTICS_VIEW_ONLY, resolveObservabilityAccess } from "../access";
import {
  OBSERVABILITY_ERROR_ISSUES_CURSOR_KIND,
  assertErrorIssueCursorPosition,
  errorIssuesFingerprint,
  lazyObservabilityCursorCodec,
} from "../../pagination";
import type { ErrorIssueFilters, ObservabilityErrorService } from "../../ports";

const ISSUE_DEFAULT_LIMIT = 25;
const ISSUE_MAX_LIMIT = 100;

export interface ObservabilityErrorRouteDeps {
  service: ObservabilityErrorService;
  cursorCodec?: CursorCodec;
}

function assertIssueId(issueId: string): void {
  if (!ERROR_ISSUE_FINGERPRINT_RE.test(issueId)) {
    throw new ValidationError("issueId", "issueId must be a 64-character fingerprint");
  }
}

export function registerObservabilityErrorRoutes(
  routes: Hono,
  deps: ObservabilityErrorRouteDeps,
): void {
  const { service } = deps;
  const cursorCodec = deps.cursorCodec ?? lazyObservabilityCursorCodec();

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
        issue?.message ?? "invalid observability errors query",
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
      status: data.status,
      release: data.release,
      service: data.service,
    };
    const request = parsePageRequest(c, {
      codec: cursorCodec,
      kind: OBSERVABILITY_ERROR_ISSUES_CURSOR_KIND,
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
    const page = await service.listIssues(filters, { limit: request.limit, position });
    return ok(
      c,
      parseWire(
        observabilityErrorsRouteTable.issues.response,
        { items: page.items, nextCursor: page.nextCursor },
        "observability error issues",
      ),
    );
  });

  routes.get("/errors/:issueId", async (c) => {
    const resolved = await resolveObservabilityAccess(c, ANALYTICS_VIEW_ONLY);
    if (resolved instanceof Response) return resolved;
    const { orgId, access } = resolved;
    const issueId = c.req.param("issueId");
    assertIssueId(issueId);

    const parsed = errorIssueDetailQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability error detail query",
      );
    }
    const { from, to } = dateRangeFromQuery(c);
    const detail = await service.getIssue(
      orgId,
      issueId,
      {
        from,
        to,
        limit: parsed.data.limit,
      },
      { replay: access.replay, traces: access.traces },
    );
    if (!detail) return notFound(c, "Error issue not found");
    return ok(
      c,
      parseWire(observabilityErrorsRouteTable.issue.response, detail, "observability error issue"),
    );
  });

  routes.patch("/errors/:issueId", async (c) => {
    const denied = await denyUnlessAnalyticsView(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;
    const issueId = c.req.param("issueId");
    assertIssueId(issueId);

    const parsed = errorIssueStatusUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "body",
        issue?.message ?? "invalid error issue status update",
      );
    }
    const query = errorIssueStatusQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      const issue = query.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid observability error status query",
      );
    }
    const { from, to } = dateRangeFromQuery(c);
    const issue = await service.updateStatus(orgId, issueId, parsed.data, { from, to });
    if (!issue) return notFound(c, "Error issue not found");
    return ok(
      c,
      parseWire(
        observabilityErrorsRouteTable.issueStatus.response,
        issue,
        "observability error issue status",
      ),
    );
  });
}
