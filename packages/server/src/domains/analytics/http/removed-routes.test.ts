import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createAnalyticsRoutes } from "./api";

describe("removed tenant observability paths", () => {
  const app = new Hono();
  app.route(
    "/api/analytics",
    createAnalyticsRoutes(
      {} as never,
      null,
      (async () => []) as never,
      {},
      { spanStore: { async write() {}, async close() {} } },
    ),
  );

  it("no longer serves the standalone replay session list", async () => {
    const response = await app.request("/api/analytics/replay/sessions");
    expect(response.status).toBe(404);
  });

  it("no longer serves the tenant Jaeger trace read API", async () => {
    expect((await app.request("/api/analytics/traces")).status).toBe(404);
    expect((await app.request("/api/analytics/traces/abc")).status).toBe(404);
  });

  it("keeps the replay chunk and retention routes registered", async () => {
    for (const path of [
      "/api/analytics/replay/chunks/replays/org-1/s1/c.json",
      "/api/analytics/replay/retention",
    ]) {
      const response = await app.request(path);
      // The route exists and answers authentication/validation, not a router 404.
      expect(response.status).not.toBe(404);
    }
  });
});
