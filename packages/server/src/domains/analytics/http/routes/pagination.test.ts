import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import type { AnalyticsEventDTO, AnalyticsStorage } from "../../ports";
import { createAnalyticsService } from "../../service";
import { registerAnalyticsQueryRoutes } from "./query";

vi.mock("../read-guards", () => ({
  denyUnlessAnalyticsView: vi.fn(async () => null),
  requireTrustedOrgId: vi.fn(
    (c: { req: { header: (name: string) => string | undefined } }) =>
      c.req.header("x-test-org") ?? "org-1",
  ),
}));

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "33".repeat(32) }],
});

function event(
  eventId: string,
  timestamp: string,
  overrides: Partial<AnalyticsEventDTO> = {},
): AnalyticsEventDTO {
  return {
    eventId,
    orgId: "org-1",
    eventType: "page_view",
    eventSource: "frontend",
    timestamp: new Date(timestamp),
    sessionId: "sess-1",
    schemaId: null,
    variantId: null,
    audienceKey: null,
    audienceDefinitionVersion: null,
    bindingId: null,
    bindingVersion: null,
    decisionId: null,
    pageKey: null,
    locale: null,
    meta: {},
    ...overrides,
  };
}

/**
 * Mirrors the ClickHouse adapter's ordered keyset semantics: timestamp DESC, event id DESC,
 * with a self-contained tuple position and `limit + 1` rows fetched by the service.
 */
function memoryStorage(events: AnalyticsEventDTO[]): AnalyticsStorage {
  return {
    async query(filters) {
      let rows = events.filter(
        (row) =>
          (!filters.orgId || row.orgId === filters.orgId) &&
          (!filters.eventType || row.eventType === filters.eventType) &&
          (!filters.eventSource || row.eventSource === filters.eventSource),
      );
      rows = [...rows].sort((left, right) => {
        const byTime = right.timestamp.getTime() - left.timestamp.getTime();
        if (byTime !== 0) return byTime;
        return left.eventId < right.eventId ? 1 : left.eventId > right.eventId ? -1 : 0;
      });
      if (filters.cursor) {
        const cursorAt = Date.parse(filters.cursor.lastTimestamp);
        const { eventId } = filters.cursor;
        rows = rows.filter((row) => {
          const at = row.timestamp.getTime();
          return at < cursorAt || (at === cursorAt && row.eventId < eventId);
        });
      }
      return rows.slice(0, filters.limit ?? 100);
    },
  } as unknown as AnalyticsStorage;
}

function app(events: AnalyticsEventDTO[]) {
  const service = createAnalyticsService(
    memoryStorage(events),
    { add: vi.fn(), addBulk: vi.fn() } as never,
    { cursorCodec: TEST_CURSOR_CODEC },
  );
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerAnalyticsQueryRoutes(routes, {
    service,
    cursorCodec: TEST_CURSOR_CODEC,
  } as never);
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json(
        { error: error.message, code: error.code, details: error.details },
        error.httpStatus,
      );
    }
    throw error;
  });
  return routes;
}

interface PageBody {
  items: Array<{ eventId: string }>;
  nextCursor: string | null;
}

async function readPage(response: Response): Promise<PageBody> {
  expect(response.status).toBe(200);
  const body = (await response.json()) as { data: PageBody };
  expect(Object.keys(body.data).sort()).toEqual(["items", "nextCursor"]);
  return body.data;
}

async function walk(routes: Hono, limit: number, query = ""): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let index = 0; index < 20; index += 1) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    for (const [key, value] of new URLSearchParams(query)) params.set(key, value);
    const page = await readPage(await routes.request(`/events?${params}`));
    ids.push(...page.items.map((item) => item.eventId));
    cursor = page.nextCursor;
    if (!cursor) return ids;
  }
  throw new Error("event walk did not terminate");
}

const SEED = [
  event("e1", "2026-12-04T12:00:00.000Z"),
  event("e0", "2026-12-04T12:00:00.000Z"),
  event("e2", "2026-12-04T11:00:00.000Z"),
  event("e3", "2026-12-04T10:00:00.000Z"),
  event("other-org", "2026-12-04T13:00:00.000Z", { orgId: "org-2" }),
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/analytics/events cursor pages", () => {
  it("walks tied timestamps at limits 1 and 2 without gaps, duplicates or another org's rows", async () => {
    const routes = app(SEED);
    const expected = ["e1", "e0", "e2", "e3"];
    expect(await walk(routes, 1)).toEqual(expected);
    expect(await walk(routes, 2)).toEqual(expected);

    const org2 = await routes.request("/events", { headers: { "x-test-org": "org-2" } });
    const page = await readPage(org2);
    expect(page.items.map((item) => item.eventId)).toEqual(["other-org"]);
  });

  it("keeps the keyset position self-contained when the boundary row is deleted", async () => {
    const events = [...SEED];
    const routes = app(events);
    const first = await readPage(await routes.request("/events?limit=2"));
    expect(first.items.map((item) => item.eventId)).toEqual(["e1", "e0"]);
    expect(first.nextCursor).toEqual(expect.any(String));

    // Delete the row the cursor was built from; the next page still starts after it.
    events.splice(
      events.findIndex((row) => row.eventId === "e0"),
      1,
    );
    const next = await readPage(
      await routes.request(`/events?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`),
    );
    expect(next.items.map((item) => item.eventId)).toEqual(["e2", "e3"]);
    expect(next.nextCursor).toBeNull();
  });

  it("continues from the same position when only limit changes", async () => {
    const routes = app(SEED);
    const first = await readPage(await routes.request("/events?limit=1"));
    expect(first.items.map((item) => item.eventId)).toEqual(["e1"]);
    const rest = await readPage(
      await routes.request(`/events?limit=3&cursor=${encodeURIComponent(first.nextCursor!)}`),
    );
    expect(rest.items.map((item) => item.eventId)).toEqual(["e0", "e2", "e3"]);
    expect(rest.nextCursor).toBeNull();
  });

  it("refuses a cursor after its filters or tenant change with named 400s", async () => {
    const routes = app(SEED);
    const first = await readPage(await routes.request("/events?limit=1"));
    const cursor = encodeURIComponent(first.nextCursor!);

    const filtered = await routes.request(`/events?eventType=conversion&cursor=${cursor}`);
    expect(filtered.status).toBe(400);
    expect(await filtered.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { field: "cursor", reason: "wrong_query" },
    });

    const otherOrg = await routes.request(`/events?cursor=${cursor}`, {
      headers: { "x-test-org": "org-2" },
    });
    expect(otherOrg.status).toBe(400);
    expect(await otherOrg.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { reason: "wrong_query" },
    });
  });

  it("rejects invalid limits, legacy offset, malformed and tampered cursors", async () => {
    const routes = app(SEED);
    for (const query of ["limit=0", "limit=-1", "limit=1.5", "limit=abc"]) {
      const response = await routes.request(`/events?${query}`);
      expect(response.status, query).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_PAGE_LIMIT" });
    }

    const legacy = await routes.request("/events?offset=1");
    expect(legacy.status).toBe(400);

    const malformed = await routes.request("/events?cursor=not-a-token");
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ code: "INVALID_CURSOR" });

    const first = await readPage(await routes.request("/events?limit=1"));
    const token = first.nextCursor!;
    const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    const rejected = await routes.request(`/events?cursor=${encodeURIComponent(tampered)}`);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: "INVALID_CURSOR" });
  });

  it("caps an oversized limit at the shared maximum", async () => {
    const routes = app(SEED);
    const response = await routes.request("/events?limit=999");
    const page = await readPage(response);
    expect(page.items).toHaveLength(4);
    expect(page.nextCursor).toBeNull();
  });

  it("keeps a validation error for a non-page query field", async () => {
    const routes = app(SEED);
    const response = await routes.request("/events?eventSource=edge");
    expect(response.status).toBe(400);
    expect((await response.json()) as { code?: string }).toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });
});
