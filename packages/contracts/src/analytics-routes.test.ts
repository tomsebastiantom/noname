import { describe, expect, it } from "vitest";
import { analyticsReplayRouteTable } from "./analytics-replay";
import { analyticsRouteTable } from "./analytics-traces";

/**
 * The analytics JSON surface (CON-03). Traces and replay sessions were the last two files answering raw domain objects; the audience
 * performance aggregate was contracted in an earlier round.
 */
const TRACE_ROW = {
  traceId: "abc123",
  rootOperation: "GET /api/test",
  durationMs: 12,
  startTime: "2026-11-30T10:00:00.000Z",
  spanCount: 2,
  hasError: false,
};

const SESSION = {
  sessionId: "sess-1",
  chunkCount: 3,
  firstTimestamp: "2026-11-30T09:55:00.000Z",
  lastTimestamp: "2026-11-30T10:00:00.000Z",
  storageKeys: ["org-1/sess-1/0.json"],
  userId: "user-1",
  userEmail: null,
  userDisplayName: null,
  identifiedMidSession: false,
  retentionExpired: false,
};

const REPLAY_PAGE = {
  items: [SESSION],
  nextCursor: null,
  retention: {
    retentionDays: 30,
    maxBytes: 5_368_709_120,
    source: "default" as const,
    state: "ok" as const,
    updatedAt: null,
  },
  storage: { configured: true, endpoint: "http://127.0.0.1:30900" },
};

describe("analytics route contracts", () => {
  it("accepts the trace list and detail shapes", () => {
    expect(analyticsRouteTable.traces.response.safeParse([TRACE_ROW]).success).toBe(true);
    expect(
      analyticsRouteTable.traceDetail.response.safeParse({
        summary: TRACE_ROW,
        spans: [
          {
            spanId: "span-1",
            operationName: "GET /api/test",
            durationMs: 12,
            startTime: TRACE_ROW.startTime,
            depth: 0,
            serviceName: "noname-server",
            tags: { "http.status_code": "200" },
          },
        ],
      }).success,
    ).toBe(true);
  });

  it("rejects a trace row missing its span count", () => {
    const { spanCount: _dropped, ...withoutSpanCount } = TRACE_ROW;

    expect(analyticsRouteTable.traces.response.safeParse([withoutSpanCount]).success).toBe(false);
  });

  it("accepts replay sessions and rejects a negative chunk count", () => {
    expect(analyticsReplayRouteTable.sessions.response.safeParse(REPLAY_PAGE).success).toBe(true);
    expect(
      analyticsReplayRouteTable.sessions.response.safeParse({
        ...REPLAY_PAGE,
        items: [{ ...SESSION, chunkCount: -1 }],
      }).success,
    ).toBe(false);
  });

  it("uses the shared page envelope and refuses the replaced replay shape", () => {
    const { items: _items, ...rest } = REPLAY_PAGE;
    expect(
      analyticsReplayRouteTable.sessions.response.safeParse({ ...rest, sessions: [SESSION] })
        .success,
    ).toBe(false);
    expect(
      analyticsReplayRouteTable.sessions.response.safeParse({ ...REPLAY_PAGE, sessions: [] })
        .success,
    ).toBe(false);
  });
});
