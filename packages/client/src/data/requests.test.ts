import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchRequests, fetchRequestTrace } from "./requests";

const TRACE = "a".repeat(32);
const SESSION = "11111111-1111-4111-8111-111111111111";
const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-02T00:00:00.000Z";

const SUMMARY = {
  traceId: TRACE,
  rootSpanId: "b".repeat(16),
  rootName: "POST /api/checkout",
  rootService: "noname-server",
  route: "/api/checkout",
  outcome: "error",
  status: "error",
  startTime: "2026-12-01T10:03:00.000Z",
  durationMs: 2400,
  spanCount: 2,
  sessionId: SESSION,
  userId: "user-1",
  requestId: "req-1",
};

const DETAIL = {
  summary: SUMMARY,
  spans: [
    {
      spanId: "b".repeat(16),
      parentSpanId: null,
      depth: 0,
      startOffsetMs: 0,
      durationMs: 2400,
      service: "noname-server",
      kind: "server",
      name: "POST /api/checkout",
      status: "error",
      outcome: "error",
      route: "/api/checkout",
      requestId: "req-1",
      sessionId: SESSION,
      attributes: { "db.operation": "INSERT" },
    },
  ],
  truncated: false,
  spanCount: 2,
};

function respondWith(body: unknown, status = 200) {
  const fetchMock = vi.fn(
    async (..._args: unknown[]) => new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Requests data queries", () => {
  it("builds the /api/observability/requests URL with every filter and parses the page", async () => {
    const fetchMock = respondWith({
      data: { items: [SUMMARY], nextCursor: "n2", previousCursor: "p1" },
    });
    await expect(
      fetchRequests(
        {
          from: FROM,
          to: TO,
          outcome: "rejected",
          route: "/api/cart",
          minDurationMs: 10,
          maxDurationMs: 500,
          traceId: TRACE,
          sessionId: SESSION,
        },
        { cursor: "cursor-1", limit: 25 },
      ),
    ).resolves.toMatchObject({ items: [SUMMARY], nextCursor: "n2", previousCursor: "p1" });
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/api/observability/requests?");
    expect(url).toContain("outcome=rejected");
    expect(url).toContain("route=%2Fapi%2Fcart");
    expect(url).toContain("minDurationMs=10");
    expect(url).toContain("maxDurationMs=500");
    expect(url).toContain(`traceId=${TRACE}`);
    expect(url).toContain(`sessionId=${SESSION}`);
    expect(url).toContain("cursor=cursor-1");
    expect(url).toContain("limit=25");
    expect(url).not.toContain("/api/analytics/traces");
  });

  it("parses trace detail, forwards the optional window and maps 404 to null", async () => {
    const fetchMock = respondWith({ data: DETAIL });
    await expect(fetchRequestTrace(TRACE, { from: FROM, to: TO })).resolves.toEqual(DETAIL);
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain(`/api/observability/requests/${TRACE}?`);
    expect(url).toContain("from=2026-12-01T00%3A00%3A00.000Z");
    respondWith(null, 404);
    await expect(fetchRequestTrace(TRACE)).resolves.toBeNull();
  });

  it("rejects a detail whose span leaks an unknown shape", async () => {
    respondWith({ data: { ...DETAIL, spans: [{ ...DETAIL.spans[0], url: "https://leak" }] } });
    await expect(fetchRequestTrace(TRACE)).rejects.toThrow();
  });
});
