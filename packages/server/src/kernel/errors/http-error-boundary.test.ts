import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ORG_ID_KEY, USER_ID_KEY } from "../../platform/org";
import { DomainError } from "./domain-error";
import { handleDomainError } from "./error-handler";
import { installHttpErrorBoundary } from "./http-error-boundary";
import { recordHttpErrorOccurrence } from "./http-error-boundary";
import type { ErrorObservationSink } from "./error-observation";

const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function testApp(
  identity: { orgId: string; userId: string } = { orgId: "org-1", userId: "user-1" },
) {
  const sink: ErrorObservationSink = { recordInBackground: vi.fn() };
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, identity.orgId);
    c.set(USER_ID_KEY, identity.userId);
    c.set("requestId", "req-1");
    await next();
  });
  installHttpErrorBoundary(app, sink);
  app.get("/direct-500", (c) => c.json({ error: "boom" }, 500));
  app.get("/unhandled", () => {
    throw new Error("kaput");
  });
  app.get("/domain-503", () => {
    throw new DomainError("downstream down", "UNAVAILABLE", 503);
  });
  app.get("/expected-400", () => {
    throw new DomainError("bad input", "VALIDATION_ERROR", 400);
  });
  app.get("/direct-404", (c) => c.json({ error: "missing" }, 404));
  app.get("/ok", (c) => c.json({ ok: true }));
  app.get("/health", (c) => c.json({ error: "unhealthy" }, 500));
  app.get("/ready", (c) => c.json({ error: "not ready" }, 500));
  app.get("/metrics", (c) => c.json({ error: "metrics failed" }, 500));
  app.onError((err, c) => {
    // Mirrors production: one onError recording point, never duplicated by the middleware.
    recordHttpErrorOccurrence(err, c, sink);
    const handled = handleDomainError(err, c);
    if (handled) return handled;
    return c.json({ error: "Internal server error" }, 500);
  });
  return { app, sink };
}

describe("HTTP 5xx/unhandled error boundary", () => {
  it("records a directly returned 500 exactly once with request correlation", async () => {
    const { app, sink } = testApp();
    const response = await app.request("/direct-500", {
      headers: { "x-session-id": SESSION },
    });
    expect(response.status).toBe(500);
    expect(sink.recordInBackground).toHaveBeenCalledTimes(1);
    expect(sink.recordInBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "server",
        service: "api",
        orgId: "org-1",
        userId: "user-1",
        sessionId: SESSION,
        requestId: "req-1",
        route: "GET /direct-500",
        type: "http_500",
        httpStatus: 500,
        message: "HTTP 500 for GET /direct-500",
      }),
    );
  });

  it("records a thrown unhandled error once and lets app.onError produce the response", async () => {
    const { app, sink } = testApp();
    const response = await app.request("/unhandled");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Internal server error" });
    expect(sink.recordInBackground).toHaveBeenCalledTimes(1);
    expect(sink.recordInBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "server",
        route: "GET /unhandled",
        httpStatus: 500,
        type: "Error",
        message: "kaput",
        stack: expect.stringContaining("kaput"),
      }),
    );
  });

  it("records a classified 5xx once but never an expected 4xx", async () => {
    const { app, sink } = testApp();
    const domain503 = await app.request("/domain-503");
    expect(domain503.status).toBe(503);
    expect(sink.recordInBackground).toHaveBeenCalledTimes(1);
    expect(sink.recordInBackground).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "UNAVAILABLE", httpStatus: 503, message: "downstream down" }),
    );

    const expected = await app.request("/expected-400");
    expect(expected.status).toBe(400);
    const missing = await app.request("/direct-404");
    expect(missing.status).toBe(404);
    const ok = await app.request("/ok");
    expect(ok.status).toBe(200);
    expect(sink.recordInBackground).toHaveBeenCalledTimes(1);
  });

  it("excludes platform probe paths and empty-org requests", async () => {
    const { app, sink } = testApp();
    for (const path of ["/health", "/ready", "/metrics"]) {
      const response = await app.request(path);
      expect(response.status).toBe(500);
    }
    const anonymous = testApp({ orgId: "", userId: "" });
    const noOrg = await anonymous.app.request("/direct-500");
    expect(noOrg.status).toBe(500);
    expect(sink.recordInBackground).not.toHaveBeenCalled();
    expect(anonymous.sink.recordInBackground).not.toHaveBeenCalled();
  });
});
