import { analyticsErrorsRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { registerAnalyticsErrorRoutes } from "./errors";

vi.mock("../read-guards", () => ({
  denyUnlessAnalyticsView: vi.fn(async () => null),
  requireTrustedOrgId: vi.fn(() => "org-1"),
}));

import * as readGuards from "../read-guards";

const ISSUE_ID = "a".repeat(64);
const ISSUE = {
  issueId: ISSUE_ID,
  type: "unhandled",
  title: "Payment failed",
  route: "/checkout",
  firstSeen: "2026-12-01T10:00:00.000Z",
  lastSeen: "2026-12-01T11:00:00.000Z",
  reportCount: 3,
  sessionCount: 2,
};
const OCCURRENCE_EVENT = {
  eventId: "evt-1",
  orgId: "org-1",
  eventType: "frontend.error",
  eventSource: "frontend",
  timestamp: new Date("2026-12-01T11:00:00.000Z"),
  sessionId: "sess-1",
  schemaId: null,
  variantId: null,
  meta: {
    type: "unhandled",
    message: "Payment failed",
    stack: "Error: failed\n at submit (/main.js:1:1)",
    url: "https://shop.example/checkout?token=secret",
    errorRoute: "/checkout",
    traceId: "trace-1",
    spanId: "span-1",
    count: 2,
    userAgent: "Chrome",
  },
  audienceKey: null,
  audienceDefinitionVersion: null,
  bindingId: null,
  bindingVersion: null,
  decisionId: null,
  pageKey: null,
  locale: null,
};

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  registerAnalyticsErrorRoutes(routes, { service } as never);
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

describe("analytics error issue routes", () => {
  it("lists grouped issues through the shared cursor contract and passes filters", async () => {
    const listErrorIssues = vi.fn(async () => ({ items: [ISSUE], nextCursor: null }));
    const routes = app({ listErrorIssues });

    const response = await routes.request(
      "/errors?from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z&q=pay&type=unhandled",
    );
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(analyticsErrorsRouteTable.issues.response.safeParse(payload).success).toBe(true);
    expect(listErrorIssues).toHaveBeenCalledWith(
      {
        orgId: "org-1",
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-02T00:00:00.000Z"),
        q: "pay",
        type: "unhandled",
        route: undefined,
      },
      { limit: 25, position: null },
    );
  });

  it("returns a named pagination refusal for an invalid limit", async () => {
    const routes = app({ listErrorIssues: vi.fn() });
    const response = await routes.request("/errors?limit=0");
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code?: string }).code).toBe("INVALID_PAGE_LIMIT");
  });

  it("returns the issue detail with sanitized occurrence evidence", async () => {
    const routes = app({
      listErrorIssues: vi.fn(async () => ({ items: [ISSUE], nextCursor: null })),
      query: vi.fn(async () => [OCCURRENCE_EVENT]),
    });

    const response = await routes.request(`/errors/${ISSUE_ID}?limit=10`);
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(analyticsErrorsRouteTable.issue.response.safeParse(payload).success).toBe(true);
    const detail = payload as {
      issue: { title: string };
      occurrences: Array<{
        url: string | null;
        traceId: string | null;
        count: number;
        message: string;
      }>;
    };
    expect(detail.issue.title).toBe("Payment failed");
    expect(detail.occurrences[0]).toMatchObject({
      url: "https://shop.example/checkout",
      traceId: "trace-1",
      count: 2,
      message: "Payment failed",
    });
  });

  it("refuses a malformed issue id and reports a missing issue", async () => {
    const routes = app({
      listErrorIssues: vi.fn(async () => ({ items: [], nextCursor: null })),
      query: vi.fn(),
    });

    const malformed = await routes.request("/errors/not-a-fingerprint");
    expect(malformed.status).toBe(400);

    const missing = await routes.request(`/errors/${ISSUE_ID}`);
    expect(missing.status).toBe(404);
  });

  it("returns the read guard's refusal without hitting storage", async () => {
    const listErrorIssues = vi.fn();
    vi.mocked(readGuards.denyUnlessAnalyticsView).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    );
    const routes = app({ listErrorIssues });

    const response = await routes.request("/errors");
    expect(response.status).toBe(403);
    expect(listErrorIssues).not.toHaveBeenCalled();
  });

  it("scrubs inline secrets and reports the nil session as absent", async () => {
    const routes = app({
      listErrorIssues: vi.fn(async () => ({ items: [ISSUE], nextCursor: null })),
      query: vi.fn(async () => [
        {
          ...OCCURRENCE_EVENT,
          sessionId: "00000000-0000-0000-0000-000000000000",
          meta: {
            ...OCCURRENCE_EVENT.meta,
            message: "Payment failed token=abc123 jane@example.com",
            stack: "Error: failed token=stack-secret",
            url: "https://shop.example/checkout?token=url-secret",
          },
        },
      ]),
    });

    const response = await routes.request(`/errors/${ISSUE_ID}`);
    const payload = await data(response);
    const detail = payload as {
      occurrences: Array<{ sessionId: string; message: string; stack: string; url: string }>;
    };
    expect(detail.occurrences[0]).toMatchObject({
      sessionId: "",
      message: "Payment failed token=<redacted> <email>",
      stack: "Error: failed token=<redacted>",
      url: "https://shop.example/checkout",
    });
  });
});
