import { describe, expect, it } from "vitest";
import {
  analyticsEventSchema,
  analyticsEventsQuerySchema,
  analyticsEventsSchema,
  analyticsIngestRouteTable,
  analyticsQueryRoutes,
  analyticsQueryRouteTable,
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
