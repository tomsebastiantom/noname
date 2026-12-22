import { gzipSync } from "node:zlib";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { orgMiddleware } from "../../../platform/org";
import {
  enrichEventMeta,
  parseErrorIngest,
  parseTrackIngest,
  sanitizeFrontendEvent,
} from "../browser-ingest";
import type { AnalyticsService } from "../ports";
import type { ReplayBlobStorage } from "../replay-storage";
import { createAnalyticsRoutes } from "./api";

function testApp(service: AnalyticsService, replayStorage: ReplayBlobStorage | null = null) {
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/analytics",
    createAnalyticsRoutes(service, replayStorage, async () => []),
  );
  return app;
}

describe("parseTrackIngest", () => {
  it("drops a browser-supplied email/name/userId, nested or not, before the event is stored", () => {
    // Identity for replay is resolved server-side from the verified actor. Storing a client "identity" would be PII with no
    // reader and a label the session could choose for itself.
    const sanitized = sanitizeFrontendEvent({
      eventType: "page_view",
      sessionId: "s1",
      meta: {
        userId: "u1",
        user: { id: "u1", email: "attacker@example.com", name: "Attacker" },
        userEmail: "attacker@example.com",
        userName: "Attacker",
        nested: { userEmail: "inner@example.com", userId: "inner", path: "/" },
      },
    });

    expect(sanitized.meta).toEqual({ nested: { path: "/" } });
  });

  it("accepts batch array", () => {
    const events = [{ eventType: "page_view", sessionId: "s1" }];
    expect(parseTrackIngest(events)).toEqual({ events });
  });

  it("accepts beacon wrapper with events array", () => {
    const body = {
      events: [{ eventType: "page_view", sessionId: "s1" }],
    };
    expect(parseTrackIngest(body)).toEqual(body);
  });
});

describe("parseErrorIngest", () => {
  it("accepts single report wrapper", () => {
    const report = { sessionId: "s1", message: "boom" };
    expect(parseErrorIngest({ report })).toEqual({
      reports: [report],
    });
  });
});

describe("enrichEventMeta", () => {
  it("prefers x-user-id header over client meta", () => {
    expect(enrichEventMeta("user-trusted", { userId: "user-spoofed", url: "/" })).toEqual({
      userId: "user-trusted",
      url: "/",
    });
  });

  it("drops a browser-supplied userId/user as well as email/name, so a session cannot label itself", () => {
    // The replay console stitches identity from `meta.userId`. Leaving the client's value would let an anonymous tab adopt any
    // ZITADEL user and have the console render that person's name and email.
    expect(enrichEventMeta("", { userId: "user-beacon", url: "/" })).toEqual({ url: "/" });
    expect(
      enrichEventMeta("", { message: "boom", user: { id: "user-1", email: "a@b.c" } }),
    ).toEqual({ message: "boom" });
  });

  it("stamps the verified header actor, overriding anything the browser sent", () => {
    expect(enrichEventMeta("user-verified", { userId: "user-beacon", url: "/" })).toEqual({
      userId: "user-verified",
      url: "/",
    });
  });
});

describe("analytics browser ingest routes", () => {
  it("POST /track accepts batch with x-org-id", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const trackBatch = vi.fn(async () => [{ eventId: "e1", accepted: true }]);
    const app = testApp({ track, trackBatch } as unknown as AnalyticsService);

    const res = await app.request("/api/analytics/track", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify([{ eventType: "page_view", sessionId: "s1", meta: { url: "/" } }]),
    });

    expect(res.status).toBe(201);
    expect(track).toHaveBeenCalledWith("org-1", {
      eventType: "page_view",
      sessionId: "s1",
      meta: { url: "/" },
    });
  });

  it("POST /error stores frontend.error events", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const app = testApp({ track } as unknown as AnalyticsService);

    const res = await app.request("/api/analytics/error", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        orgId: "org-1",
        report: { sessionId: "s1", message: "test error" },
      }),
    });

    expect(res.status).toBe(201);
    expect(track).toHaveBeenCalledWith("org-1", {
      eventType: "frontend.error",
      sessionId: "s1",
      meta: { sessionId: "s1", message: "test error" },
    });
  });

  it("POST /replay stores chunk summary", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const app = testApp({ track } as unknown as AnalyticsService);

    const res = await app.request("/api/analytics/replay", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        sessionId: "s1",
        events: [{ type: 1 }, { type: 2 }],
      }),
    });

    expect(res.status).toBe(201);
    expect(track).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        eventType: "session_replay.chunk",
        sessionId: "s1",
        meta: expect.objectContaining({ eventCount: 2, storageKey: null }),
      }),
    );
  });

  it("POST /replay uploads blob when R2 storage is configured", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const putChunk = vi.fn(async () => "replays/org-1/s1/chunk.json");
    const app = testApp({ track } as unknown as AnalyticsService, {
      putChunk,
      getChunk: vi.fn(async () => null),
    });

    const res = await app.request("/api/analytics/replay", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        sessionId: "s1",
        events: [{ type: 1 }],
      }),
    });

    expect(res.status).toBe(201);
    expect(putChunk).toHaveBeenCalledWith(
      "org-1",
      "s1",
      expect.stringMatching(/^\d+-/),
      expect.any(Buffer),
      false,
    );
    expect(track).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        meta: expect.objectContaining({
          storageKey: "replays/org-1/s1/chunk.json",
          compressed: false,
        }),
      }),
    );
  });

  it("POST /replay accepts gzip envelope and stores compressed events blob", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const putChunk = vi.fn(async () => "replays/org-1/s1/chunk.json.gz");
    const app = testApp({ track } as unknown as AnalyticsService, {
      putChunk,
      getChunk: vi.fn(async () => null),
    });

    const envelope = JSON.stringify({
      sessionId: "s1",
      timestamp: 1_700_000_000_000,
      events: [{ type: 2 }],
    });
    const gzipBody = gzipSync(Buffer.from(envelope, "utf8"));

    const res = await app.request("/api/analytics/replay", {
      method: "POST",
      headers: { "Content-Type": "application/gzip", "x-org-id": "org-1" },
      body: gzipBody,
    });

    expect(res.status).toBe(201);
    expect(putChunk).toHaveBeenCalledWith(
      "org-1",
      "s1",
      expect.stringMatching(/^\d+-/),
      expect.any(Buffer),
      true,
    );
    expect(track).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        meta: expect.objectContaining({ compressed: true, eventCount: 1 }),
      }),
    );
  });

  it("POST /replay rejects a non-array events field with 400", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const putChunk = vi.fn(async () => "replays/org-1/s1/chunk.json");
    const app = testApp({ track } as unknown as AnalyticsService, {
      putChunk,
      getChunk: vi.fn(async () => null),
    });

    const res = await app.request("/api/analytics/replay", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({ sessionId: "s1", events: "not-an-array" }),
    });

    expect(res.status).toBe(400);
    expect(putChunk).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it("POST /replay rejects a non-string sessionId with 400", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const putChunk = vi.fn(async () => "replays/org-1/s1/chunk.json");
    const app = testApp({ track } as unknown as AnalyticsService, {
      putChunk,
      getChunk: vi.fn(async () => null),
    });

    const res = await app.request("/api/analytics/replay", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({ sessionId: 42, events: [{ type: 1 }] }),
    });

    expect(res.status).toBe(400);
    expect(putChunk).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it("POST /track ignores body orgId and uses x-org-id header", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const app = testApp({ track } as unknown as AnalyticsService);

    const res = await app.request("/api/analytics/track", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-trusted" },
      body: JSON.stringify({
        orgId: "org-spoofed",
        events: [{ eventType: "page_view", sessionId: "s1" }],
      }),
    });

    expect(res.status).toBe(201);
    expect(track).toHaveBeenCalledWith(
      "org-trusted",
      expect.objectContaining({ eventType: "page_view" }),
    );
  });

  it("POST /track strips spoofed experience attribution from event and metadata", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const app = testApp({ track } as unknown as AnalyticsService);

    const res = await app.request("/api/analytics/track", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        eventType: "page_view",
        sessionId: "s1",
        audienceKey: "vip",
        audienceDefinitionVersion: 7,
        ruleVersion: 3,
        bindingId: "binding-spoofed",
        bindingVersion: 4,
        decisionId: "decision-spoofed",
        pageKey: "/admin",
        locale: "fr-FR",
        requestRegion: "forged",
        meta: {
          url: "/",
          audience: { key: "vip", typeVersion: 7 },
          ruleVersion: 3,
          bindingId: "binding-spoofed",
          decisionId: "decision-spoofed",
          pageKey: "/admin",
          locale: "fr-FR",
          contextHash: "legacy-spoof",
          componentId: "product.hero",
        },
      }),
    });

    expect(res.status).toBe(201);
    expect(track).toHaveBeenCalledWith("org-1", {
      eventType: "page_view",
      sessionId: "s1",
      meta: { url: "/", componentId: "product.hero" },
    });
  });

  it("POST /track merges x-user-id into event meta", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const app = new Hono();
    app.use("*", orgMiddleware);
    app.route(
      "/api/analytics",
      createAnalyticsRoutes({ track } as unknown as AnalyticsService, null, async () => []),
    );

    const res = await app.request("/api/analytics/track", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-org-id": "org-1",
        "x-user-id": "user-42",
      },
      body: JSON.stringify([{ eventType: "page_view", sessionId: "s1", meta: { url: "/" } }]),
    });

    expect(res.status).toBe(201);
    expect(track).toHaveBeenCalledWith("org-1", {
      eventType: "page_view",
      sessionId: "s1",
      meta: { url: "/", userId: "user-42" },
    });
  });

  it("POST /track returns 400 without x-org-id header", async () => {
    const track = vi.fn(async () => ({ eventId: "e1", accepted: true }));
    const app = testApp({ track } as unknown as AnalyticsService);

    const res = await app.request("/api/analytics/track", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orgId: "org-1",
        events: [{ eventType: "page_view", sessionId: "s1" }],
      }),
    });

    expect(res.status).toBe(400);
    expect(track).not.toHaveBeenCalled();
  });

  it("POST /spans accepts browser span batch", async () => {
    const track = vi.fn();
    const trackBatch = vi.fn();
    const app = testApp({ track, trackBatch } as unknown as AnalyticsService);
    const traceId = "a".repeat(32);
    const spanId = "b".repeat(16);

    const res = await app.request("/api/analytics/spans", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        spans: [
          {
            traceId,
            spanId,
            name: "document.load",
            startTimeMs: Date.now() - 100,
            durationMs: 100,
            attributes: { "browser.service": "noname-browser" },
            status: "ok",
          },
          {
            traceId,
            spanId: "c".repeat(16),
            parentSpanId: spanId,
            name: "fetch GET /api/pages",
            startTimeMs: Date.now() - 50,
            durationMs: 50,
            attributes: { "browser.service": "noname-browser", "http.method": "GET" },
            status: "ok",
          },
        ],
      }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { data?: { accepted?: number } };
    expect(body.data?.accepted).toBe(2);
    expect(track).not.toHaveBeenCalled();
  });
});
