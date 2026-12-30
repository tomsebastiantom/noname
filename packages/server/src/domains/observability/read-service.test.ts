import { InvalidCursorError } from "../../kernel/http/pagination";
import { createCursorCodec } from "../../kernel/http/pagination";
import { describe, expect, it } from "vitest";
import type { UserIdentityResolver } from "../../kernel/auth/user-identity";
import {
  requestsFingerprint,
  sessionErrorsFingerprint,
  sessionTimelineFingerprint,
  sessionsFingerprint,
} from "./pagination";
import type { ObservabilityAccess } from "./read-ports";
import { createObservabilityReadService } from "./read-service";
import {
  createMemoryObservabilityReadStore,
  memoryOccurrence,
  memorySpan,
  type MemoryObservabilitySeed,
} from "./testing/memory-read-store";

const ORG = "org-1";
const FROM = new Date("2026-12-01T00:00:00.000Z");
const TO = new Date("2026-12-02T00:00:00.000Z");
const NOW = new Date("2026-12-02T00:00:00.000Z");
const WINDOW = { from: FROM, to: TO };
const ALL: ObservabilityAccess = { analytics: true, replay: true, traces: true };
const ANALYTICS: ObservabilityAccess = { analytics: true, replay: false, traces: false };
const REPLAY: ObservabilityAccess = { analytics: false, replay: true, traces: false };
const TRACES: ObservabilityAccess = { analytics: false, replay: false, traces: true };

const codec = createCursorCodec({ keys: [{ version: "test", secret: "t".repeat(32) }] });

function sid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}
function traceId(n: number): string {
  return n.toString(16).padStart(32, "0");
}
function spanId(n: number): string {
  return n.toString(16).padStart(16, "0");
}
function at(minute: number, second = 0): Date {
  return new Date(Date.UTC(2026, 11, 1, 10, minute, second));
}

function offset(base: Date, ms: number): Date {
  return new Date(base.getTime() + ms);
}

const PROFILES: Record<string, { email: string; displayName: string }> = {
  "user-jane": { email: "jane@example.com", displayName: "Jane Doe" },
  "user-error": { email: "err@example.com", displayName: "Error User" },
  "user-span": { email: "span@example.com", displayName: "Span User" },
  "user-anon": { email: "anon@example.com", displayName: "Analytics User" },
};

function identity(): UserIdentityResolver {
  return {
    async resolve(orgId, userId) {
      const profile = PROFILES[userId];
      return profile ? { userId, ...profile } : null;
    },
    async resolveMany(_orgId, userIds) {
      const out: Record<string, { userId: string; email: string; displayName: string } | null> = {};
      for (const userId of userIds)
        out[userId] = PROFILES[userId] ? { userId, ...PROFILES[userId]! } : null;
      return out;
    },
    async findIdByEmail(_orgId, email) {
      return email.toLowerCase() === "jane@example.com" ? "user-jane" : null;
    },
  };
}

function service(seed: MemoryObservabilitySeed, identities: UserIdentityResolver = identity()) {
  return createObservabilityReadService({
    store: createMemoryObservabilityReadStore(seed),
    identity: identities,
    retention: async () => ({
      retentionDays: 30,
      maxBytes: 5 * 1024 ** 3,
      source: "default",
      state: "ok",
      updatedAt: null,
    }),
    cursorCodec: codec,
    now: () => NOW,
  });
}

function baseSeed(): MemoryObservabilitySeed {
  return {
    events: [
      {
        eventId: "e-1",
        sessionId: sid(1),
        timestamp: at(0),
        eventType: "page_view",
        pageKey: "/home",
        meta: {},
      },
      {
        eventId: "e-2",
        sessionId: sid(1),
        timestamp: at(1),
        eventType: "add_to_cart",
        pageKey: "/home",
        meta: { userId: "user-anon" },
      },
      {
        eventId: "legacy-error",
        sessionId: sid(1),
        timestamp: at(3),
        eventType: "frontend.error",
        pageKey: "/legacy",
        meta: {},
      },
      {
        eventId: "chunk-r",
        sessionId: sid(4),
        timestamp: at(6),
        eventType: "session_replay.chunk",
        meta: {},
      },
    ],
    occurrences: [
      memoryOccurrence({
        occurrenceId: "occ-1",
        sessionId: sid(2),
        userId: "user-error",
        timestamp: at(4),
        traceId: traceId(9),
      }),
    ],
    spans: [
      memorySpan({
        spanId: spanId(1),
        traceId: traceId(1),
        sessionId: sid(3),
        userId: "user-span",
        startTime: at(5),
        name: "POST /api/checkout",
        route: "/api/checkout",
        kind: "server",
        outcome: "error",
        status: "error",
      }),
      memorySpan({
        spanId: spanId(2),
        traceId: traceId(1),
        parentSpanId: spanId(1),
        sessionId: sid(3),
        userId: "user-span",
        startTime: at(5, 1),
        durationMs: 20,
        name: "INSERT orders",
      }),
    ],
    chunks: [
      {
        sessionId: sid(4),
        eventId: "chunk-row-1",
        timestamp: at(6),
        storageKey: "replays/org/4/chunk.json",
        bytes: 10,
      },
      {
        sessionId: sid(4),
        eventId: "chunk-row-2",
        timestamp: at(7),
        storageKey: "replays/org/4/chunk2.json",
        bytes: null,
      },
    ],
  };
}

describe("listSessions — union, counts and identity", () => {
  it("includes sessions from events, occurrences, spans and replay chunks with permission-gated counts", async () => {
    const read = service(baseSeed());
    const page = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      { limit: 25, position: null },
      ALL,
    );
    expect(page.items.map((item) => item.sessionId).sort()).toEqual(
      [sid(1), sid(2), sid(3), sid(4)].sort(),
    );
    const byId = new Map(page.items.map((item) => [item.sessionId, item]));
    expect(byId.get(sid(1))).toMatchObject({
      userId: "user-anon",
      userEmail: "anon@example.com",
      userDisplayName: "Analytics User",
      eventCount: 2,
      pageCount: 1,
      errorCount: 0,
      requestCount: 0,
      hasRecording: false,
    });
    expect(byId.get(sid(2))).toMatchObject({
      userId: "user-error",
      eventCount: 0,
      pageCount: 0,
      errorCount: 1,
      requestCount: 0,
      hasRecording: false,
    });
    expect(byId.get(sid(3))).toMatchObject({
      userId: "user-span",
      requestCount: 1,
      eventCount: 0,
      hasRecording: false,
    });
    expect(byId.get(sid(4))).toMatchObject({
      userId: null,
      userEmail: null,
      eventCount: 0,
      errorCount: 0,
      requestCount: 0,
      hasRecording: true,
    });
    // Sorted by last activity desc.
    expect(page.items.map((item) => item.sessionId)).toEqual([sid(4), sid(3), sid(2), sid(1)]);
  });

  it("omits restricted counts for an analytics-only caller and never invents zeroes", async () => {
    const read = service(baseSeed());
    const page = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      { limit: 25, position: null },
      ANALYTICS,
    );
    for (const item of page.items) {
      expect(item).toHaveProperty("eventCount");
      expect(item).toHaveProperty("pageCount");
      expect(item).toHaveProperty("errorCount");
      expect(item).not.toHaveProperty("requestCount");
      expect(item).not.toHaveProperty("hasRecording");
    }
  });

  it("returns only replay-gated fields for a replay-only caller and only trace counts for traces", async () => {
    const read = service(baseSeed());
    const replay = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      { limit: 25, position: null },
      REPLAY,
    );
    for (const item of replay.items) {
      expect(item).not.toHaveProperty("eventCount");
      expect(item).not.toHaveProperty("requestCount");
      expect(item).toHaveProperty("hasRecording");
    }
    const traces = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      { limit: 25, position: null },
      TRACES,
    );
    for (const item of traces.items) {
      expect(item).toHaveProperty("requestCount");
      expect(item).not.toHaveProperty("eventCount");
      expect(item).not.toHaveProperty("hasRecording");
    }
  });

  it("resolves q by session UUID, verified user id, and email through the server resolver; no directory-name search", async () => {
    const read = service(baseSeed());
    const bySession = await read.listSessions(
      ORG,
      { from: FROM, to: TO, q: sid(3) },
      { limit: 25, position: null },
      ALL,
    );
    expect(bySession.items.map((item) => item.sessionId)).toEqual([sid(3)]);
    const byUser = await read.listSessions(
      ORG,
      { from: FROM, to: TO, q: "user-jane" },
      { limit: 25, position: null },
      ALL,
    );
    expect(byUser.items).toEqual([]);
    const seeded = service({
      ...baseSeed(),
      events: [
        {
          eventId: "e-a",
          sessionId: sid(10),
          timestamp: at(0),
          eventType: "page_view",
          meta: { userId: "user-jane" },
        },
      ],
    });
    const byEmail = await seeded.listSessions(
      ORG,
      { from: FROM, to: TO, q: "Jane@Example.com" },
      { limit: 25, position: null },
      ALL,
    );
    expect(byEmail.items.map((item) => item.sessionId)).toEqual([sid(10)]);
    expect(byEmail.items[0]).toMatchObject({
      userId: "user-jane",
      userEmail: "jane@example.com",
      userDisplayName: "Jane Doe",
    });
    const byId = await seeded.listSessions(
      ORG,
      { from: FROM, to: TO, q: "user-jane" },
      { limit: 25, position: null },
      ALL,
    );
    expect(byId.items.map((item) => item.sessionId)).toEqual([sid(10)]);
    const byName = await seeded.listSessions(
      ORG,
      { from: FROM, to: TO, q: "Jane Doe" },
      { limit: 25, position: null },
      ALL,
    );
    expect(byName.items).toEqual([]);
    const missingEmail = await seeded.listSessions(
      ORG,
      { from: FROM, to: TO, q: "nobody@example.com" },
      { limit: 25, position: null },
      ALL,
    );
    expect(missingEmail.items).toEqual([]);
  });

  it("picks the latest verified user from spans/occurrences before analytics meta", async () => {
    const seed = baseSeed();
    seed.occurrences = [
      memoryOccurrence({
        occurrenceId: "occ-x",
        sessionId: sid(1),
        userId: "user-error",
        timestamp: at(8),
      }),
    ];
    const read = service(seed);
    const page = await read.listSessions(
      ORG,
      { from: FROM, to: TO, q: sid(1) },
      { limit: 25, position: null },
      ALL,
    );
    expect(page.items[0]?.userId).toBe("user-error");
  });
});

describe("session detail and replay", () => {
  it("returns available sections and omits replay entirely for an analytics-only caller", async () => {
    const read = service(baseSeed());
    const detail = await read.getSession(ORG, sid(4), WINDOW, ANALYTICS);
    expect(detail).not.toBeNull();
    expect(detail?.sections).toEqual({
      timeline: true,
      errors: true,
      requests: false,
      replay: false,
    });
    expect(detail).not.toHaveProperty("replay");
    expect(detail?.session).not.toHaveProperty("hasRecording");
    expect(detail?.session).not.toHaveProperty("requestCount");
  });

  it("returns chunk metadata and retention policy only for session:replay", async () => {
    const read = service(baseSeed());
    const detail = await read.getSession(ORG, sid(4), WINDOW, REPLAY);
    expect(detail?.sections).toEqual({
      timeline: false,
      errors: false,
      requests: false,
      replay: true,
    });
    expect(detail?.session).toMatchObject({ hasRecording: true });
    expect(detail?.session).not.toHaveProperty("eventCount");
    expect(detail?.replay).toMatchObject({
      chunkCount: 2,
      expiredChunkCount: 0,
      retention: { retentionDays: 30 },
    });
    expect(detail?.replay?.chunks.map((chunk) => chunk.storageKey)).toEqual([
      "replays/org/4/chunk.json",
      "replays/org/4/chunk2.json",
    ]);
    expect(detail?.replay?.chunks[0]).toMatchObject({ bytes: 10, expired: false });
  });

  it("returns 404 (null) for the wrong window and never crosses org", async () => {
    const read = service(baseSeed());
    const later = {
      from: new Date("2026-12-03T00:00:00.000Z"),
      to: new Date("2026-12-04T00:00:00.000Z"),
    };
    expect(await read.getSession(ORG, sid(1), later, ALL)).toBeNull();
  });
});

describe("pagination — stable cursors over 60+ sessions", () => {
  function manySessions(): MemoryObservabilitySeed {
    const events = [];
    for (let index = 1; index <= 65; index += 1) {
      events.push({
        eventId: `e-${index}`,
        sessionId: sid(index),
        timestamp: new Date(FROM.getTime() + index * 60_000),
        eventType: "page_view",
        pageKey: "/x",
        meta: {},
      });
    }
    return { events };
  }

  it("walks every row once with nextCursor and returns the earlier page with previousCursor", async () => {
    const read = service(manySessions());
    const first = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      { limit: 25, position: null },
      ALL,
    );
    expect(first.items).toHaveLength(25);
    expect(first.previousCursor).toBeNull();
    expect(first.nextCursor).toBeTruthy();
    const second = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      {
        limit: 25,
        position: codec.decode(first.nextCursor!, {
          kind: "observability.sessions",
          fingerprint: fingerprintFor(),
        }),
      },
      ALL,
    );
    expect(second.items).toHaveLength(25);
    expect(second.previousCursor).toBeTruthy();
    const back = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      {
        limit: 25,
        position: codec.decode(second.previousCursor!, {
          kind: "observability.sessions",
          fingerprint: fingerprintFor(),
        }),
      },
      ALL,
    );
    expect(back.items).toEqual(first.items);
    let position = first.nextCursor;
    const seen = new Set(first.items.map((item) => item.sessionId));
    for (let page = 0; page < 4 && position; page += 1) {
      const decoded = codec.decode(position, {
        kind: "observability.sessions",
        fingerprint: fingerprintFor(),
      });
      const next = await read.listSessions(
        ORG,
        { from: FROM, to: TO },
        { limit: 25, position: decoded },
        ALL,
      );
      for (const item of next.items) {
        expect(seen.has(item.sessionId)).toBe(false);
        seen.add(item.sessionId);
      }
      position = next.nextCursor;
      if (!position) break;
    }
    expect(seen.size).toBe(65);
  });

  it("keeps the old cursor valid after a newer session is inserted (no duplicates, no gap)", async () => {
    const seed = manySessions();
    const read = service(seed);
    const first = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      { limit: 10, position: null },
      ALL,
    );
    const fingerprint = fingerprintFor();
    seed.events!.push({
      eventId: "e-new",
      sessionId: sid(999),
      timestamp: new Date(TO.getTime() - 1000),
      eventType: "page_view",
      pageKey: "/x",
      meta: {},
    });
    const secondSeed = service(seed);
    const second = await secondSeed.listSessions(
      ORG,
      { from: FROM, to: TO },
      {
        limit: 10,
        position: codec.decode(first.nextCursor!, { kind: "observability.sessions", fingerprint }),
      },
      ALL,
    );
    const firstIds = new Set(first.items.map((item) => item.sessionId));
    for (const item of second.items) expect(firstIds.has(item.sessionId)).toBe(false);
    expect(second.items[0]?.sessionId).toBe(sid(55));
  });

  it("rejects a cursor whose fingerprint no longer matches the filters", async () => {
    const read = service(manySessions());
    const first = await read.listSessions(
      ORG,
      { from: FROM, to: TO },
      { limit: 5, position: null },
      ALL,
    );
    expect(() =>
      codec.decode(first.nextCursor!, {
        kind: "observability.sessions",
        fingerprint: "0".repeat(64),
      }),
    ).toThrow(InvalidCursorError);
  });
});

function fingerprintFor(): string {
  return sessionsFingerprint({ orgId: ORG, from: FROM, to: TO, q: null });
}

describe("session timeline — dedup, ordering and request markers", () => {
  function timelineSeed(): MemoryObservabilitySeed {
    return {
      events: [
        {
          eventId: "ev-1",
          sessionId: sid(1),
          timestamp: at(0),
          eventType: "page_view",
          pageKey: "/home",
          meta: { token: "secret-token-value" },
        },
        {
          eventId: "ev-1",
          sessionId: sid(1),
          timestamp: at(0),
          eventType: "page_view",
          pageKey: "/home",
          meta: {},
        },
        {
          eventId: "ev-2",
          sessionId: sid(1),
          timestamp: at(2),
          eventType: "add_to_cart",
          pageKey: "/cart",
          meta: {},
        },
        {
          eventId: "chunk",
          sessionId: sid(1),
          timestamp: at(3),
          eventType: "session_replay.chunk",
          meta: {},
        },
        {
          eventId: "legacy",
          sessionId: sid(1),
          timestamp: at(4),
          eventType: "frontend.error",
          meta: {},
        },
        {
          eventId: "ev-3",
          sessionId: sid(1),
          timestamp: at(8),
          eventType: "checkout",
          pageKey: "/checkout",
          meta: {},
        },
      ],
      occurrences: [
        memoryOccurrence({
          occurrenceId: "occ-1",
          sessionId: sid(1),
          timestamp: at(5),
          userId: "user-1",
          message: "payment failed",
          traceId: traceId(1),
        }),
      ],
      spans: [
        memorySpan({
          spanId: spanId(1),
          traceId: traceId(1),
          sessionId: sid(1),
          startTime: at(6),
          name: "POST /api/checkout",
          route: "/api/checkout",
          kind: "server",
          outcome: "error",
        }),
        memorySpan({
          spanId: spanId(2),
          traceId: traceId(1),
          parentSpanId: spanId(1),
          sessionId: sid(1),
          startTime: at(6, 1),
          name: "INSERT",
          outcome: "error",
        }),
        memorySpan({
          spanId: spanId(3),
          traceId: traceId(2),
          sessionId: sid(1),
          startTime: at(7),
          name: "GET /api/cart",
          route: "/api/cart",
          kind: "server",
        }),
        memorySpan({
          spanId: spanId(4),
          traceId: traceId(2),
          parentSpanId: spanId(3),
          startTime: at(7, 1),
          name: "SELECT orders",
          kind: "internal",
        }),
      ],
    };
  }

  it("orders events, errors and one marker per trace, excluding replay chunks and legacy frontend.error", async () => {
    const read = service(timelineSeed());
    const page = await read.getSessionTimeline(
      ORG,
      sid(1).toUpperCase(),
      WINDOW,
      {
        limit: 50,
        position: null,
      },
      ALL,
    );
    expect(page.items.map((item) => `${item.kind}:${item.id}`)).toEqual([
      "event:ev-1",
      "event:ev-2",
      "error:occ-1",
      "request:00000000000000000000000000000001",
      "request:00000000000000000000000000000002",
      "event:ev-3",
    ]);
    const request = page.items.find((item) => item.kind === "request" && item.id === traceId(1));
    expect(request).toMatchObject({
      kind: "request",
      route: "/api/checkout",
      outcome: "error",
      spanCount: 2,
    });
    const requestWithSessionlessChild = page.items.find(
      (item) => item.kind === "request" && item.id === traceId(2),
    );
    expect(requestWithSessionlessChild).toMatchObject({
      kind: "request",
      route: "/api/cart",
      spanCount: 2,
    });
    expect(JSON.stringify(page)).not.toContain("secret-token-value");
    for (const event of page.items.filter((item) => item.kind === "event")) {
      expect(event).not.toHaveProperty("meta");
    }
  });

  it("aggregates session-less children of a session's trace only inside the window", async () => {
    const spans = [
      memorySpan({
        spanId: spanId(10),
        traceId: traceId(10),
        sessionId: sid(1),
        startTime: at(1),
        name: "GET /api/cart",
        kind: "server",
      }),
      memorySpan({
        spanId: spanId(11),
        traceId: traceId(10),
        parentSpanId: spanId(10),
        startTime: at(1, 1),
        name: "SELECT cart",
        kind: "internal",
      }),
      memorySpan({
        spanId: spanId(12),
        traceId: traceId(10),
        parentSpanId: spanId(10),
        startTime: new Date(TO.getTime() + 1000),
        name: "SELECT outside window",
        kind: "internal",
      }),
      // The session's only span of trace 11 is outside the window; its session-less child inside
      // the window must not create a marker for this session.
      memorySpan({
        spanId: spanId(13),
        traceId: traceId(11),
        sessionId: sid(1),
        startTime: new Date(FROM.getTime() - 1000),
        name: "GET /api/outside",
        kind: "server",
      }),
      memorySpan({
        spanId: spanId(14),
        traceId: traceId(11),
        parentSpanId: spanId(13),
        startTime: at(2),
        name: "SELECT orders",
        kind: "internal",
      }),
    ];
    const read = service({
      events: [
        {
          eventId: "ev-pin",
          sessionId: sid(1),
          timestamp: at(1),
          eventType: "page_view",
          pageKey: "/cart",
          meta: {},
        },
      ],
      spans,
    });
    const page = await read.getSessionTimeline(
      ORG,
      sid(1),
      WINDOW,
      { limit: 50, position: null },
      ALL,
    );
    const markers = page.items.filter((item) => item.kind === "request");
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      id: traceId(10),
      spanCount: 2,
    });
  });

  it("omits request markers and trace ids for analytics-only callers; trace viewers get both", async () => {
    const read = service(timelineSeed());
    const analyticsOnly = await read.getSessionTimeline(
      ORG,
      sid(1),
      WINDOW,
      { limit: 50, position: null },
      ANALYTICS,
    );
    expect(analyticsOnly.items.some((item) => item.kind === "request")).toBe(false);
    const errorMarker = analyticsOnly.items.find((item) => item.kind === "error");
    expect(errorMarker).toMatchObject({ kind: "error", traceId: null });
    expect(JSON.stringify(analyticsOnly)).not.toContain(traceId(1));

    const withTraces = await read.getSessionTimeline(
      ORG,
      sid(1),
      WINDOW,
      { limit: 50, position: null },
      ALL,
    );
    expect(withTraces.items.filter((item) => item.kind === "request")).toHaveLength(2);
    expect(withTraces.items.find((item) => item.kind === "error")).toMatchObject({
      traceId: traceId(1),
    });
  });

  it("pages a 60+ entry timeline with stable cursors and previous navigation", async () => {
    const events = [];
    for (let index = 1; index <= 65; index += 1) {
      events.push({
        eventId: `ev-${String(index).padStart(3, "0")}`,
        sessionId: sid(1),
        timestamp: new Date(FROM.getTime() + index * 1000),
        eventType: "page_view",
        pageKey: "/x",
        meta: {},
      });
    }
    const read = service({ events });
    const fingerprint = sessionTimelineFingerprint({
      orgId: ORG,
      sessionId: sid(1),
      from: FROM,
      to: TO,
    });
    const seen: string[] = [];
    let position = null as null | readonly (string | number | boolean | null)[];
    for (let index = 0; index < 5; index += 1) {
      const page = await read.getSessionTimeline(ORG, sid(1), WINDOW, { limit: 20, position }, ALL);
      for (const item of page.items) seen.push(item.id);
      if (!page.nextCursor) {
        expect(page.items.length).toBeGreaterThan(0);
        break;
      }
      position = codec.decode(page.nextCursor, {
        kind: "observability.sessionTimeline",
        fingerprint,
      });
    }
    expect(seen).toHaveLength(65);
    expect(new Set(seen).size).toBe(65);
    // Walking back from page 3 to page 2 replays the exact page 2 rows.
    const page1 = await read.getSessionTimeline(
      ORG,
      sid(1),
      WINDOW,
      { limit: 20, position: null },
      ALL,
    );
    const page2 = await read.getSessionTimeline(
      ORG,
      sid(1),
      WINDOW,
      {
        limit: 20,
        position: codec.decode(page1.nextCursor!, {
          kind: "observability.sessionTimeline",
          fingerprint,
        }),
      },
      ALL,
    );
    expect(page2.previousCursor).toBeTruthy();
    const back = await read.getSessionTimeline(
      ORG,
      sid(1),
      WINDOW,
      {
        limit: 20,
        position: codec.decode(page2.previousCursor!, {
          kind: "observability.sessionTimeline",
          fingerprint,
        }),
      },
      ALL,
    );
    expect(back.items.map((item) => item.id)).toEqual(page1.items.map((item) => item.id));
  });
});

describe("session errors page", () => {
  it("lists occurrences newest first with a stable cursor", async () => {
    const occurrences = [1, 2, 3].map((index) =>
      memoryOccurrence({
        occurrenceId: `occ-${index}`,
        sessionId: sid(1),
        timestamp: at(index * 10),
      }),
    );
    const read = service({ occurrences });
    const first = await read.getSessionErrors(
      ORG,
      sid(1),
      WINDOW,
      { limit: 2, position: null },
      ALL,
    );
    expect(first.items.map((item) => item.occurrenceId)).toEqual(["occ-3", "occ-2"]);
    const fingerprint = sessionErrorsFingerprint({
      orgId: ORG,
      sessionId: sid(1),
      from: FROM,
      to: TO,
    });
    const second = await read.getSessionErrors(
      ORG,
      sid(1),
      WINDOW,
      {
        limit: 2,
        position: codec.decode(first.nextCursor!, {
          kind: "observability.sessionErrors",
          fingerprint,
        }),
      },
      ALL,
    );
    expect(second.items.map((item) => item.occurrenceId)).toEqual(["occ-1"]);
    expect(second.previousCursor).toBeTruthy();
    const back = await read.getSessionErrors(
      ORG,
      sid(1),
      WINDOW,
      {
        limit: 2,
        position: codec.decode(second.previousCursor!, {
          kind: "observability.sessionErrors",
          fingerprint,
        }),
      },
      ALL,
    );
    expect(back.items.map((item) => item.occurrenceId)).toEqual(["occ-3", "occ-2"]);
  });

  it("omits trace, span and request ids for analytics-only callers; trace viewers get them", async () => {
    const occurrences = [
      memoryOccurrence({
        occurrenceId: "occ-trace",
        sessionId: sid(1),
        timestamp: at(3),
        traceId: traceId(4),
        spanId: spanId(7),
        requestId: "req-7",
      }),
    ];
    const read = service({ occurrences });
    const analyticsOnly = await read.getSessionErrors(
      ORG,
      sid(1),
      WINDOW,
      { limit: 10, position: null },
      ANALYTICS,
    );
    expect(analyticsOnly.items[0]).toMatchObject({
      occurrenceId: "occ-trace",
      traceId: null,
      spanId: null,
      requestId: null,
    });
    const withTraces = await read.getSessionErrors(
      ORG,
      sid(1),
      WINDOW,
      { limit: 10, position: null },
      ALL,
    );
    expect(withTraces.items[0]).toMatchObject({
      traceId: traceId(4),
      spanId: spanId(7),
      requestId: "req-7",
    });
  });

  it("answers null for an unknown session (route 404)", async () => {
    const read = service({
      occurrences: [memoryOccurrence({ occurrenceId: "occ-1", sessionId: sid(1) })],
    });
    expect(
      await read.getSessionErrors(ORG, sid(99), WINDOW, { limit: 10, position: null }, ALL),
    ).toBeNull();
    expect(
      await read.getSessionTimeline(ORG, sid(99), WINDOW, { limit: 10, position: null }, ALL),
    ).toBeNull();
  });
});

describe("requests list and trace detail", () => {
  function requestSeed(): MemoryObservabilitySeed {
    const base = at(0);
    return {
      spans: [
        // Trace 1: browser root (no route) at 10:00, fetch child, server child with route + error.
        memorySpan({
          spanId: spanId(1),
          traceId: traceId(1),
          sessionId: sid(1),
          userId: "user-jane",
          startTime: base,
          name: "action",
          kind: "action",
          durationMs: 100,
          attributes: {
            "session.id": sid(1),
            "user.id": "user-jane",
            "http.method": "POST",
          },
        }),
        memorySpan({
          spanId: spanId(2),
          traceId: traceId(1),
          parentSpanId: spanId(1),
          sessionId: sid(1),
          userId: "user-jane",
          startTime: offset(base, 10),
          name: "fetch",
          kind: "fetch",
        }),
        memorySpan({
          spanId: spanId(3),
          traceId: traceId(1),
          parentSpanId: spanId(2),
          sessionId: sid(1),
          userId: "user-jane",
          startTime: offset(base, 20),
          name: "POST /api/checkout",
          kind: "server",
          route: "/api/checkout",
          outcome: "error",
          status: "error",
          durationMs: 60,
        }),
        // Trace 2: only parented spans (no null parent) — root is earliest.
        memorySpan({
          spanId: spanId(4),
          traceId: traceId(2),
          parentSpanId: "missing-parent",
          sessionId: sid(2),
          startTime: at(1),
          name: "GET /api/cart",
          kind: "server",
          route: "/api/cart",
          outcome: "rejected",
          durationMs: 20,
        }),
        memorySpan({
          spanId: spanId(5),
          traceId: traceId(2),
          parentSpanId: spanId(4),
          sessionId: sid(2),
          startTime: offset(at(1), 5),
          name: "DB SELECT",
          kind: "internal",
          durationMs: 5,
        }),
      ],
    };
  }

  it("aggregates root, worst outcome, duration, session/user and route fallback per trace", async () => {
    const read = service(requestSeed());
    const page = await read.listRequests(
      ORG,
      { from: FROM, to: TO },
      { limit: 25, position: null },
      ALL,
    );
    expect(page.items.map((item) => item.traceId)).toEqual([traceId(2), traceId(1)]);
    const trace1 = page.items.find((item) => item.traceId === traceId(1));
    expect(trace1).toMatchObject({
      rootSpanId: spanId(1),
      rootName: "action",
      route: "/api/checkout",
      outcome: "error",
      status: "error",
      durationMs: 100,
      spanCount: 3,
      sessionId: sid(1),
      userId: "user-jane",
    });
    const trace2 = page.items.find((item) => item.traceId === traceId(2));
    expect(trace2).toMatchObject({
      rootSpanId: spanId(4),
      rootName: "GET /api/cart",
      route: "/api/cart",
      outcome: "rejected",
      status: "ok",
      sessionId: sid(2),
    });
  });

  it("omits session/user correlation for traces-only callers and restores it with session access", async () => {
    const read = service(requestSeed());
    const tracesOnly = await read.listRequests(
      ORG,
      { from: FROM, to: TO },
      { limit: 25, position: null },
      TRACES,
    );
    const trace1 = tracesOnly.items.find((item) => item.traceId === traceId(1));
    expect(trace1).toMatchObject({ sessionId: null, userId: null });
    const detail = await read.getRequestTrace(ORG, traceId(1), undefined, TRACES);
    expect(detail?.summary).toMatchObject({ sessionId: null, userId: null });
    for (const span of detail?.spans ?? []) {
      expect(span.sessionId).toBeNull();
      expect(span.attributes).not.toHaveProperty("session.id");
      expect(span.attributes).not.toHaveProperty("user.id");
    }
    expect(detail?.spans[0]?.attributes).toMatchObject({ "http.method": "POST" });

    const tracesAndReplay = { analytics: false, replay: true, traces: true };
    const withReplay = await read.listRequests(
      ORG,
      { from: FROM, to: TO },
      { limit: 25, position: null },
      tracesAndReplay,
    );
    expect(withReplay.items.find((item) => item.traceId === traceId(1))).toMatchObject({
      sessionId: sid(1),
      userId: "user-jane",
    });
    const fullDetail = await read.getRequestTrace(ORG, traceId(1), undefined, ALL);
    expect(fullDetail?.summary).toMatchObject({ sessionId: sid(1), userId: "user-jane" });
    expect(fullDetail?.spans[0]?.sessionId).toBe(sid(1));
    expect(fullDetail?.spans[0]?.attributes).toMatchObject({
      "session.id": sid(1),
      "user.id": "user-jane",
    });
  });

  it("aggregates all spans of traces matched by a session filter, including session-less children", async () => {
    const spans = [
      memorySpan({
        spanId: spanId(1),
        traceId: traceId(5),
        sessionId: sid(2),
        startTime: at(0),
        name: "root",
        kind: "server",
        durationMs: 100,
      }),
      memorySpan({
        spanId: spanId(2),
        traceId: traceId(5),
        parentSpanId: spanId(1),
        sessionId: null,
        startTime: offset(at(0), 10),
        name: "child",
        durationMs: 50,
      }),
      memorySpan({
        spanId: spanId(3),
        traceId: traceId(5),
        parentSpanId: spanId(2),
        sessionId: null,
        startTime: offset(at(0), 20),
        name: "grandchild",
        durationMs: 20,
      }),
    ];
    const read = service({ spans });
    const page = await read.listRequests(
      ORG,
      { from: FROM, to: TO, sessionId: sid(2) },
      { limit: 25, position: null },
      ALL,
    );
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      traceId: traceId(5),
      spanCount: 3,
      sessionId: sid(2),
      durationMs: 100,
    });
  });

  it("answers null for an unknown session filter (route 404)", async () => {
    const read = service(requestSeed());
    expect(
      await read.listRequests(
        ORG,
        { from: FROM, to: TO, sessionId: sid(99) },
        { limit: 25, position: null },
        ALL,
      ),
    ).toBeNull();
  });

  it("filters by outcome, route, duration, trace and session", async () => {
    const read = service(requestSeed());
    const byOutcome = await read.listRequests(
      ORG,
      { from: FROM, to: TO, outcome: "error" },
      { limit: 25, position: null },
      ALL,
    );
    expect(byOutcome.items.map((item) => item.traceId)).toEqual([traceId(1)]);
    const byRoute = await read.listRequests(
      ORG,
      { from: FROM, to: TO, route: "/api/cart" },
      { limit: 25, position: null },
      ALL,
    );
    expect(byRoute.items.map((item) => item.traceId)).toEqual([traceId(2)]);
    const byDuration = await read.listRequests(
      ORG,
      { from: FROM, to: TO, minDurationMs: 50 },
      { limit: 25, position: null },
      ALL,
    );
    expect(byDuration.items.map((item) => item.traceId)).toEqual([traceId(1)]);
    const byTrace = await read.listRequests(
      ORG,
      { from: FROM, to: TO, traceId: traceId(2) },
      { limit: 25, position: null },
      ALL,
    );
    expect(byTrace.items.map((item) => item.traceId)).toEqual([traceId(2)]);
    const bySession = await read.listRequests(
      ORG,
      { from: FROM, to: TO, sessionId: sid(2) },
      { limit: 25, position: null },
      ALL,
    );
    expect(bySession.items.map((item) => item.traceId)).toEqual([traceId(2)]);
  });

  it("pages 60+ traces with next/previous cursors and a correct repeat", async () => {
    const spans = [];
    for (let index = 1; index <= 65; index += 1) {
      spans.push(
        memorySpan({
          spanId: spanId(index),
          traceId: traceId(index),
          sessionId: sid(1),
          startTime: new Date(FROM.getTime() + index * 60_000),
          name: `GET /api/${index}`,
          route: `/api/${index}`,
          kind: "server",
        }),
      );
    }
    const read = service({ spans });
    const fingerprint = requestsFingerprint({ orgId: ORG, from: FROM, to: TO });
    const first = await read.listRequests(
      ORG,
      { from: FROM, to: TO },
      { limit: 20, position: null },
      ALL,
    );
    expect(first.items).toHaveLength(20);
    const second = await read.listRequests(
      ORG,
      { from: FROM, to: TO },
      {
        limit: 20,
        position: codec.decode(first.nextCursor!, { kind: "observability.requests", fingerprint }),
      },
      ALL,
    );
    expect(second.items).toHaveLength(20);
    const back = await read.listRequests(
      ORG,
      { from: FROM, to: TO },
      {
        limit: 20,
        position: codec.decode(second.previousCursor!, {
          kind: "observability.requests",
          fingerprint,
        }),
      },
      ALL,
    );
    expect(back.items.map((item) => item.traceId)).toEqual(first.items.map((item) => item.traceId));
    let position = first.nextCursor;
    const seen = new Set(first.items.map((item) => item.traceId));
    for (let index = 0; index < 4 && position; index += 1) {
      const page = await read.listRequests(
        ORG,
        { from: FROM, to: TO },
        {
          limit: 20,
          position: codec.decode(position, { kind: "observability.requests", fingerprint }),
        },
        ALL,
      );
      for (const item of page.items) {
        expect(seen.has(item.traceId)).toBe(false);
        seen.add(item.traceId);
      }
      position = page.nextCursor;
    }
    expect(seen.size).toBe(65);
  });

  it("builds a span tree with depth/offsets, detaches orphans/cycles and caps explicitly", async () => {
    const spans = [
      memorySpan({
        spanId: spanId(1),
        traceId: traceId(1),
        startTime: at(0),
        name: "root",
        durationMs: 100,
      }),
      memorySpan({
        spanId: spanId(2),
        traceId: traceId(1),
        parentSpanId: spanId(1),
        startTime: at(1),
        name: "child",
        durationMs: 50,
      }),
      memorySpan({
        spanId: spanId(3),
        traceId: traceId(1),
        parentSpanId: spanId(2),
        startTime: at(1, 5),
        name: "grandchild",
        attributes: { "db.operation": "INSERT", url: "https://leak" },
      }),
      memorySpan({
        spanId: spanId(4),
        traceId: traceId(1),
        parentSpanId: "not-here",
        startTime: at(2),
        name: "orphan",
      }),
      memorySpan({
        spanId: spanId(5),
        traceId: traceId(1),
        parentSpanId: spanId(6),
        startTime: at(3),
        name: "cycle-a",
      }),
      memorySpan({
        spanId: spanId(6),
        traceId: traceId(1),
        parentSpanId: spanId(5),
        startTime: at(4),
        name: "cycle-b",
      }),
    ];
    const read = service({ spans });
    const detail = await read.getRequestTrace(ORG, traceId(1), undefined, ALL);
    expect(detail?.truncated).toBe(false);
    expect(detail?.spanCount).toBe(6);
    expect(detail?.spans.map((span) => span.spanId)).toEqual([
      spanId(1),
      spanId(2),
      spanId(3),
      spanId(4),
      spanId(5),
      spanId(6),
    ]);
    expect(detail?.spans.map((span) => span.depth)).toEqual([0, 1, 2, 0, 0, 1]);
    expect(detail?.spans[2]).toMatchObject({ startOffsetMs: 65000, parentSpanId: spanId(2) });
    expect(detail?.spans[2]?.attributes).toEqual({ "db.operation": "INSERT" });
    expect(detail?.spans[4]?.parentSpanId).toBeNull();

    const many = [];
    for (let index = 1; index <= 1005; index += 1) {
      many.push(
        memorySpan({
          spanId: spanId(index),
          traceId: traceId(9),
          startTime: new Date(FROM.getTime() + index),
          parentSpanId: index === 1 ? null : spanId(1),
          name: `span-${index}`,
        }),
      );
    }
    const capped = service({ spans: many });
    const big = await capped.getRequestTrace(ORG, traceId(9), undefined, ALL);
    expect(big?.truncated).toBe(true);
    expect(big?.spanCount).toBe(1005);
    expect(big?.spans).toHaveLength(1000);
    expect(big?.summary.spanCount).toBe(1005);
  });

  it("returns null for an unknown or out-of-window trace", async () => {
    const read = service(requestSeed());
    expect(await read.getRequestTrace(ORG, traceId(99), undefined, ALL)).toBeNull();
    expect(
      await read.getRequestTrace(
        ORG,
        traceId(1),
        {
          from: new Date("2026-12-03T00:00:00.000Z"),
          to: new Date("2026-12-04T00:00:00.000Z"),
        },
        ALL,
      ),
    ).toBeNull();
  });
});
