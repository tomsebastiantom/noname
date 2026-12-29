import { describe, expect, it } from "vitest";
import {
  analyticsEventSchema,
  analyticsEventsQuerySchema,
  analyticsEventsSchema,
  analyticsIngestRouteTable,
  analyticsPersonSchema,
  analyticsQueryRoutes,
  analyticsQueryRouteTable,
  analyticsRecentPeopleSchema,
  analyticsSessionsQuerySchema,
  analyticsSessionsSchema,
  analyticsSummarySchema,
  conversionResultSchema,
  segmentEventsResultSchema,
} from "./analytics-query";

/**
 * The analytics query and ingest surfaces (CON-03).
 *
 * The ingest acks used to echo stored rows (`{ accepted, events }`, and a chunk ack carrying `storageKey`). They are minimal now,
 * and strict: a re-added field must fail here rather than be silently stripped back into the wire.
 */
const EVENT = {
  eventId: "evt-1",
  orgId: "org-1",
  eventType: "page_view",
  eventSource: "frontend",
  timestamp: "2026-11-30T10:00:00.000Z",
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

describe("analytics query contracts", () => {
  it("accepts an event row and rejects one with an unknown source", () => {
    expect(analyticsEventSchema.safeParse(EVENT).success).toBe(true);
    expect(analyticsEventSchema.safeParse({ ...EVENT, eventSource: "edge" }).success).toBe(false);
  });

  it("wraps events in the shared page envelope and rejects the replaced bare array", () => {
    expect(analyticsEventsSchema.safeParse({ items: [EVENT], nextCursor: null }).success).toBe(
      true,
    );
    expect(analyticsEventsSchema.safeParse([EVENT]).success).toBe(false);
    expect(
      analyticsEventsSchema.safeParse({ items: [EVENT], nextCursor: null, total: 1 }).success,
    ).toBe(false);
  });

  it("parses limit/cursor with a hard cap and refuses the replaced offset field", () => {
    expect(analyticsEventsQuerySchema.parse({})).toMatchObject({ limit: 50 });
    expect(analyticsEventsQuerySchema.parse({ limit: "500" }).limit).toBe(200);
    expect(analyticsEventsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(analyticsEventsQuerySchema.safeParse({ cursor: "" }).success).toBe(false);
    expect(analyticsEventsQuerySchema.safeParse({ offset: "10" }).success).toBe(false);
    expect(
      analyticsEventsQuerySchema.parse({
        eventSource: "server",
        eventType: "page_view",
        audienceDefinitionVersion: "3",
      }),
    ).toMatchObject({
      eventSource: "server",
      eventType: "page_view",
      audienceDefinitionVersion: 3,
    });
  });

  it("parses the viewer flags as query-string booleans and the timeline order", () => {
    expect(analyticsEventsQuerySchema.parse({ includeInternal: "false" }).includeInternal).toBe(
      false,
    );
    expect(analyticsEventsQuerySchema.parse({ includeInternal: "true" }).includeInternal).toBe(
      true,
    );
    expect(analyticsEventsQuerySchema.parse({ order: "asc" }).order).toBe("asc");
    expect(analyticsEventsQuerySchema.safeParse({ order: "sideways" }).success).toBe(false);
    expect(analyticsEventsQuerySchema.safeParse({ includeInternal: "maybe" }).success).toBe(false);
  });

  it("describes the filtered summary and its optional previous-period comparison", () => {
    expect(
      analyticsSummarySchema.safeParse({
        totalEvents: 10,
        totalSessions: 4,
        totalPeople: 2,
        buckets: [{ start: "2026-12-07T00:00:00.000Z", count: 10 }],
        comparison: null,
      }).success,
    ).toBe(true);
    expect(
      analyticsSummarySchema.safeParse({
        totalEvents: 10,
        totalSessions: 4,
        totalPeople: 2,
        buckets: [],
        comparison: {
          totalEvents: 8,
          totalSessions: 3,
          totalPeople: 2,
          from: "2026-11-23T00:00:00.000Z",
          to: "2026-11-30T00:00:00.000Z",
        },
      }).success,
    ).toBe(true);
  });

  it("requires a person or session for the sessions page and preserves its person summary", () => {
    expect(analyticsSessionsQuerySchema.safeParse({}).success).toBe(false);
    expect(analyticsSessionsQuerySchema.parse({ user: "maria@example.com" })).toMatchObject({
      limit: 20,
      user: "maria@example.com",
    });
    expect(analyticsSessionsQuerySchema.parse({ sessionId: "sess-1" }).limit).toBe(20);
    expect(
      analyticsSessionsQuerySchema.safeParse({ sessionId: "sess-1", limit: "500" }).success,
    ).toBe(true);
    expect(analyticsSessionsQuerySchema.parse({ sessionId: "sess-1", limit: "500" }).limit).toBe(
      50,
    );

    const person = {
      userId: "maria",
      userEmail: "maria@example.com",
      userDisplayName: "Maria",
      firstSeen: "2026-12-01T00:00:00.000Z",
      lastSeen: "2026-12-07T10:05:00.000Z",
      sessionCount: 2,
      eventCount: 8,
    };
    expect(analyticsPersonSchema.safeParse(person).success).toBe(true);
    expect(
      analyticsSessionsSchema.safeParse({
        items: [
          {
            sessionId: "sess-1",
            firstTimestamp: "2026-12-07T10:00:00.000Z",
            lastTimestamp: "2026-12-07T10:05:00.000Z",
            eventCount: 8,
            userId: "maria",
            identifiedMidSession: false,
            hasRecording: false,
          },
        ],
        nextCursor: null,
        person,
      }).success,
    ).toBe(true);
    expect(analyticsRecentPeopleSchema.safeParse({ items: [person] }).success).toBe(true);
  });

  it("keeps the new analytics routes beside the existing event read", () => {
    expect(analyticsQueryRouteTable.summary).toMatchObject({
      method: "GET",
      path: "/api/analytics/summary",
    });
    expect(analyticsQueryRouteTable.sessions).toMatchObject({
      method: "GET",
      path: "/api/analytics/sessions",
    });
    expect(analyticsQueryRoutes.recentPeople).toBe("/api/analytics/people");
  });

  it("bounds a conversion rate to one", () => {
    expect(
      conversionResultSchema.safeParse({
        variantId: null,
        impressions: 10,
        conversions: 4,
        rate: 0.4,
      }).success,
    ).toBe(true);
    expect(
      conversionResultSchema.safeParse({
        variantId: null,
        impressions: 10,
        conversions: 4,
        rate: 1.4,
      }).success,
    ).toBe(false);
  });

  it("accepts a segment result with clusters and a total", () => {
    expect(
      segmentEventsResultSchema.safeParse({
        clusters: [
          {
            ...EVENT,
            schemaId: null,
            variantId: null,
            count: 3,
            avgMeta: { durationMs: 12.5 },
          },
        ],
        totalEvents: 3,
      }).success,
    ).toBe(true);
  });
});

describe("analytics ingest acks", () => {
  it("accepts a count ack and rejects the old echo", () => {
    expect(analyticsIngestRouteTable.events.response.safeParse({ accepted: 2 }).success).toBe(true);
    // The shape that used to be published: `events` echoed the stored rows and duplicated `accepted`.
    expect(
      analyticsIngestRouteTable.events.response.safeParse({ accepted: 2, events: [{ id: 1 }] })
        .success,
    ).toBe(false);
  });

  it("accepts only `true` for the chunk ack", () => {
    expect(analyticsIngestRouteTable.chunk.response.safeParse({ accepted: true }).success).toBe(
      true,
    );
    expect(analyticsIngestRouteTable.chunk.response.safeParse({ accepted: false }).success).toBe(
      false,
    );
  });

  it("keeps the ingest paths beside the shapes", () => {
    expect(analyticsIngestRouteTable.events.path).toBe("/api/analytics/track");
    // Pinned against the registrations: the first draft guessed `/report` and `/replay/ingest`.
    expect(analyticsIngestRouteTable.reports.path).toBe("/api/analytics/error");
    expect(analyticsIngestRouteTable.chunk.path).toBe("/api/analytics/replay");
    expect(analyticsQueryRoutes.events).toBe(analyticsQueryRouteTable.events.path);
  });
});
