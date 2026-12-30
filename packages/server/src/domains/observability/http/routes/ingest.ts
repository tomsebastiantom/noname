import { analyticsIngestRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { ERROR_SERVICE_WEB } from "../../../../kernel/errors/error-identity";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created } from "../../../../kernel/http/respond";
import { getUserId, requireHeaderOrgId } from "../../../../platform/org";
import { parseErrorIngest } from "../../../analytics/browser-ingest";
import { browserReportTimestamp } from "../../occurrence";
import type { ObservabilityErrorService } from "../../ports";

function recordField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const TRACE_ID_RE = /^[0-9a-f]{32}$/i;
const SPAN_ID_RE = /^[0-9a-f]{16}$/i;
const ALL_ZERO = /^0+$/;
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;

function w3cId(value: unknown, pattern: RegExp): string {
  const candidate = recordField(value).trim();
  if (!pattern.test(candidate) || ALL_ZERO.test(candidate)) return "";
  return candidate.toLowerCase();
}

function safeRequestId(value: unknown): string {
  const candidate = recordField(value).trim();
  return REQUEST_ID_RE.test(candidate) ? candidate : "";
}

/**
 * Browser error reports write directly to the occurrence store. Browser-supplied org, user,
 * release, environment, service and identity are never honored: org comes from the trusted edge
 * header, user from the verified edge actor, and release/environment/service are server-owned.
 */
export function registerObservabilityErrorIngestRoutes(
  routes: Hono,
  service: ObservabilityErrorService,
): void {
  routes.post("/error", async (c) => {
    const body = await c.req.json();
    const { reports } = parseErrorIngest(body);
    const orgId = requireHeaderOrgId(c);
    if (orgId instanceof Response) return orgId;
    const userId = getUserId(c);
    const now = new Date();
    for (const report of reports) {
      await service.record({
        source: "browser",
        orgId,
        userId,
        sessionId: recordField(report.sessionId),
        occurrenceId: recordField(report.errorId),
        traceId: w3cId(report.traceId, TRACE_ID_RE),
        spanId: w3cId(report.spanId, SPAN_ID_RE),
        requestId: safeRequestId(report.requestId),
        timestamp: browserReportTimestamp(report.timestamp, now),
        service: ERROR_SERVICE_WEB,
        route: recordField(report.url),
        url: recordField(report.url),
        type: recordField(report.type),
        message: recordField(report.message),
        stack: recordField(report.stack),
        breadcrumbs: report.breadcrumbs,
        tags: report.tags,
        userAgent: recordField(report.userAgent),
        count: typeof report.count === "number" ? report.count : 1,
      });
    }
    return created(
      c,
      parseWire(
        analyticsIngestRouteTable.reports.response,
        { accepted: reports.length },
        "analytics report ingest",
      ),
    );
  });
}
