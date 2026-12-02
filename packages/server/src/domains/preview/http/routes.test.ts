import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireActorMock } = vi.hoisted(() => ({ requireActorMock: vi.fn() }));

vi.mock("../../../kernel/auth/http/guards", () => ({ requireHumanPermission: requireActorMock }));

import { signPreviewSession } from "../token";
import { createPreviewRoutes, readPreviewSession } from "./routes";

function api() {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  app.route("/api/preview", createPreviewRoutes());
  return app;
}

describe("preview session routes", () => {
  beforeEach(() => {
    requireActorMock.mockReset();
    requireActorMock.mockResolvedValue({ type: "human", userId: "editor-1" });
  });

  it("mints and activates in one request: the response sets the HttpOnly cookie", async () => {
    const response = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ snapshotId: "snap-1" }),
    });

    expect(response.status).toBe(201);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("nn_preview=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    // No Domain attribute: the cookie must not leak to sibling hosts.
    expect(cookie.toLowerCase()).not.toContain("domain=");

    const body = (await response.json()) as { data: { active: boolean } };
    expect(body.data.active).toBe(true);
    expect(requireActorMock).toHaveBeenCalledWith(expect.anything(), "content:draft_write");
  });

  it("propagates a denied mint without setting a cookie", async () => {
    requireActorMock.mockResolvedValue(new Response("Forbidden", { status: 403 }));
    const response = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("hardens the cookie in production: __Host- name, Secure, still no Domain", async () => {
    vi.stubEnv("NODE_ENV", "production");
    // Production refuses to sign with the development literal, so the mint needs a real secret.
    vi.stubEnv("PREVIEW_SESSION_SECRET", "test-preview-session-secret");
    try {
      const response = await api().request("/api/preview/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ snapshotId: "snap-1" }),
      });
      const cookie = response.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("__Host-nn_preview=");
      expect(cookie).toMatch(/;\s*Secure/i);
      expect(cookie.toLowerCase()).not.toContain("domain=");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("clears the cookie on exit without requiring a session", async () => {
    // Public on purpose: the storefront toolbar has no bearer header, and clearing a preview cookie
    // grants nothing and exposes nothing.
    const response = await api().request("/api/preview/exit", { method: "POST" });
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie") ?? "").toContain("nn_preview=;");
    expect(requireActorMock).not.toHaveBeenCalled();
  });

  it("has no enter route any more (activation happens on mint)", async () => {
    const { token } = signPreviewSession({ orgId: "org-1" });
    const response = await api().request(`/api/preview/enter?token=${encodeURIComponent(token)}`);
    expect(response.status).toBe(404);
  });

  it("reports the active session and reads it from the cookie", async () => {
    const { token } = signPreviewSession({ orgId: "org-1", snapshotId: null });
    const response = await api().request("/api/preview/session", {
      headers: { cookie: `nn_preview=${token}` },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { active: boolean; orgId?: string; snapshotId?: string | null };
    };
    expect(body.data).toMatchObject({ active: true, orgId: "org-1", snapshotId: null });

    const anonymous = await api().request("/api/preview/session");
    expect(((await anonymous.json()) as { data: { active: boolean } }).data.active).toBe(false);
  });

  it("exposes a cookie reader the edge route can trust", async () => {
    const { token } = signPreviewSession({ orgId: "org-2", snapshotId: "snap-9" });
    const app = new Hono();
    let seen: unknown = null;
    app.get("/probe", (c) => {
      seen = readPreviewSession(c);
      return c.text("ok");
    });

    await app.request("/probe", { headers: { cookie: `nn_preview=${token}` } });
    expect(seen).toMatchObject({ orgId: "org-2", snapshotId: "snap-9" });
  });
});
