import { observabilityErrorsRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { registerObservabilityErrorRoutes } from "./errors";

vi.mock("../../../analytics/http/read-guards", () => ({
  denyUnlessAnalyticsView: vi.fn(async () => null),
  requireTrustedOrgId: vi.fn(() => "org-1"),
}));
vi.mock("../access", () => ({
  ANALYTICS_VIEW_ONLY: ["analytics:view"],
  resolveObservabilityAccess: vi.fn(async () => ({
    orgId: "org-1",
    access: { analytics: true, replay: true, traces: true },
  })),
}));

import * as readGuards from "../../../analytics/http/read-guards";

const ISSUE_ID = "a".repeat(64);
const ISSUE = {
  issueId: ISSUE_ID,
  status: "open" as const,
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
  source: "browser" as const,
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
const DETAIL = { issue: ISSUE, occurrences: [OCCURRENCE] };

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  registerObservabilityErrorRoutes(routes, { service } as never);
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return routes;
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readGuards.denyUnlessAnalyticsView).mockResolvedValue(null);
  vi.mocked(readGuards.requireTrustedOrgId).mockReturnValue("org-1");
});

describe("observability error issue routes", () => {
  it("lists issues through the shared cursor contract and passes every filter", async () => {
    const listIssues = vi.fn(async () => ({ items: [ISSUE], nextCursor: null }));
    const routes = app({ listIssues });

    const response = await routes.request(
      "/errors?from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z&q=pay&type=unhandled&status=resolved&release=r2&service=web",
    );
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(observabilityErrorsRouteTable.issues.response.safeParse(payload).success).toBe(true);
    expect(listIssues).toHaveBeenCalledWith(
      {
        orgId: "org-1",
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-02T00:00:00.000Z"),
        q: "pay",
        type: "unhandled",
        route: undefined,
        status: "resolved",
        release: "r2",
        service: "web",
      },
      { limit: 25, position: null },
    );
  });

  it("returns a named pagination refusal for an invalid limit", async () => {
    const routes = app({ listIssues: vi.fn() });
    const response = await routes.request("/errors?limit=0");
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code?: string }).code).toBe("INVALID_PAGE_LIMIT");
  });

  it("returns issue state plus ClickHouse occurrence evidence", async () => {
    const getIssue = vi.fn(async () => DETAIL);
    const routes = app({ getIssue });
    const response = await routes.request(
      `/errors/${ISSUE_ID}?limit=10&from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z`,
    );
    const payload = await data(response);
    expect(response.status).toBe(200);
    expect(observabilityErrorsRouteTable.issue.response.safeParse(payload).success).toBe(true);
    expect(getIssue).toHaveBeenCalledWith(
      "org-1",
      ISSUE_ID,
      {
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-02T00:00:00.000Z"),
        limit: 10,
      },
      { replay: true, traces: true },
    );
    expect(payload).toMatchObject({
      issue: { title: "Payment failed", occurrenceCount: 7, status: "open" },
      occurrences: [{ occurrenceId: OCCURRENCE.occurrenceId, count: 2, release: "r2" }],
    });
  });

  it("refuses a malformed issue id and reports a missing issue", async () => {
    const routes = app({ getIssue: vi.fn(async () => null) });
    const malformed = await routes.request("/errors/not-a-fingerprint");
    expect(malformed.status).toBe(400);
    const missing = await routes.request(`/errors/${ISSUE_ID}`);
    expect(missing.status).toBe(404);
  });

  it("PATCHes resolve, reopen and snooze status transitions", async () => {
    const updateStatus = vi.fn(
      async (
        _org: string,
        _id: string,
        update: { status: string },
        _window: { from?: Date; to?: Date },
      ) => ({
        ...ISSUE,
        status: update.status,
        snoozedUntil: update.status === "snoozed" ? "2026-12-02T12:00:00.000Z" : null,
      }),
    );
    const routes = app({ updateStatus });

    const resolved = await routes.request(
      `/errors/${ISSUE_ID}?from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "resolved" }),
      },
    );
    expect(resolved.status).toBe(200);
    expect(
      observabilityErrorsRouteTable.issueStatus.response.safeParse(await data(resolved)).success,
    ).toBe(true);
    expect(updateStatus).toHaveBeenLastCalledWith(
      "org-1",
      ISSUE_ID,
      { status: "resolved" },
      {
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-02T00:00:00.000Z"),
      },
    );

    const snoozed = await routes.request(`/errors/${ISSUE_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "snoozed", snoozedUntil: "2026-12-02T12:00:00.000Z" }),
    });
    expect(snoozed.status).toBe(200);
    expect(updateStatus).toHaveBeenLastCalledWith(
      "org-1",
      ISSUE_ID,
      {
        status: "snoozed",
        snoozedUntil: "2026-12-02T12:00:00.000Z",
      },
      { from: undefined, to: undefined },
    );

    const invalid = await routes.request(`/errors/${ISSUE_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "snoozed" }),
    });
    expect(invalid.status).toBe(400);
    expect(updateStatus).toHaveBeenCalledTimes(2);

    const missing = app({ updateStatus: vi.fn(async () => null) });
    const notFound = await missing.request(`/errors/${ISSUE_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "open" }),
    });
    expect(notFound.status).toBe(404);
  });

  it("returns the read guard's refusal without hitting storage", async () => {
    const listIssues = vi.fn();
    vi.mocked(readGuards.denyUnlessAnalyticsView).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    );
    const routes = app({ listIssues });
    const response = await routes.request("/errors");
    expect(response.status).toBe(403);
    expect(listIssues).not.toHaveBeenCalled();
  });
});
