import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { orgMiddleware } from "../../../platform/org";
import type { ObservabilityErrorService } from "../ports";
import { createObservabilityErrorIngestRoutes } from "./api";

function testApp(record = vi.fn(async () => undefined)) {
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/analytics",
    createObservabilityErrorIngestRoutes({ record } as unknown as ObservabilityErrorService),
  );
  return { app, record };
}

const REPORT = {
  errorId: "11111111-2222-4333-8444-555555555555",
  sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  requestId: "req-browser-1",
  timestamp: Date.now(),
  type: "unhandled",
  message: "Failed token=abc123 for jane@example.com",
  stack: "Error: failed\n at submit (/main.js:1:1)",
  url: "https://shop.example/checkout?token=url-secret",
  userAgent: "Chrome",
  breadcrumbs: [{ message: "clicked" }],
  tags: { component: "checkout" },
  count: 1,
  // Claims that are never trusted from the browser.
  orgId: "org-spoofed",
  userId: "user-spoofed",
  release: "browser-release",
  environment: "browser-env",
  service: "browser-service",
  user: { id: "user-spoofed", email: "spoof@example.com" },
};

describe("browser error ingest -> occurrence store", () => {
  it("writes the sanitized occurrence directly with server-stamped tenant/user/service", async () => {
    const { app, record } = testApp();
    const res = await app.request("/api/analytics/error", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-org-id": "org-trusted",
        "x-user-id": "user-verified",
      },
      body: JSON.stringify({ report: REPORT }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { accepted: 1 } });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      source: "browser",
      orgId: "org-trusted",
      userId: "user-verified",
      sessionId: REPORT.sessionId,
      occurrenceId: REPORT.errorId,
      traceId: REPORT.traceId,
      spanId: REPORT.spanId,
      requestId: REPORT.requestId,
      timestamp: expect.any(Date),
      service: "web",
      route: REPORT.url,
      url: REPORT.url,
      type: "unhandled",
      message: REPORT.message,
      stack: REPORT.stack,
      breadcrumbs: REPORT.breadcrumbs,
      tags: REPORT.tags,
      userAgent: "Chrome",
      count: 1,
    });
  });

  it("never trusts malformed correlation ids from the browser", async () => {
    const { app, record } = testApp();
    const res = await app.request("/api/analytics/error", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        report: {
          ...REPORT,
          traceId: "not-a-w3c-trace",
          spanId: "c".repeat(15),
          requestId: "bad id with spaces",
        },
      }),
    });
    expect(res.status).toBe(201);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ traceId: "", spanId: "", requestId: "" }),
    );
  });

  it("accepts a batch and counts each report once", async () => {
    const { app, record } = testApp();
    const res = await app.request("/api/analytics/error", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({
        reports: [REPORT, { ...REPORT, errorId: "22222222-3333-4444-8555-666666666666" }],
      }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { accepted: 2 } });
    expect(record).toHaveBeenCalledTimes(2);
  });

  it("refuses an unauthenticated tenant before touching the store", async () => {
    const { app, record } = testApp();
    const res = await app.request("/api/analytics/error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ report: REPORT }),
    });
    expect(res.status).toBe(400);
    expect(record).not.toHaveBeenCalled();
  });

  it("propagates a store failure so the ingest boundary can report the 5xx", async () => {
    const failing = vi.fn(async () => {
      throw new Error("store down");
    });
    const { app } = testApp(failing);
    const res = await app.request("/api/analytics/error", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({ report: REPORT }),
    });
    expect(res.status).toBe(500);
  });
});
