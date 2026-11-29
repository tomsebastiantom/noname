import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { orgMiddleware } from "./org";

function app() {
  const instance = new Hono();
  instance.use("*", orgMiddleware);
  instance.get("/x", (c) => c.json({ orgId: c.get("orgId") }));
  return instance;
}

function headers(extra: Record<string, string> = {}) {
  return { "x-org-id": "org-1", "x-user-id": "user-1", "x-role": "admin", ...extra };
}

afterEach(() => vi.unstubAllEnvs());

describe("orgMiddleware identity guard", () => {
  it("fails closed in production when the shared secret is not configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SERVER_SECRET", "");

    const res = await app().request("/x", { headers: headers() });
    expect(res.status).toBe(503);
  });

  it("keeps local development working without the secret", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("WORKER_SERVER_SECRET", "");

    const res = await app().request("/x", { headers: headers() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ orgId: "org-1" });
  });

  it("accepts a correctly signed identity in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SERVER_SECRET", "test-secret");
    const hmac = createHmac("sha256", "test-secret").update("org-1:user-1:admin").digest("base64");

    const res = await app().request("/x", { headers: headers({ "x-auth-hmac": hmac }) });
    expect(res.status).toBe(200);
  });

  it("rejects an unsigned identity in production when the secret is configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SERVER_SECRET", "test-secret");

    const res = await app().request("/x", { headers: headers() });
    expect(res.status).toBe(401);
  });
});
