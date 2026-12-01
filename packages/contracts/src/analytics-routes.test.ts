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
  lastTimestamp: "2026-11-30T10:00:00.000Z",
  storageKeys: ["org-1/sess-1/0.json"],
  userId: "user-1",
  userEmail: null,
  identifiedMidSession: false,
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
    expect(
      analyticsReplayRouteTable.sessions.response.safeParse({ sessions: [SESSION] }).success,
    ).toBe(true);
    expect(
      analyticsReplayRouteTable.sessions.response.safeParse({
        sessions: [{ ...SESSION, chunkCount: -1 }],
      }).success,
    ).toBe(false);
  });
});
