import type { ClickHouseClient } from "@clickhouse/client";
import { describe, expect, it, vi } from "vitest";
import { createClickHouseObservabilityReadStore } from "./clickhouse-read";

const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const TRACE = "1".repeat(32);
const SPAN_A = "2".repeat(16);
const SPAN_B = "3".repeat(16);
const OCCURRENCE = "11111111-2222-4333-8444-555555555555";
const FROM = new Date("2026-12-01T00:00:00.000Z");
const TO = new Date("2026-12-02T00:00:00.000Z");
const CH_FROM = "2026-12-01 00:00:00.000";
const CH_TO = "2026-12-02 00:00:00.000";

function fakeClient(...responses: Array<Record<string, unknown>[]>) {
  const queue = [...responses];
  const query = vi.fn(async () => {
    const rows = queue.shift() ?? [];
    return { json: async () => rows };
  });
  return {
    client: { query } as unknown as ClickHouseClient,
    query,
    calls(): Array<{ query: string; query_params?: Record<string, unknown> }> {
      return query.mock.calls.map(
        ([config]) => config as { query: string; query_params?: Record<string, unknown> },
      );
    },
  };
}

describe("ClickHouse observability read store — sessions", () => {
  it("unions analytics_events, error_occurrences FINAL and observability_spans FINAL with UUID/nil/expiry guards", async () => {
    const fake = fakeClient([
      {
        sessionId: SESSION,
        firstTimestamp: "2026-12-01 10:00:00.000",
        lastTimestamp: "2026-12-01 10:05:00.000",
        eventCount: "2",
        pageCount: "1",
        errorCount: "1",
        requestCount: "3",
        userId: "user-1",
      },
    ]);
    const store = createClickHouseObservabilityReadStore(fake.client);
    const rows = await store.listSessions({
      orgId: "org-1",
      window: { from: FROM, to: TO },
      direction: "after",
      key: null,
      limit: 26,
    });
    expect(rows).toEqual([
      {
        sessionId: SESSION,
        userId: "user-1",
        firstTimestamp: new Date("2026-12-01T10:00:00.000Z"),
        lastTimestamp: new Date("2026-12-01T10:05:00.000Z"),
        eventCount: 2,
        pageCount: 1,
        errorCount: 1,
        requestCount: 3,
      },
    ]);
    const call = fake.calls()[0]!;
    expect(call.query).toContain("FROM analytics_events");
    expect(call.query).toContain("FROM error_occurrences FINAL");
    expect(call.query).toContain("FROM observability_spans FINAL");
    expect(call.query).toContain("expires_at > now64(3)");
    expect(call.query).toContain("toString(session_id) != {nilSessionId:String}");
    expect(call.query).toContain(
      "match(lower(ifNull(session_id, '')), {sessionUuidPattern:String})",
    );
    expect(call.query).toContain("event_type NOT IN ('session_replay.chunk', 'frontend.error')");
    expect(call.query).toContain("argMaxIf");
    expect(call.query).toContain("UNION ALL");
    expect(call.query).not.toContain("OFFSET");
    expect(call.query).toContain("ORDER BY lastTimestamp DESC, sessionId DESC");
    expect(call.query).toContain("LIMIT {limit:UInt32}");
    expect(call.query_params).toMatchObject({
      orgId: "org-1",
      from: CH_FROM,
      to: CH_TO,
      limit: 26,
      nilSessionId: "00000000-0000-0000-0000-000000000000",
    });
  });

  it("applies the (lastActivity,sessionId) keyset in both directions and filters by resolved user id", async () => {
    const fake = fakeClient([], []);
    const store = createClickHouseObservabilityReadStore(fake.client);
    await store.listSessions({
      orgId: "org-1",
      window: { from: FROM, to: TO },
      userIds: ["user-1"],
      direction: "after",
      key: ["2026-12-01T10:05:00.000Z", SESSION],
      limit: 5,
    });
    await store.listSessions({
      orgId: "org-1",
      window: { from: FROM, to: TO },
      direction: "before",
      key: ["2026-12-01T10:05:00.000Z", SESSION],
      limit: 5,
    });
    const after = fake.calls()[0]!;
    expect(after.query).toContain("ifNull(userId, '') IN {userIds:Array(String)}");
    expect(after.query).toContain("lastTimestamp < toDateTime64({boundaryAt:String}, 3)");
    expect(after.query).toContain("sessionId < {boundarySessionId:String}");
    expect(after.query).toContain("ORDER BY lastTimestamp DESC, sessionId DESC");
    expect(after.query_params).toMatchObject({
      userIds: ["user-1"],
      boundaryAt: "2026-12-01 10:05:00.000",
      boundarySessionId: SESSION,
    });
    const before = fake.calls()[1]!;
    expect(before.query).toContain("lastTimestamp > toDateTime64({boundaryAt:String}, 3)");
    expect(before.query).toContain("sessionId > {boundarySessionId:String}");
    expect(before.query).toContain("ORDER BY lastTimestamp ASC, sessionId ASC");
  });

  it("reads a single session in the window and returns null when absent", async () => {
    const fake = fakeClient([], []);
    const store = createClickHouseObservabilityReadStore(fake.client);
    expect(
      await store.getSession({
        orgId: "org-1",
        sessionId: SESSION,
        window: { from: FROM, to: TO },
      }),
    ).toBeNull();
    const call = fake.calls()[0]!;
    expect(call.query).toContain("sessionId = {sessionId:String}");
    expect(call.query).toContain("LIMIT {limit:UInt32}");
    expect(call.query_params).toMatchObject({ sessionId: SESSION, limit: 1 });
  });

  it("answers replay chunk metadata from analytics_events without any blob probe, and chunk presence per session", async () => {
    const fake = fakeClient(
      [
        { sessionId: SESSION, chunkCount: "1" },
        { sessionId: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff", chunkCount: "0" },
      ],
      [
        {
          eventId: "evt-1",
          timestamp: "2026-12-01 10:00:00.000",
          storageKey: "replays/org-1/s1/chunk.json.gz",
          bytes: "512",
        },
        {
          eventId: "evt-2",
          timestamp: "2026-12-01 10:01:00.000",
          storageKey: "",
          bytes: null,
        },
      ],
    );
    const store = createClickHouseObservabilityReadStore(fake.client);
    expect(
      await store.sessionRecordings("org-1", [SESSION, "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"]),
    ).toEqual({ [SESSION]: true, "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff": false });
    const chunks = await store.sessionReplayChunks("org-1", SESSION);
    expect(chunks).toEqual([
      {
        eventId: "evt-1",
        timestamp: new Date("2026-12-01T10:00:00.000Z"),
        storageKey: "replays/org-1/s1/chunk.json.gz",
        bytes: 512,
      },
      {
        eventId: "evt-2",
        timestamp: new Date("2026-12-01T10:01:00.000Z"),
        storageKey: null,
        bytes: null,
      },
    ]);
    const chunkQuery = fake.calls()[1]!.query;
    expect(chunkQuery).toContain("FROM analytics_events");
    expect(chunkQuery).toContain("event_type = 'session_replay.chunk'");
    expect(chunkQuery).toContain("ORDER BY timestamp ASC");
    expect(chunkQuery).not.toContain("headChunk");
  });
});

describe("ClickHouse observability read store — session timeline and errors", () => {
  it("unions deduped product events, occurrences FINAL and one request marker per trace with keyset ordering", async () => {
    const fake = fakeClient([
      {
        kind: "event",
        id: "ev-1",
        timestamp: "2026-12-01 10:00:00.000",
        eventType: "page_view",
        pageKey: "/checkout",
      },
      {
        kind: "error",
        id: OCCURRENCE,
        timestamp: "2026-12-01 10:02:00.000",
        issueId: "a".repeat(64),
        errorType: "unhandled",
        message: "Payment failed",
        service: "web",
        route: "/checkout",
        httpStatus: 500,
        traceId: TRACE,
      },
      {
        kind: "request",
        id: TRACE,
        timestamp: "2026-12-01 10:03:00.000",
        traceId: TRACE,
        rootName: "POST /api/checkout",
        rootService: "noname-server",
        route: "/api/checkout",
        outcome: "error",
        durationMs: "2400",
        spanCount: "4",
      },
    ]);
    const store = createClickHouseObservabilityReadStore(fake.client);
    const rows = await store.sessionTimeline({
      orgId: "org-1",
      sessionId: SESSION,
      window: { from: FROM, to: TO },
      includeRequests: true,
      direction: "after",
      key: ["2026-12-01T09:30:00.000Z", 1, "occ-0"],
      limit: 51,
    });
    expect(rows).toEqual([
      {
        kind: "event",
        id: "ev-1",
        timestamp: new Date("2026-12-01T10:00:00.000Z"),
        eventType: "page_view",
        pageKey: "/checkout",
      },
      {
        kind: "error",
        id: OCCURRENCE,
        timestamp: new Date("2026-12-01T10:02:00.000Z"),
        issueId: "a".repeat(64),
        type: "unhandled",
        message: "Payment failed",
        service: "web",
        route: "/checkout",
        httpStatus: 500,
        traceId: TRACE,
      },
      {
        kind: "request",
        id: TRACE,
        timestamp: new Date("2026-12-01T10:03:00.000Z"),
        traceId: TRACE,
        rootName: "POST /api/checkout",
        rootService: "noname-server",
        route: "/api/checkout",
        outcome: "error",
        durationMs: 2400,
        spanCount: 4,
      },
    ]);
    const call = fake.calls()[0]!;
    expect(call.query).toContain("event_type NOT IN ('session_replay.chunk', 'frontend.error')");
    expect(call.query).not.toContain("any(meta)");
    expect(call.query).toContain("GROUP BY event_id");
    expect(call.query).toContain("FROM error_occurrences FINAL");
    expect(call.query).toContain("FROM observability_spans FINAL");
    expect(call.query).toContain("trace_id IN (SELECT trace_id FROM observability_spans FINAL");
    expect(call.query).toContain("GROUP BY trace_id");
    expect(call.query).toContain("expires_at > now64(3)");
    expect(call.query).toContain(
      "(timestamp, kindRank, id) > (toDateTime64({boundaryTs:String}, 3)",
    );
    expect(call.query).toContain("ORDER BY timestamp ASC, kindRank ASC, id ASC");
    expect(call.query).toContain("LIMIT {limit:UInt32}");
    expect(call.query).not.toContain("OFFSET");
    expect(call.query_params).toMatchObject({
      orgId: "org-1",
      sessionId: SESSION,
      boundaryTs: "2026-12-01 09:30:00.000",
      boundaryRank: 1,
      boundaryId: "occ-0",
      limit: 51,
    });

    await store.sessionTimeline({
      orgId: "org-1",
      sessionId: SESSION,
      window: { from: FROM, to: TO },
      includeRequests: false,
      direction: "after",
      key: null,
      limit: 51,
    });
    const filtered = fake.calls()[1]!;
    expect(filtered.query).toContain("WHERE kind != 'request'");
  });

  it("reads session occurrences from error_occurrences FINAL with a descending keyset", async () => {
    const fake = fakeClient([
      {
        occurrence_id: OCCURRENCE,
        issue_id: "a".repeat(64),
        org_id: "org-1",
        user_id: "user-1",
        session_id: SESSION,
        trace_id: TRACE,
        span_id: SPAN_B,
        request_id: "req-1",
        timestamp: "2026-12-01 10:02:00.000",
        service: "web",
        source: "browser",
        route: "/checkout",
        type: "unhandled",
        http_status: 500,
        message: "Payment failed",
        stack: "",
        breadcrumbs: "[]",
        tags: "{}",
        url: null,
        user_agent: "Chrome",
        count: 2,
        release: "dev",
        environment: "test",
      },
    ]);
    const store = createClickHouseObservabilityReadStore(fake.client);
    const rows = await store.sessionOccurrences({
      orgId: "org-1",
      sessionId: SESSION,
      window: { from: FROM, to: TO },
      direction: "after",
      key: ["2026-12-01T10:03:00.000Z", OCCURRENCE],
      limit: 51,
    });
    expect(rows[0]).toMatchObject({
      occurrenceId: OCCURRENCE,
      sessionId: SESSION,
      userId: "user-1",
      timestamp: new Date("2026-12-01T10:02:00.000Z"),
      httpStatus: 500,
      count: 2,
    });
    const call = fake.calls()[0]!;
    expect(call.query).toContain("FROM error_occurrences FINAL");
    expect(call.query).toContain("toString(session_id) = {sessionId:String}");
    expect(call.query).toContain(
      "timestamp < toDateTime64({boundaryTs:String}, 3) OR (timestamp = toDateTime64({boundaryTs:String}, 3) AND toString(occurrence_id) < {boundaryId:String})",
    );
    expect(call.query).toContain("ORDER BY timestamp DESC, toString(occurrence_id) DESC");
    expect(call.query).not.toContain("OFFSET");
  });
});

describe("ClickHouse observability read store — requests and trace detail", () => {
  const summaryRow = {
    traceId: TRACE,
    startTime: "2026-12-01 10:00:00.000",
    durationMs: "2400",
    rootSpanId: SPAN_A,
    rootName: "POST /api/checkout",
    rootService: "noname-server",
    route: "/api/checkout",
    outcome: "error",
    status: "error",
    spanCount: "4",
    sessionId: SESSION,
    userId: "user-1",
    requestId: "req-1",
  };

  it("aggregates per trace over FINAL spans with null-parent-first root, worst outcome and filters", async () => {
    const fake = fakeClient([summaryRow]);
    const store = createClickHouseObservabilityReadStore(fake.client);
    const rows = await store.listRequestSummaries({
      orgId: "org-1",
      window: { from: FROM, to: TO },
      sessionId: SESSION,
      traceId: TRACE,
      outcome: "error",
      route: "/api/checkout",
      minDurationMs: 1000,
      maxDurationMs: 3000,
      direction: "after",
      key: ["2026-12-01T10:05:00.000Z", TRACE],
      limit: 26,
    });
    expect(rows).toEqual([
      {
        traceId: TRACE,
        rootSpanId: SPAN_A,
        rootName: "POST /api/checkout",
        rootService: "noname-server",
        route: "/api/checkout",
        outcome: "error",
        status: "error",
        startTime: new Date("2026-12-01T10:00:00.000Z"),
        durationMs: 2400,
        spanCount: 4,
        sessionId: SESSION,
        userId: "user-1",
        requestId: "req-1",
      },
    ]);
    const call = fake.calls()[0]!;
    expect(call.query).toContain("FROM observability_spans FINAL");
    expect(call.query).toContain("expires_at > now64(3)");
    expect(call.query).toContain("GROUP BY trace_id");
    expect(call.query).toContain(
      "if(isNull(parent_span_id) OR parent_span_id = '', toUInt8(0), toUInt8(1))",
    );
    expect(call.query).toContain("max(outcome = 'error') = 1, 'error'");
    expect(call.query).toContain("max(outcome = 'rejected') = 1, 'rejected'");
    expect(call.query).toContain("uniqExact(span_id) AS spanCount");
    expect(call.query).toContain("trace_id IN (SELECT trace_id FROM observability_spans FINAL");
    expect(call.query).toContain("lower(ifNull(session_id, '')) = {sessionId:String}");
    expect(call.query).toContain("trace_id = {traceId:String}");
    expect(call.query).toContain("outcome = {outcome:String}");
    expect(call.query).toContain("route = {route:String}");
    expect(call.query).toContain("durationMs >= {minDurationMs:Int64}");
    expect(call.query).toContain("durationMs <= {maxDurationMs:Int64}");
    expect(call.query).toContain("startTime < toDateTime64({boundaryAt:String}, 3)");
    expect(call.query).toContain("ORDER BY startTime DESC, traceId DESC");
    expect(call.query).not.toContain("OFFSET");
    expect(call.query_params).toMatchObject({
      orgId: "org-1",
      sessionId: SESSION,
      traceId: TRACE,
      outcome: "error",
      route: "/api/checkout",
      minDurationMs: 1000,
      maxDurationMs: 3000,
      boundaryAt: "2026-12-01 10:05:00.000",
      boundaryTraceId: TRACE,
      limit: 26,
    });
  });

  it("returns a trace summary plus explicit-cap spans with safe JSON attributes", async () => {
    const fake = fakeClient(
      [summaryRow, { ...summaryRow, spanCount: "2" }],
      [
        {
          trace_id: TRACE,
          span_id: SPAN_A,
          parent_span_id: null,
          service: "noname-server",
          kind: "server",
          name: "POST /api/checkout",
          started_at: "2026-12-01 10:00:00.000",
          duration_ms: "2400",
          status: "error",
          outcome: "error",
          route: "/api/checkout",
          request_id: "req-1",
          session_id: SESSION,
          user_id: "user-1",
          attributes_json: '{"db.operation":"INSERT","url":"https://leak"}',
        },
        {
          trace_id: TRACE,
          span_id: SPAN_B,
          parent_span_id: SPAN_A,
          service: "noname-server",
          kind: "internal",
          name: "INSERT orders",
          started_at: "2026-12-01 10:00:02.000",
          duration_ms: "400",
          status: "error",
          outcome: "error",
          route: null,
          request_id: null,
          session_id: SESSION,
          user_id: "user-1",
          attributes_json: "{}",
        },
      ],
    );
    const store = createClickHouseObservabilityReadStore(fake.client);
    const detail = await store.getRequestTrace({ orgId: "org-1", traceId: TRACE });
    expect(detail?.summary.traceId).toBe(TRACE);
    expect(detail?.totalSpanCount).toBe(4);
    expect(detail?.spans).toHaveLength(2);
    expect(detail?.spans[0]).toMatchObject({
      spanId: SPAN_A,
      parentSpanId: null,
      kind: "server",
      attributes: { "db.operation": "INSERT", url: "https://leak" },
    });
    expect(detail?.spans[1]).toMatchObject({
      parentSpanId: SPAN_A,
      startTime: new Date("2026-12-01T10:00:02.000Z"),
    });
    const summaryCall = fake.calls()[0]!;
    expect(summaryCall.query).toContain("trace_id = {traceId:String}");
    const spansCall = fake.calls()[1]!;
    expect(spansCall.query).toContain("FROM observability_spans FINAL");
    expect(spansCall.query).toContain("expires_at > now64(3)");
    expect(spansCall.query).toContain("ORDER BY started_at ASC, span_id ASC");
    expect(spansCall.query).toContain("LIMIT {limit:UInt32}");
    expect(spansCall.query_params).toMatchObject({ limit: 1001 });
    expect(spansCall.query).not.toContain("OFFSET");
  });

  it("returns null for a trace with no stored spans", async () => {
    const fake = fakeClient([]);
    const store = createClickHouseObservabilityReadStore(fake.client);
    expect(await store.getRequestTrace({ orgId: "org-1", traceId: TRACE })).toBeNull();
  });
});
