import { describe, expect, it } from "vitest";
import {
  BROWSER_SPAN_ATTRIBUTE_KEYS,
  BROWSER_SPAN_ATTRIBUTE_PATTERNS,
  BROWSER_SPAN_KINDS,
  BROWSER_SPAN_MAX_ATTRIBUTE_ENTRIES,
  BROWSER_SPAN_MAX_DURATION_MS,
  BROWSER_SPAN_MAX_PER_BATCH,
  browserSpanIngestSchema,
  browserSpanSchema,
} from "./analytics-spans";

const validSpan = {
  traceId: "0123456789abcdef0123456789abcdef",
  spanId: "0123456789abcdef",
  parentSpanId: "fedcba9876543210",
  sessionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  kind: "fetch" as const,
  name: "fetch" as const,
  startTimeMs: 1_700_000_000_000,
  durationMs: 42,
  status: "ok" as const,
  attributes: {
    "http.method": "GET",
    "http.status_code": "200",
    "page.key": "/admin/platform",
  },
};

describe("browser span wire contract", () => {
  it("accepts the strict { spans } envelope with closed kind/name/status", () => {
    expect(browserSpanIngestSchema.safeParse({ spans: [validSpan] }).success).toBe(true);
    expect(BROWSER_SPAN_KINDS).toEqual(["page_load", "action", "fetch"]);
  });

  it("rejects a bare array and extra top-level claims", () => {
    expect(browserSpanIngestSchema.safeParse([validSpan]).success).toBe(false);
    expect(
      browserSpanIngestSchema.safeParse({
        spans: [validSpan],
        orgId: "spoof",
        userId: "spoof",
        service: "spoof",
        release: "spoof",
        environment: "production",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown span fields and browser claims", () => {
    for (const extra of [
      { orgId: "spoof" },
      { userId: "spoof" },
      { service: "spoof" },
      { release: "spoof" },
      { environment: "production" },
      { url: "/checkout?token=secret" },
    ]) {
      expect(
        browserSpanSchema.safeParse({ ...validSpan, ...extra }).success,
        JSON.stringify(extra),
      ).toBe(false);
    }
  });

  it("rejects a name outside the closed vocabulary or differing from kind", () => {
    expect(
      browserSpanSchema.safeParse({ ...validSpan, name: "fetch GET /secret?token=x" }).success,
    ).toBe(false);
    expect(browserSpanSchema.safeParse({ ...validSpan, name: "action" }).success).toBe(false);
    expect(browserSpanSchema.safeParse({ ...validSpan, kind: "internal" }).success).toBe(false);
    expect(browserSpanSchema.safeParse({ ...validSpan, status: "okay" }).success).toBe(false);
  });

  it("requires valid non-zero W3C ids and a valid opaque session id", () => {
    expect(browserSpanSchema.safeParse({ ...validSpan, traceId: "short" }).success).toBe(false);
    expect(browserSpanSchema.safeParse({ ...validSpan, traceId: "0".repeat(32) }).success).toBe(
      false,
    );
    expect(browserSpanSchema.safeParse({ ...validSpan, spanId: "0".repeat(16) }).success).toBe(
      false,
    );
    expect(
      browserSpanSchema.safeParse({
        ...validSpan,
        spanId: validSpan.spanId,
        parentSpanId: validSpan.spanId,
      }).success,
    ).toBe(false);
    for (const sessionId of ["", "abc", "has space", "has/slash", "q?token=x", "x".repeat(65)]) {
      expect(browserSpanSchema.safeParse({ ...validSpan, sessionId }).success, sessionId).toBe(
        false,
      );
    }
    expect(
      browserSpanSchema.safeParse({ ...validSpan, sessionId: "session-abc_123" }).success,
    ).toBe(true);
  });

  it("bounds duration, batch size, attribute count and attribute lengths", () => {
    expect(browserSpanSchema.safeParse({ ...validSpan, durationMs: -1 }).success).toBe(false);
    expect(
      browserSpanSchema.safeParse({ ...validSpan, durationMs: BROWSER_SPAN_MAX_DURATION_MS + 1 })
        .success,
    ).toBe(false);
    expect(browserSpanSchema.safeParse({ ...validSpan, durationMs: 1.5 }).success).toBe(false);
    expect(
      browserSpanSchema.safeParse({
        ...validSpan,
        attributes: Object.fromEntries(
          Array.from({ length: BROWSER_SPAN_MAX_ATTRIBUTE_ENTRIES + 1 }, (_, index) => [
            `k${index}`,
            "v",
          ]),
        ),
      }).success,
    ).toBe(false);
    expect(
      browserSpanSchema.safeParse({ ...validSpan, attributes: { key: "x".repeat(257) } }).success,
    ).toBe(false);
    const tooMany = Array.from({ length: BROWSER_SPAN_MAX_PER_BATCH + 1 }, () => validSpan);
    expect(browserSpanIngestSchema.safeParse({ spans: tooMany }).success).toBe(false);
    expect(browserSpanIngestSchema.safeParse({ spans: [] }).success).toBe(false);
  });

  it("exposes a closed attribute allowlist with patterns per key", () => {
    expect(BROWSER_SPAN_ATTRIBUTE_KEYS).toEqual([
      "action.name",
      "page.key",
      "http.method",
      "http.status_code",
    ]);
    expect(BROWSER_SPAN_ATTRIBUTE_PATTERNS["http.method"].test("GET")).toBe(true);
    expect(BROWSER_SPAN_ATTRIBUTE_PATTERNS["http.method"].test("TRACE")).toBe(false);
    expect(BROWSER_SPAN_ATTRIBUTE_PATTERNS["action.name"].test("createAudience")).toBe(true);
    expect(BROWSER_SPAN_ATTRIBUTE_PATTERNS["action.name"].test("checkout open?token=x")).toBe(
      false,
    );
    expect(BROWSER_SPAN_ATTRIBUTE_PATTERNS["page.key"].test("/checkout")).toBe(true);
    expect(BROWSER_SPAN_ATTRIBUTE_PATTERNS["page.key"].test("/checkout?token=x")).toBe(false);
    expect(BROWSER_SPAN_ATTRIBUTE_PATTERNS["page.key"].test("https://evil.example")).toBe(false);
  });
});
