import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchSession,
  fetchSessionErrors,
  fetchSessionRequests,
  fetchSessions,
  fetchSessionTimeline,
} from "./sessions";

const SESSION = "11111111-1111-4111-8111-111111111111";
const TRACE = "a".repeat(32);
const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-02T00:00:00.000Z";

const SUMMARY = {
  sessionId: SESSION,
  userId: "user-1",
  userEmail: "jane@example.com",
  userDisplayName: "Jane Doe",
  firstTimestamp: "2026-12-01T10:00:00.000Z",
  lastTimestamp: "2026-12-01T10:05:00.000Z",
  durationMs: 300000,
  eventCount: 2,
  pageCount: 1,
  errorCount: 1,
  requestCount: 3,
  hasRecording: true,
};

const DETAIL = {
  session: SUMMARY,
  window: { from: FROM, to: TO },
  sections: { timeline: true, errors: true, requests: true, replay: true },
  replay: {
    retention: {
      retentionDays: 30,
      maxBytes: 1024 ** 3,
      source: "default",
      state: "ok",
      updatedAt: null,
    },
    chunkCount: 1,
    expiredChunkCount: 0,
    chunks: [
      {
        eventId: "evt-1",
        timestamp: "2026-12-01T10:00:00.000Z",
        storageKey: "replays/org-1/s1/chunk.json.gz",
        bytes: 512,
        expired: false,
      },
    ],
  },
};

const TIMELINE_ENTRY = {
  kind: "event",
  id: "evt-1",
  timestamp: "2026-12-01T10:00:00.000Z",
  eventType: "page_view",
  pageKey: "/checkout",
  meta: {},
};

const OCCURRENCE = {
  occurrenceId: "occ-1",
  issueId: "a".repeat(64),
  timestamp: "2026-12-01T10:02:00.000Z",
  sessionId: SESSION,
  userId: "user-1",
  traceId: TRACE,
  spanId: "b".repeat(16),
  requestId: "req-1",
  service: "web",
  source: "browser",
  type: "unhandled",
  httpStatus: 500,
  message: "Payment failed",
  stack: "",
  url: null,
  userAgent: "Chrome",
  breadcrumbs: [],
  tags: {},
  route: "/checkout",
  release: "dev",
  environment: "test",
  count: 1,
};

const REQUEST = {
  traceId: TRACE,
  rootSpanId: "b".repeat(16),
  rootName: "POST /api/checkout",
  rootService: "noname-server",
  route: "/api/checkout",
  outcome: "error",
  status: "error",
  startTime: "2026-12-01T10:03:00.000Z",
  durationMs: 2400,
  spanCount: 4,
  sessionId: SESSION,
  userId: "user-1",
  requestId: "req-1",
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

describe("Sessions data queries", () => {
  it("builds the /api/observability/sessions URL with the concrete window, search and cursor", async () => {
    const fetchMock = respondWith({
      data: { items: [SUMMARY], nextCursor: "next", previousCursor: "previous" },
    });
    await expect(
      fetchSessions(
        { from: FROM, to: TO, q: "jane@example.com" },
        { cursor: "cursor-1", limit: 25 },
      ),
    ).resolves.toEqual({ items: [SUMMARY], nextCursor: "next", previousCursor: "previous" });
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/api/observability/sessions?");
    expect(url).toContain("limit=25");
    expect(url).toContain("cursor=cursor-1");
    expect(url).toContain("q=jane%40example.com");
    expect(url).toContain("from=2026-12-01T00%3A00%3A00.000Z");
    expect(url).toContain("to=2026-12-02T00%3A00%3A00.000Z");
    expect(url).not.toContain("/api/analytics/replay/sessions");
  });

  it("parses session detail and treats a missing session as null", async () => {
    respondWith({ data: DETAIL });
    await expect(fetchSession(SESSION, { from: FROM, to: TO })).resolves.toEqual(DETAIL);
    respondWith(null, 404);
    await expect(fetchSession(SESSION, { from: FROM, to: TO })).resolves.toBeNull();
  });

  it("builds timeline, errors and request page URLs and parses their envelopes", async () => {
    const timeline = respondWith({
      data: { items: [TIMELINE_ENTRY], nextCursor: null, previousCursor: null },
    });
    await expect(
      fetchSessionTimeline(SESSION, { from: FROM, to: TO }, { cursor: "tl-2" }),
    ).resolves.toMatchObject({ items: [TIMELINE_ENTRY] });
    const timelineUrl = String(timeline.mock.calls[0]?.[0]);
    expect(timelineUrl).toContain(`/api/observability/sessions/${SESSION}/timeline?`);
    expect(timelineUrl).toContain("cursor=tl-2");

    const errors = respondWith({
      data: { items: [OCCURRENCE], nextCursor: null, previousCursor: null },
    });
    await expect(fetchSessionErrors(SESSION, { from: FROM, to: TO })).resolves.toMatchObject({
      items: [OCCURRENCE],
    });
    expect(String(errors.mock.calls[0]?.[0])).toContain(
      `/api/observability/sessions/${SESSION}/errors?`,
    );

    const requests = respondWith({
      data: { items: [REQUEST], nextCursor: null, previousCursor: null },
    });
    await expect(
      fetchSessionRequests(
        SESSION,
        {
          from: FROM,
          to: TO,
          outcome: "error",
          route: "/api/checkout",
          minDurationMs: 100,
          maxDurationMs: 3000,
          traceId: TRACE,
        },
        { limit: 25 },
      ),
    ).resolves.toMatchObject({ items: [REQUEST] });
    const requestsUrl = String(requests.mock.calls[0]?.[0]);
    expect(requestsUrl).toContain(`/api/observability/sessions/${SESSION}/requests?`);
    expect(requestsUrl).toContain("outcome=error");
    expect(requestsUrl).toContain("minDurationMs=100");
    expect(requestsUrl).toContain("maxDurationMs=3000");
    expect(requestsUrl).toContain(`traceId=${TRACE}`);
  });

  it("rejects a drifted page shape", async () => {
    respondWith({ data: { items: [{ ...SUMMARY, eventCount: "two" }], nextCursor: null } });
    await expect(fetchSessions({ from: FROM, to: TO })).rejects.toThrow(
      /previousCursor|eventCount/,
    );
  });
});
