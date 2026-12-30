import fs from "node:fs";
import { createClient } from "@clickhouse/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clickhouseClient = vi.hoisted(() => ({
  command: vi.fn(async () => ({})),
  insert: vi.fn(async () => ({})),
  query: vi.fn(),
}));

vi.mock("@clickhouse/client", () => ({
  createClient: vi.fn(() => clickhouseClient),
}));

import { createClickHouseAnalyticsStorage, ensureClickHouseTable } from "./clickhouse";

const sampleEvent = {
  eventId: "11111111-2222-4333-8444-555555555555",
  orgId: "org-1",
  eventType: "experience.served",
  eventSource: "server" as const,
  timestamp: new Date("2026-08-01T12:00:00.000Z"),
  sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  schemaId: "33333333-4444-4555-8666-777777777777",
  variantId: "buyer_smoke_1790732519554",
  audienceKey: "returning-customer",
  audienceDefinitionVersion: 12,
  bindingId: "binding-42",
  bindingVersion: 5,
  decisionId: "decision-99",
  pageKey: "/products/widget",
  locale: "en-US",
  meta: { source: "edge" },
};

beforeEach(() => {
  clickhouseClient.command.mockClear();
  clickhouseClient.insert.mockClear();
  clickhouseClient.query.mockReset();
});

describe("ClickHouse analytics dimensions", () => {
  it("does not issue DDL — the API probes, the deploy migrates (SRV-DO-08)", async () => {
    clickhouseClient.command.mockClear();
    clickhouseClient.query.mockClear();

    await ensureClickHouseTable();

    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({ tracer: expect.anything() }),
    );
    // No `command` call means no DDL left this process: ClickHouse has no transactional DDL, so a booting replica must never alter the schema.
    expect(clickhouseClient.command).not.toHaveBeenCalled();
    expect(clickhouseClient.query).toHaveBeenCalled();
  });

  it("keeps the schema additive and leaves legacy history alone, asserted where the DDL now lives", () => {
    const dir = "packages/server/clickhouse/migrations";
    const sql = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => fs.readFileSync(`${dir}/${name}`, "utf8"))
      .join("\n");

    expect(sql).toContain("CREATE TABLE IF NOT EXISTS analytics_events");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS audience_key");
    // Legacy history column retained for existing 90-day rows; new writes never populate it.
    expect(sql).toContain("context_hash");
    expect(sql).not.toMatch(/DROP COLUMN/i);
  });

  it("writes and reads explicit attribution dimensions without the legacy hash", async () => {
    const storage = createClickHouseAnalyticsStorage();
    await storage.ingest(sampleEvent);

    const insert = clickhouseClient.insert.mock.calls[0]?.[0];
    const row = insert.values[0] as Record<string, unknown>;
    expect(row).toMatchObject({
      variant_id: "buyer_smoke_1790732519554",
      audience_key: "returning-customer",
      audience_type_version: 12,
      binding_id: "binding-42",
      binding_version: 5,
      decision_id: "decision-99",
      page_key: "/products/widget",
      locale: "en-US",
    });
    expect(row).not.toHaveProperty("context_hash");

    clickhouseClient.query.mockResolvedValue({
      json: vi.fn(async () => [
        {
          event_id: sampleEvent.eventId,
          org_id: sampleEvent.orgId,
          event_type: sampleEvent.eventType,
          event_source: sampleEvent.eventSource,
          timestamp: "2026-08-01 12:00:00.000",
          session_id: sampleEvent.sessionId,
          schema_id: sampleEvent.schemaId,
          variant_id: sampleEvent.variantId,
          audience_key: sampleEvent.audienceKey,
          audience_type_version: "12",
          binding_id: sampleEvent.bindingId,
          binding_version: "5",
          decision_id: sampleEvent.decisionId,
          page_key: sampleEvent.pageKey,
          locale: sampleEvent.locale,
          context_hash: "historical-only",
          meta: JSON.stringify(sampleEvent.meta),
        },
      ]),
    });
    const events = await storage.query({
      orgId: "org-1",
      audienceKey: "returning-customer",
      audienceDefinitionVersion: 12,
      bindingId: "binding-42",
      bindingVersion: 5,
      decisionId: "decision-99",
      pageKey: "/products/widget",
      locale: "en-US",
    });

    expect(events[0]).toMatchObject({
      audienceKey: "returning-customer",
      audienceDefinitionVersion: 12,
      bindingId: "binding-42",
      bindingVersion: 5,
      decisionId: "decision-99",
      pageKey: "/products/widget",
      locale: "en-US",
    });
    expect(events[0]).not.toHaveProperty("contextHash");
    const query = clickhouseClient.query.mock.calls[0]?.[0].query as string;
    expect(query).toContain("audience_key = {audienceKey:String}");
    expect(query).toContain("binding_version = {bindingVersion:UInt32}");
    expect(query).not.toContain("context_hash");
    expect(query).toContain("ORDER BY timestamp DESC, toString(event_id) DESC LIMIT 100");
    expect(query).not.toContain("OFFSET");
  });

  it("pages events by a self-contained (timestamp, eventId) keyset without OFFSET", async () => {
    clickhouseClient.query.mockResolvedValue({ json: vi.fn(async () => []) });
    const storage = createClickHouseAnalyticsStorage();

    await storage.query({
      orgId: "org-1",
      eventType: "page_view",
      limit: 51,
      cursor: {
        lastTimestamp: "2026-08-01T12:00:00.000Z",
        eventId: sampleEvent.eventId,
      },
    });

    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain(
      "(timestamp, toString(event_id)) < (toDateTime64({cursorTimestamp:String}, 3), {cursorEventId:String})",
    );
    expect(call.query).toContain("ORDER BY timestamp DESC, toString(event_id) DESC LIMIT 51");
    expect(call.query).not.toContain("OFFSET");
    expect(call.query_params).toMatchObject({
      eventType: "page_view",
      cursorTimestamp: "2026-08-01 12:00:00.000",
      cursorEventId: sampleEvent.eventId,
    });
  });

  it("supports named grouping and segment clusters", async () => {
    const storage = createClickHouseAnalyticsStorage();
    clickhouseClient.query.mockResolvedValue({
      json: vi.fn(async () => [{ key: "returning-customer", count: "3" }]),
    });

    await expect(storage.aggregate({ orgId: "org-1", groupBy: "audienceKey" })).resolves.toEqual([
      { key: "returning-customer", count: 3 },
    ]);
    const aggregateQuery = clickhouseClient.query.mock.calls[0]?.[0].query as string;
    expect(aggregateQuery).toContain("audience_key");
    expect(aggregateQuery).not.toContain("context_hash");

    clickhouseClient.query.mockResolvedValueOnce({ json: vi.fn(async () => [{ total: "3" }]) });
    clickhouseClient.query.mockResolvedValueOnce({
      json: vi.fn(async () => [
        {
          eventType: "experience.served",
          schemaId: sampleEvent.schemaId,
          variantId: sampleEvent.variantId,
          audienceKey: "returning-customer",
          audienceDefinitionVersion: "12",
          bindingId: "binding-42",
          bindingVersion: "5",
          decisionId: "decision-99",
          pageKey: "/products/widget",
          locale: "en-US",
          count: "3",
        },
      ]),
    });
    const clusters = await storage.segmentEvents({ orgId: "org-1" });
    expect(clusters.clusters[0]).toMatchObject({
      audienceKey: "returning-customer",
      audienceDefinitionVersion: 12,
      bindingId: "binding-42",
      bindingVersion: 5,
      decisionId: "decision-99",
      pageKey: "/products/widget",
      locale: "en-US",
      count: 3,
    });
    expect(clickhouseClient.query.mock.calls[2]?.[0].query).not.toContain("context_hash");
  });

  it("pages replay sessions by keyset and keeps the user filter inside the chunk query", async () => {
    clickhouseClient.query.mockResolvedValue({
      json: vi.fn(async () => [
        { sessionId: "s2", lastTimestamp: "2026-12-04 11:00:00.000" },
        { sessionId: "s1", lastTimestamp: "2026-12-04 10:00:00.000" },
      ]),
    });
    const storage = createClickHouseAnalyticsStorage();

    const refs = await storage.listReplaySessionRefs("org-1", {
      limit: 3,
      cursor: { lastTimestamp: "2026-12-04T11:00:00.000Z", sessionId: "s2" },
      userFilter: { userId: "u1" },
    });

    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("max(timestamp) < toDateTime64({cursorAt:String}, 3)");
    expect(call.query).toContain("toString(session_id) < {cursorSessionId:String}");
    expect(call.query).toContain("ORDER BY max(timestamp) DESC, sessionId DESC");
    expect(call.query).toContain("session_id IN (SELECT session_id");
    expect(call.query).not.toContain("DISTINCT");
    expect(call.query_params).toMatchObject({
      limit: 3,
      cursorAt: "2026-12-04 11:00:00.000",
      cursorSessionId: "s2",
      userId: "u1",
    });
    expect(refs).toEqual([
      { sessionId: "s2", lastTimestamp: "2026-12-04T11:00:00.000Z" },
      { sessionId: "s1", lastTimestamp: "2026-12-04T10:00:00.000Z" },
    ]);
  });

  it("measures deleted replay rows before/after the mutation instead of trusting written_rows", async () => {
    const storage = createClickHouseAnalyticsStorage();
    clickhouseClient.query
      .mockResolvedValueOnce({ json: vi.fn(async () => [{ count: "1" }]) })
      .mockResolvedValueOnce({ json: vi.fn(async () => [{ count: "0" }]) });
    clickhouseClient.command.mockResolvedValueOnce({ summary: { written_rows: "0" } });

    await expect(storage.deleteReplayChunkEvents("org-1", ["id-a", "id-b", "id-c"])).resolves.toBe(
      1,
    );

    expect(clickhouseClient.query).toHaveBeenCalledTimes(2);
    const countQuery = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: { eventIds: string[] };
    };
    expect(countQuery.query).toContain("SELECT count() AS count");
    expect(countQuery.query_params.eventIds).toEqual(["id-a", "id-b", "id-c"]);
    expect(clickhouseClient.command).toHaveBeenCalledTimes(1);
  });

  it("does not issue a delete mutation when none of the ids match", async () => {
    const storage = createClickHouseAnalyticsStorage();
    clickhouseClient.query.mockResolvedValueOnce({
      json: vi.fn(async () => [{ count: "0" }]),
    });

    await expect(storage.deleteReplayChunkEvents("org-1", ["already-gone"])).resolves.toBe(0);
    expect(clickhouseClient.command).not.toHaveBeenCalled();
  });

  it("pages an oldest-first timeline with the mirror keyset and excludes replay bookkeeping on request", async () => {
    clickhouseClient.query.mockResolvedValue({ json: vi.fn(async () => []) });
    const storage = createClickHouseAnalyticsStorage();

    await storage.query({
      orgId: "org-1",
      sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      order: "asc",
      excludeEventTypes: ["session_replay.chunk"],
      limit: 101,
      cursor: {
        lastTimestamp: "2026-08-01T12:00:00.000Z",
        eventId: sampleEvent.eventId,
      },
    });

    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("event_type NOT IN {excludeEventTypes:Array(String)}");
    expect(call.query).toContain(
      "(timestamp, toString(event_id)) > (toDateTime64({cursorTimestamp:String}, 3), {cursorEventId:String})",
    );
    expect(call.query).toContain("ORDER BY timestamp ASC, toString(event_id) ASC LIMIT 101");
    expect(call.query_params).toMatchObject({
      excludeEventTypes: ["session_replay.chunk"],
      cursorTimestamp: "2026-08-01 12:00:00.000",
    });
  });

  it("summarizes events, sessions and people from the same filtered WHERE as the explorer", async () => {
    const storage = createClickHouseAnalyticsStorage();
    clickhouseClient.query
      .mockResolvedValueOnce({
        json: vi.fn(async () => [{ totalEvents: "12", totalSessions: "4", totalPeople: "3" }]),
      })
      .mockResolvedValueOnce({
        json: vi.fn(async () => [{ start: "2026-12-07T10:00:00.000Z", count: "12" }]),
      });

    await expect(
      storage.summarize({
        orgId: "org-1",
        eventType: "page_view",
        excludeEventTypes: ["session_replay.chunk"],
        from: new Date("2026-12-07T00:00:00.000Z"),
        to: new Date("2026-12-08T00:00:00.000Z"),
      }),
    ).resolves.toEqual({
      totalEvents: 12,
      totalSessions: 4,
      totalPeople: 3,
      buckets: [{ start: "2026-12-07T10:00:00.000Z", count: 12 }],
    });

    const totalsCall = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    const seriesCall = clickhouseClient.query.mock.calls[1]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(totalsCall.query).toContain("uniqExactIf(toString(session_id)");
    expect(totalsCall.query).toContain("event_type NOT IN {excludeEventTypes:Array(String)}");
    expect(totalsCall.query_params).toMatchObject({
      orgId: "org-1",
      eventType: "page_view",
      nilSessionId: "00000000-0000-0000-0000-000000000000",
      excludeEventTypes: ["session_replay.chunk"],
    });
    expect(seriesCall.query).toContain("toStartOfHour(timestamp)");
    expect(seriesCall.query).toContain("event_type NOT IN {excludeEventTypes:Array(String)}");
  });

  it("lists a person's sessions including unrecorded ones and marks the recorded sessions", async () => {
    clickhouseClient.query
      .mockResolvedValueOnce({
        json: vi.fn(async () => [
          {
            sessionId: "s2",
            firstTimestamp: "2026-12-04 11:00:00.000",
            lastTimestamp: "2026-12-04 11:10:00.000",
            eventCount: "4",
          },
          {
            sessionId: "s1",
            firstTimestamp: "2026-12-04 10:00:00.000",
            lastTimestamp: "2026-12-04 10:05:00.000",
            eventCount: "5",
          },
        ]),
      })
      .mockResolvedValueOnce({
        json: vi.fn(async () => [{ sessionId: "s2", chunkCount: "2" }]),
      });
    const storage = createClickHouseAnalyticsStorage();

    await expect(
      storage.listAnalyticsSessions({
        orgId: "org-1",
        userId: "user-1",
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-08T00:00:00.000Z"),
        limit: 3,
        cursor: { lastTimestamp: "2026-12-04T11:00:00.000Z", sessionId: "s2" },
      }),
    ).resolves.toEqual([
      {
        sessionId: "s2",
        firstTimestamp: "2026-12-04T11:00:00.000Z",
        lastTimestamp: "2026-12-04T11:10:00.000Z",
        eventCount: 4,
        hasRecording: true,
      },
      {
        sessionId: "s1",
        firstTimestamp: "2026-12-04T10:00:00.000Z",
        lastTimestamp: "2026-12-04T10:05:00.000Z",
        eventCount: 5,
        hasRecording: false,
      },
    ]);

    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("minIf(timestamp, event_type != 'session_replay.chunk')");
    expect(call.query).toContain("JSONExtractString(meta, 'userId') = {userId:String}");
    expect(call.query).toContain("WHERE eventCount > 0");
    expect(call.query).toContain("ORDER BY lastTimestamp DESC, sessionId DESC");
    expect(call.query_params).toMatchObject({
      orgId: "org-1",
      userId: "user-1",
      limit: 3,
      cursorAt: "2026-12-04 11:00:00.000",
      cursorSessionId: "s2",
    });
    const chunkCall = clickhouseClient.query.mock.calls[1]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(chunkCall.query).toContain("event_type = 'session_replay.chunk'");
    // Recording availability is looked up for the returned sessions only, without the
    // event-window bounds: a chunk just outside the window still makes the session playable.
    expect(chunkCall.query).not.toContain("timestamp >=");
    expect(chunkCall.query).not.toContain("timestamp <=");
    expect(chunkCall.query_params).toEqual({
      orgId: "org-1",
      sessionIds: ["s2", "s1"],
    });
  });

  it("summarizes identified people with sessions and first/last seen", async () => {
    clickhouseClient.query.mockResolvedValue({
      json: vi.fn(async () => [
        {
          userId: "maria",
          firstSeen: "2026-12-01 09:00:00.000",
          lastSeen: "2026-12-07 10:05:00.000",
          sessionCount: "3",
          eventCount: "12",
        },
      ]),
    });
    const storage = createClickHouseAnalyticsStorage();

    await expect(
      storage.listAnalyticsPeople({ orgId: "org-1", userId: "maria", limit: 1 }),
    ).resolves.toEqual([
      {
        userId: "maria",
        firstSeen: "2026-12-01T09:00:00.000Z",
        lastSeen: "2026-12-07T10:05:00.000Z",
        sessionCount: 3,
        eventCount: 12,
      },
    ]);
    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("JSONExtractString(meta, 'userId') != ''");
    expect(call.query).toContain("event_type != 'session_replay.chunk'");
    expect(call.query).toContain("uniqExact(session_id) AS sessionCount");
    expect(call.query_params).toMatchObject({ orgId: "org-1", userId: "maria", limit: 1 });
  });

  it("groups frontend errors by their server-stamped issue identity with a stable keyset", async () => {
    clickhouseClient.query.mockResolvedValue({
      json: vi.fn(async () => [
        {
          issueId: "a".repeat(64),
          issueType: "unhandled",
          message: "Payment failed 42",
          route: "/checkout",
          firstSeen: "2026-12-01 10:00:00.000",
          lastSeen: "2026-12-01 11:00:00.000",
          reportCount: "3",
          sessionCount: "2",
        },
      ]),
    });
    const storage = createClickHouseAnalyticsStorage();

    await expect(
      storage.listErrorIssues(
        {
          orgId: "org-1",
          from: new Date("2026-12-01T00:00:00.000Z"),
          to: new Date("2026-12-02T00:00:00.000Z"),
          q: "pay",
          type: "unhandled",
          route: "/checkout",
        },
        {
          limit: 26,
          position: {
            lastSeen: "2026-12-01T11:00:00.000Z",
            issueId: "b".repeat(64),
          },
        },
      ),
    ).resolves.toEqual([
      {
        issueId: "a".repeat(64),
        type: "unhandled",
        title: "Payment failed 42",
        route: "/checkout",
        firstSeen: "2026-12-01T10:00:00.000Z",
        lastSeen: "2026-12-01T11:00:00.000Z",
        reportCount: 3,
        sessionCount: 2,
      },
    ]);
    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("event_type = 'frontend.error'");
    expect(call.query).toContain("JSONExtractString(meta, 'issueFingerprint') AS issueId");
    expect(call.query).toContain("GROUP BY issueId");
    expect(call.query).toContain("uniqExactIf(toString(session_id)");
    expect(call.query).toContain("HAVING");
    expect(call.query).toContain(
      "OR positionCaseInsensitive(argMax(JSONExtractString(meta, 'type'), timestamp), {q:String}) > 0",
    );
    expect(call.query).toContain("max(timestamp) < toDateTime64({cursorAt:String}, 3)");
    expect(call.query).toContain(
      "JSONExtractString(meta, 'issueFingerprint') > {cursorIssueId:String}",
    );
    expect(call.query).toContain("ORDER BY lastSeen DESC, issueId ASC");
    expect(call.query).not.toContain("OFFSET");
    expect(call.query_params).toMatchObject({
      orgId: "org-1",
      q: "pay",
      errorType: "unhandled",
      route: "/checkout",
      limit: 26,
      cursorAt: "2026-12-01 11:00:00.000",
      cursorIssueId: "b".repeat(64),
    });
  });

  it("adds exact trace and issue-fingerprint filters to event reads", async () => {
    clickhouseClient.query.mockResolvedValue({ json: vi.fn(async () => []) });
    const storage = createClickHouseAnalyticsStorage();

    await storage.query({ orgId: "org-1", traceId: "trace-1", issueFingerprint: "a".repeat(64) });

    const call = clickhouseClient.query.mock.calls[0]?.[0] as {
      query: string;
      query_params: Record<string, unknown>;
    };
    expect(call.query).toContain("JSONExtractString(meta, 'traceId') = {traceId:String}");
    expect(call.query).toContain(
      "JSONExtractString(meta, 'issueFingerprint') = {issueFingerprint:String}",
    );
    expect(call.query_params).toMatchObject({
      traceId: "trace-1",
      issueFingerprint: "a".repeat(64),
    });
  });
});
