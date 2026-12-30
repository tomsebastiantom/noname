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
import type { SpanStore } from "../../../platform/tracing/observability-spans";
import { createAnalyticsRoutes } from "./api";

const noopSpanStore: SpanStore = {
  async write() {},
  async close() {},
};

function testApp(
  service: AnalyticsService,
  replayStorage: ReplayBlobStorage | null = null,
  spanStore?: SpanStore,
) {
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/analytics",
    createAnalyticsRoutes(
      service,
      replayStorage,
      async () => [],
      {},
      { spanStore: spanStore ?? noopSpanStore },
    ),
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
      createAnalyticsRoutes(
        { track } as unknown as AnalyticsService,
        null,
        async () => [],
        {},
        { spanStore: noopSpanStore },
      ),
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

  it("POST /spans stores a sanitized browser span batch with trusted tenant/user and server release", async () => {
    const track = vi.fn();
    const trackBatch = vi.fn();
    const written: unknown[] = [];
    const spanStore: SpanStore = {
      async write(spans) {
        written.push(...spans);
      },
    };
    const app = testApp({ track, trackBatch } as unknown as AnalyticsService, null, spanStore);
    const traceId = "a".repeat(32);
    const spanId = "b".repeat(16);
    const sessionId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const now = Date.now();

    const res = await app.request("/api/analytics/spans", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-org-id": "org-1",
        "x-user-id": "user-7",
      },
      body: JSON.stringify({
        spans: [
          {
            traceId,
            spanId,
            sessionId,
            kind: "page_load",
            name: "page_load",
            startTimeMs: now - 100,
            durationMs: 100,
            attributes: {
              "page.key": "/checkout",
              "url.full": "https://store.test/checkout?token=top-secret",
              "org.id": "spoof-org",
              "user.id": "spoof-user",
            },
            status: "ok",
          },
          {
            traceId,
            spanId: "c".repeat(16),
            parentSpanId: spanId,
            sessionId,
            kind: "fetch",
            name: "fetch",
            startTimeMs: now - 50,
            durationMs: 50,
            attributes: { "http.method": "GET", "http.status_code": "404" },
            status: "ok",
          },
        ],
      }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { data?: { accepted?: number } };
    expect(body.data?.accepted).toBe(2);
    expect(track).not.toHaveBeenCalled();
    expect(written).toHaveLength(2);
    const stored = written as Array<Record<string, unknown>>;
    expect(stored[0]).toMatchObject({
      orgId: "org-1",
      userId: "user-7",
      service: "noname-browser",
      sessionId,
      kind: "page_load",
      name: "page_load",
      route: "/checkout",
      status: "ok",
    });
    expect(stored[1]).toMatchObject({
      orgId: "org-1",
      userId: "user-7",
      kind: "fetch",
      outcome: "rejected",
      route: null,
    });
    expect(JSON.stringify(written)).not.toContain("top-secret");
    expect(JSON.stringify(written)).not.toContain("spoof-org");
    expect(JSON.stringify(written)).not.toContain("spoof-user");
    expect(stored[0]?.release).toBe("dev");
    expect(stored[0]?.environment).toBe("test"); // bun test sets NODE_ENV=test
  });

  it("POST /spans rejects the old bare-array wire and bad shapes", async () => {
    const track = vi.fn();
    let writes = 0;
    const spanStore: SpanStore = {
      async write() {
        writes += 1;
      },
    };
    const app = testApp(
      { track, trackBatch: vi.fn() } as unknown as AnalyticsService,
      null,
      spanStore,
    );
    const span = {
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      sessionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      kind: "fetch",
      name: "fetch",
      startTimeMs: Date.now(),
      durationMs: 1,
      status: "ok",
    };
    for (const body of [
      [span],
      { spans: [{ ...span, kind: "action", name: "fetch" }] },
      { spans: [{ ...span, sessionId: "bad session" }] },
      { spans: [span], orgId: "spoof-org" },
      { spans: [span], userId: "spoof-user" },
    ]) {
      const res = await app.request("/api/analytics/spans", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
    }
    expect(writes).toBe(0);
  });

  it("POST /spans returns 503 when the span store cannot write, rather than falsely acknowledging", async () => {
    const spanStore: SpanStore = {
      async write() {
        throw new Error("clickhouse down");
      },
    };
    const app = testApp({ track: vi.fn() } as unknown as AnalyticsService, null, spanStore);
    const res = await app.request("/api/analytics/spans", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        spans: [
          {
            traceId: "a".repeat(32),
            spanId: "b".repeat(16),
            sessionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
            kind: "fetch",
            name: "fetch",
            startTimeMs: Date.now(),
            durationMs: 1,
            status: "ok",
          },
        ],
      }),
    });
    expect(res.status).toBe(503);
  });
});
