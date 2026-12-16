import { analyticsQueryRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import { registerAnalyticsQueryRoutes } from "./query";

/**
 * Route-level contract tests for the analytics query surface (CON-03).
 *
 * The contract tests in `@noname/contracts` pin the shapes; these drive the real handlers, which is the difference between "the
 * schema exists" and "a drifted response is rejected by the route".
 *
 * They are **green on the parent commit** — the routes already parsed by then — so they are a regression guard, not closure
 * evidence: §48's shape-pin arm applies, and this comment states it rather than claiming otherwise.
 */
vi.mock("../read-guards", () => ({
  denyUnlessAnalyticsView: vi.fn(async () => null),
  requireTrustedOrgId: vi.fn(() => "org-1"),
}));

const EVENT = {
  eventId: "evt-1",
  orgId: "org-1",
  eventType: "page_view",
  eventSource: "frontend",
  timestamp: new Date("2026-11-30T10:00:00.000Z"),
  sessionId: "sess-1",
  schemaId: null,
  variantId: null,
  meta: { path: "/" },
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
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAnalyticsQueryRoutes(routes, { service } as never);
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
});

describe("analytics query routes satisfy their descriptors", () => {
  it("serializes an event's timestamp before validating it", async () => {
    const routes = app({
      listEvents: vi.fn(async () => ({ items: [EVENT], nextCursor: null })),
    });

    const response = await routes.request("/events");
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(analyticsQueryRouteTable.events.response.safeParse(payload).success).toBe(true);
    const page = payload as { items: Array<Record<string, unknown>>; nextCursor: string | null };
    expect(Object.keys(page).sort()).toEqual(["items", "nextCursor"]);
    expect(page.items[0]?.timestamp).toBe("2026-11-30T10:00:00.000Z");
    expect(page.nextCursor).toBeNull();
  });

  it("answers aggregations and conversions with their declared shapes", async () => {
    const aggregations = app({ aggregate: vi.fn(async () => [{ key: "page_view", count: 3 }]) });
    const conversions = app({
      conversionRates: vi.fn(async () => [
        { variantId: "variant-1", impressions: 10, conversions: 4, rate: 0.4 },
      ]),
    });

    const aggregationsResponse = await aggregations.request("/aggregations");
    expect(
      analyticsQueryRouteTable.aggregations.response.safeParse(await data(aggregationsResponse))
        .success,
    ).toBe(true);

    const conversionsResponse = await conversions.request("/conversions");
    expect(
      analyticsQueryRouteTable.conversions.response.safeParse(await data(conversionsResponse))
        .success,
    ).toBe(true);
  });

  it("answers segment events with clusters and a total", async () => {
    const routes = app({
      segmentEvents: vi.fn(async () => ({
        clusters: [{ ...EVENT, count: 2, avgMeta: { durationMs: 12 } }],
        totalEvents: 2,
      })),
    });

    const response = await routes.request("/segment-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(
      analyticsQueryRouteTable.segmentEvents.response.safeParse(await data(response)).success,
    ).toBe(true);
  });

  it("rejects an event whose source the contract does not declare", async () => {
    // The parent returned this row unvalidated with a 200.
    const routes = app({
      listEvents: vi.fn(async () => ({
        items: [{ ...EVENT, eventSource: "edge" }],
        nextCursor: null,
      })),
    });

    const response = await routes.request("/events");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });

  it("rejects a conversion rate above one", async () => {
    const routes = app({
      conversionRates: vi.fn(async () => [
        { variantId: null, impressions: 10, conversions: 4, rate: 1.4 },
      ]),
    });

    const response = await routes.request("/conversions");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});
