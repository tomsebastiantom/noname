import { describe, expect, it } from "vitest";
import { analyticsErrorsRouteTable, errorIssueSchema } from "./analytics-errors";

const ISSUE = {
  issueId: "a".repeat(64),
  type: "unhandled",
  title: "Payment failed",
  route: "/checkout",
  firstSeen: "2026-12-01T10:00:00.000Z",
  lastSeen: "2026-12-01T11:00:00.000Z",
  reportCount: 3,
  sessionCount: 2,
};

describe("analytics error issue contracts", () => {
  it("uses the shared page envelope and the route descriptors", () => {
    expect(
      analyticsErrorsRouteTable.issues.response.safeParse({ items: [ISSUE], nextCursor: null })
        .success,
    ).toBe(true);
    expect(
      analyticsErrorsRouteTable.issues.response.safeParse({ items: [], total: 0 }).success,
    ).toBe(false);
    expect(analyticsErrorsRouteTable.issues).toMatchObject({
      method: "GET",
      path: "/api/analytics/errors",
    });
    expect(analyticsErrorsRouteTable.issue).toMatchObject({
      method: "GET",
      path: "/api/analytics/errors/:issueId",
    });
  });

  it("requires a SHA-256 issue id and non-negative counts", () => {
    expect(errorIssueSchema.safeParse(ISSUE).success).toBe(true);
    expect(errorIssueSchema.safeParse({ ...ISSUE, issueId: "not-a-fingerprint" }).success).toBe(
      false,
    );
    expect(errorIssueSchema.safeParse({ ...ISSUE, sessionCount: -1 }).success).toBe(false);
  });
});
