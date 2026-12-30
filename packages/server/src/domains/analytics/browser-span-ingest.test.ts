import { describe, expect, it } from "vitest";
import {
  SpanIngestError,
  browserSpansToStored,
  parseSpanIngest,
  sanitizeBrowserSpanAttributes,
} from "./browser-span-ingest";

const nowMs = 1_700_000_010_000;

const validSpan = {
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  parentSpanId: "c".repeat(16),
  sessionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  kind: "fetch" as const,
  name: "fetch" as const,
  startTimeMs: nowMs - 100,
  durationMs: 42,
  status: "ok" as const,
  attributes: {
    "http.method": "GET",
    "http.status_code": "404",
    "page.key": "/checkout",
  },
};

describe("parseSpanIngest", () => {
  it("accepts the strict { spans } envelope and keeps the allowlisted attributes", () => {
    const { spans } = parseSpanIngest({ spans: [validSpan] }, nowMs);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.kind).toBe("fetch");
    expect(spans[0]?.name).toBe("fetch");
    expect(spans[0]?.attributes).toEqual(validSpan.attributes);
  });

  it("rejects the old bare-array envelope and any extra top-level claims", () => {
    expect(() => parseSpanIngest([validSpan], nowMs)).toThrow(SpanIngestError);
    expect(() =>
      parseSpanIngest(
        {
          spans: [validSpan],
          orgId: "spoof-org",
          userId: "spoof-user",
          service: "spoof-service",
          release: "spoof-release",
          environment: "spoof-env",
        },
        nowMs,
      ),
    ).toThrow(SpanIngestError);
  });

  it("rejects a malformed span instead of storing part of a trace", () => {
    for (const bad of [
      { ...validSpan, traceId: "too-short" },
      { ...validSpan, traceId: "0".repeat(32) },
      { ...validSpan, spanId: "0".repeat(16) },
      { ...validSpan, sessionId: "has space" },
      { ...validSpan, kind: "action", name: "fetch" },
      { ...validSpan, name: "fetch GET /api/pages?token=x" },
      { ...validSpan, status: "failed" },
      { ...validSpan, durationMs: -1 },
      { ...validSpan, durationMs: 10 * 60 * 1000 + 1 },
      { ...validSpan, orgId: "spoof-org" },
      { ...validSpan, userId: "spoof-user" },
      { ...validSpan, service: "spoof-service" },
      { ...validSpan, release: "spoof-release" },
      { ...validSpan, environment: "spoof-env" },
      { ...validSpan, url: "https://store.test/path?token=secret" },
    ]) {
      expect(() => parseSpanIngest({ spans: [bad] }, nowMs), JSON.stringify(bad)).toThrow(
        SpanIngestError,
      );
    }
  });

  it("rejects batches with more than 100 spans, an empty batch and impossible timestamps", () => {
    expect(() =>
      parseSpanIngest({ spans: Array.from({ length: 101 }, () => validSpan) }, nowMs),
    ).toThrow(SpanIngestError);
    expect(() => parseSpanIngest({ spans: [] }, nowMs)).toThrow(SpanIngestError);
    expect(() => parseSpanIngest({ spans: [{ ...validSpan, startTimeMs: 0 }] }, nowMs)).toThrow(
      SpanIngestError,
    );
    expect(() =>
      parseSpanIngest({ spans: [{ ...validSpan, startTimeMs: nowMs + 10 * 60 * 1000 }] }, nowMs),
    ).toThrow(SpanIngestError);
  });
});

describe("browser span attribute sanitizer", () => {
  it("drops raw URLs/query/fragment, tokens, headers, bodies, cookies, exception/message text and arbitrary attrs", () => {
    const attributes = sanitizeBrowserSpanAttributes("fetch", {
      "http.method": "POST",
      "http.status_code": "200",
      "page.key": "/checkout",
      "url.full": "https://store.test/checkout?token=top-secret#frag",
      "url.query": "token=top-secret",
      "http.url": "/checkout?token=top-secret",
      "http.target": "/checkout?token=top-secret",
      body: '{"card":"4242424242424242"}',
      "request.body": '{"card":"4242424242424242"}',
      cookie: "session=top-secret",
      headers: "authorization: Bearer top-secret",
      "http.request.header.authorization": "Bearer top-secret",
      "exception.message": "token=top-secret",
      "error.message": "token=top-secret",
      message: "top-secret",
      arbitrary: "text",
      "org.id": "spoof-org",
      "user.id": "spoof-user",
      "service.name": "spoof-service",
      "session.id": "spoof-session",
      "http.method ": "GET",
    });
    expect(attributes).toEqual({
      "http.method": "POST",
      "http.status_code": "200",
      "page.key": "/checkout",
    });
    expect(JSON.stringify(attributes)).not.toContain("top-secret");
  });

  it("drops values outside each closed pattern and attributes on the wrong kind", () => {
    expect(
      sanitizeBrowserSpanAttributes("fetch", {
        "http.method": "TRACE",
        "http.status_code": "9999",
        "page.key": "/checkout?token=top-secret",
        "action.name": "not-a-fetch-attr",
      }),
    ).toEqual({});
    expect(
      sanitizeBrowserSpanAttributes("action", {
        "action.name": "createAudience",
        "http.method": "POST",
        "page.key": "/admin/audiences",
      }),
    ).toEqual({ "action.name": "createAudience", "page.key": "/admin/audiences" });
    expect(sanitizeBrowserSpanAttributes("page_load", { "action.name": "nope" })).toEqual({});
  });
});

describe("browserSpansToStored", () => {
  it("stamps trusted tenant/user/service/release/environment and derives outcome/TTL server-side", () => {
    const { spans } = parseSpanIngest({ spans: [validSpan] }, nowMs);
    const [record] = browserSpansToStored(spans, {
      orgId: "edge-org",
      userId: "edge-user",
      release: "v2026.12.30-9",
      environment: "production",
      nowMs,
    });
    expect(record).toMatchObject({
      orgId: "edge-org",
      userId: "edge-user",
      service: "noname-browser",
      kind: "fetch",
      name: "fetch",
      sessionId: validSpan.sessionId,
      release: "v2026.12.30-9",
      environment: "production",
      outcome: "rejected",
      route: null,
      requestId: null,
      ingestedAtMs: nowMs,
    });
    expect(record?.expiresAtMs).toBe(nowMs + 30 * 24 * 60 * 60 * 1000);
  });

  it("keeps opaque session correlation and an anonymous user when the edge has no actor", () => {
    const { spans } = parseSpanIngest({ spans: [validSpan] }, nowMs);
    const [record] = browserSpansToStored(spans, {
      orgId: "edge-org",
      userId: "",
      release: "dev",
      environment: "development",
      nowMs,
    });
    expect(record?.sessionId).toBe(validSpan.sessionId);
    expect(record?.userId).toBeNull();
  });

  it("stores the page key as route for action/page_load spans only", () => {
    const pageLoad = {
      ...validSpan,
      kind: "page_load" as const,
      name: "page_load" as const,
      attributes: { "page.key": "/checkout" },
    };
    const action = {
      ...validSpan,
      kind: "action" as const,
      name: "action" as const,
      attributes: { "action.name": "checkout_open", "page.key": "/checkout" },
    };
    const { spans } = parseSpanIngest({ spans: [pageLoad, action] }, nowMs);
    const stored = browserSpansToStored(spans, {
      orgId: "edge-org",
      userId: "",
      release: "dev",
      environment: "development",
      nowMs,
    });
    expect(stored[0]?.route).toBe("/checkout");
    expect(stored[1]?.route).toBe("/checkout");
    expect(stored[1]?.attributes["action.name"]).toBe("checkout_open");
  });

  it("ignores browser-supplied org/user/service/release attributes because they are not in the allowlist", () => {
    const attributes = sanitizeBrowserSpanAttributes("fetch", {
      "org.id": "spoof-org",
      "user.id": "spoof-user",
      service: "spoof-service",
      release: "spoof-release",
      environment: "spoof-env",
      "http.method": "GET",
    });
    expect(attributes).toEqual({ "http.method": "GET" });
  });
});
