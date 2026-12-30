import { describe, expect, it } from "vitest";
import {
  errorIssueSchema,
  errorIssueStatusQuerySchema,
  errorIssueStatusUpdateSchema,
  errorIssuesQuerySchema,
  errorOccurrenceSchema,
  observabilityErrorsRouteTable,
} from "./observability-errors";

const ISSUE_ID = "a".repeat(64);
const ISSUE = {
  issueId: ISSUE_ID,
  status: "open",
  snoozedUntil: null,
  title: "Payment failed",
  type: "unhandled",
  route: "/checkout",
  service: "web",
  firstSeen: "2026-12-01T10:00:00.000Z",
  lastSeen: "2026-12-01T11:00:00.000Z",
  firstRelease: "r1",
  lastRelease: "r2",
  occurrenceCount: 7,
  sessionCount: 3,
};
const OCCURRENCE = {
  occurrenceId: "11111111-2222-4333-8444-555555555555",
  issueId: ISSUE_ID,
  timestamp: "2026-12-01T11:00:00.000Z",
  sessionId: "sess-1",
  userId: "user-1",
  traceId: "trace-1",
  spanId: "span-1",
  requestId: "req-1",
  service: "web",
  source: "browser",
  type: "unhandled",
  httpStatus: null,
  message: "Payment failed",
  stack: "Error: failed",
  url: "https://shop.example/checkout",
  userAgent: "Chrome",
  breadcrumbs: [],
  tags: {},
  route: "/checkout",
  release: "r2",
  environment: "test",
  count: 2,
};

describe("observability error contracts", () => {
  it("describes the target API paths with no analytics alias", () => {
    expect(observabilityErrorsRouteTable.issues).toMatchObject({
      method: "GET",
      path: "/api/observability/errors",
    });
    expect(observabilityErrorsRouteTable.issue).toMatchObject({
      method: "GET",
      path: "/api/observability/errors/:issueId",
    });
    expect(observabilityErrorsRouteTable.issueStatus).toMatchObject({
      method: "PATCH",
      path: "/api/observability/errors/:issueId",
    });
    expect(JSON.stringify(observabilityErrorsRouteTable)).not.toContain("/api/analytics/errors");
  });

  it("accepts the state-bearing issue and validates status/counts", () => {
    expect(errorIssueSchema.safeParse(ISSUE).success).toBe(true);
    expect(errorIssueSchema.safeParse({ ...ISSUE, status: "muted" }).success).toBe(false);
    expect(errorIssueSchema.safeParse({ ...ISSUE, occurrenceCount: -1 }).success).toBe(false);
    expect(errorIssueSchema.safeParse({ ...ISSUE, issueId: "not-a-fingerprint" }).success).toBe(
      false,
    );
  });

  it("parses status/release/service filters and keeps unknown filters strict", () => {
    const parsed = errorIssuesQuerySchema.safeParse({
      status: "snoozed",
      release: "r2",
      service: "api",
      limit: "25",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toMatchObject({ status: "snoozed", release: "r2", service: "api" });
    }
    expect(errorIssuesQuerySchema.safeParse({ status: "muted" }).success).toBe(false);
    expect(errorIssuesQuerySchema.safeParse({ owner: "me" }).success).toBe(false);
  });

  it("requires a snooze end for snoozed and forbids it for open/resolved", () => {
    expect(
      errorIssueStatusUpdateSchema.safeParse({
        status: "snoozed",
        snoozedUntil: "2026-12-02T12:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(errorIssueStatusUpdateSchema.safeParse({ status: "snoozed" }).success).toBe(false);
    expect(errorIssueStatusUpdateSchema.safeParse({ status: "resolved" }).success).toBe(true);
    expect(
      errorIssueStatusUpdateSchema.safeParse({
        status: "resolved",
        snoozedUntil: "2026-12-02T12:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      errorIssueStatusQuerySchema.safeParse({
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-02T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(errorIssueStatusQuerySchema.safeParse({ limit: "10" }).success).toBe(false);
  });

  it("describes one sanitized occurrence shape for all sources", () => {
    expect(errorOccurrenceSchema.safeParse(OCCURRENCE).success).toBe(true);
    expect(
      errorOccurrenceSchema.safeParse({
        ...OCCURRENCE,
        sessionId: null,
        traceId: null,
        spanId: null,
        requestId: null,
      }).success,
    ).toBe(true);
    expect(errorOccurrenceSchema.safeParse({ ...OCCURRENCE, source: "worker" }).success).toBe(true);
    expect(errorOccurrenceSchema.safeParse({ ...OCCURRENCE, source: "edge" }).success).toBe(false);
    expect(errorOccurrenceSchema.safeParse({ ...OCCURRENCE, count: 0 }).success).toBe(false);
    expect(errorOccurrenceSchema.safeParse({ ...OCCURRENCE, httpStatus: 500 }).success).toBe(true);
  });
});
