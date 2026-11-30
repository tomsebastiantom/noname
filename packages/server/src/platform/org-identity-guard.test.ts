import { signHmacIdentity } from "@noname/auth";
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
    const signed = await signHmacIdentity(
      { orgId: "org-1", userId: "user-1", role: "admin" },
      "test-secret",
    );

    const res = await app().request("/x", {
      headers: headers({
        "x-auth-hmac": signed["x-auth-hmac"]!,
        "x-auth-iat": signed["x-auth-iat"]!,
      }),
    });
    expect(res.status).toBe(200);
  });

  it("rejects a replayed identity outside the signing window", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SERVER_SECRET", "test-secret");
    const issuedAtSeconds = Math.floor(Date.now() / 1000) - 3_600;
    const signed = await signHmacIdentity(
      { orgId: "org-1", userId: "user-1", role: "admin" },
      "test-secret",
      { issuedAtSeconds },
    );

    const res = await app().request("/x", {
      headers: headers({
        "x-auth-hmac": signed["x-auth-hmac"]!,
        "x-auth-iat": signed["x-auth-iat"]!,
      }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ reason: "stale" });
  });

  it("rejects a timestamp-less signature instead of treating it as legacy-valid", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SERVER_SECRET", "test-secret");
    const signed = await signHmacIdentity(
      { orgId: "org-1", userId: "user-1", role: "admin" },
      "test-secret",
    );

    const res = await app().request("/x", {
      headers: headers({ "x-auth-hmac": signed["x-auth-hmac"]! }),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ reason: "malformed" });
  });

  it("rejects an unsigned identity in production when the secret is configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("WORKER_SERVER_SECRET", "test-secret");

    const res = await app().request("/x", { headers: headers() });
    expect(res.status).toBe(401);
  });
});
