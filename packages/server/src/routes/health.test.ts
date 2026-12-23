import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mountHealthRoutes } from "./health";

function appWith(identityReady: boolean): Hono {
  const app = new Hono();
  mountHealthRoutes(app, {
    probe: { current: async () => true },
    startedAt: Date.now(),
    identityProbe: async () => identityReady,
  });
  return app;
}

describe("readiness covers the identity provider", () => {
  it("is ready when the database and the identity provider are reachable", async () => {
    const response = await appWith(true).request("/ready");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ready: true,
      checks: { database: true, identityReady: true },
    });
  });

  it("is unready while /health stays live when the identity provider is unreachable", async () => {
    const app = appWith(false);

    const ready = await app.request("/ready");
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({
      ready: false,
      checks: { database: true, identityReady: false },
    });
    expect((await app.request("/health")).status).toBe(200);
  });
});
