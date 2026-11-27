import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireActorMock } = vi.hoisted(() => ({ requireActorMock: vi.fn() }));

vi.mock("../auth/guards", () => ({ requireHumanPermission: requireActorMock }));

import { createPreviewApiRoutes, createPreviewEntryRoutes, readPreviewSession } from "./routes";
import { signPreviewSession } from "./token";

function api() {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  app.route("/api/preview", createPreviewApiRoutes());
  app.route("/preview", createPreviewEntryRoutes());
  return app;
}

describe("preview session routes", () => {
  beforeEach(() => {
    requireActorMock.mockReset();
    requireActorMock.mockResolvedValue({ type: "human", userId: "editor-1" });
  });

  it("mints a short-lived session for an editor", async () => {
    const response = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ snapshotId: "snap-1" }),
    });

    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      data: { token: string; enterUrl: string; expiresAt: string };
    };
    expect(body.data.token).toContain(".");
    expect(body.data.enterUrl).toContain("/preview/enter?token=");
    expect(new Date(body.data.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(requireActorMock).toHaveBeenCalledWith(expect.anything(), "content:draft_write");
  });

  it("propagates a denied mint without creating a session", async () => {
    requireActorMock.mockResolvedValue(new Response("Forbidden", { status: 403 }));
    const response = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(403);
  });

  it("sets the cookie on enter and redirects, and clears it on exit", async () => {
    const { token } = signPreviewSession({ orgId: "org-1", snapshotId: "snap-1" });
    const entered = await api().request(`/preview/enter?token=${encodeURIComponent(token)}`, {
      redirect: "manual",
    });

    expect(entered.status).toBe(302);
    expect(entered.headers.get("location")).toBe("/");
    const cookie = entered.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("nn_preview=");
    expect(cookie).toContain("HttpOnly");

    const exited = await api().request("/preview/exit", { method: "POST", redirect: "manual" });
    expect(exited.status).toBe(302);
    expect(exited.headers.get("set-cookie") ?? "").toContain("nn_preview=;");
  });

  it("refuses an invalid or expired entry token", async () => {
    const invalid = await api().request("/preview/enter?token=garbage");
    expect(invalid.status).toBe(400);

    const expired = signPreviewSession({ orgId: "org-1" }, Date.now() - 60 * 60 * 1000, 1);
    const response = await api().request(
      `/preview/enter?token=${encodeURIComponent(expired.token)}`,
    );
    expect(response.status).toBe(400);
  });

  it("reports the active session and reads it from the cookie", async () => {
    const { token } = signPreviewSession({ orgId: "org-1", snapshotId: null });
    const response = await api().request("/preview/session", {
      headers: { cookie: `nn_preview=${token}` },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { active: boolean; orgId?: string; snapshotId?: string | null };
    };
    expect(body.data).toMatchObject({ active: true, orgId: "org-1", snapshotId: null });

    const anonymous = await api().request("/preview/session");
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
