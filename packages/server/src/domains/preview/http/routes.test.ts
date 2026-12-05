import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireActorMock } = vi.hoisted(() => ({ requireActorMock: vi.fn() }));

vi.mock("../../../kernel/auth/http/guards", () => ({ requireHumanPermission: requireActorMock }));

import { REVIEW_SHARE_DOCUMENT_TYPE } from "../shares";
import { createMemoryDocumentStore, previewDocumentRow } from "../test-store";
import { signPreviewSession, verifyPreviewSession } from "../token";
import { createPreviewRoutes, type PreviewRouteDeps, readPreviewSession } from "./routes";

const SNAPSHOT = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";

function api(deps: PreviewRouteDeps = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", "editor-1");
    await next();
  });
  app.route("/api/preview", createPreviewRoutes(deps));
  return app;
}

function allowActor() {
  requireActorMock.mockResolvedValue({ type: "human", userId: "editor-1" });
}

function denyActor() {
  requireActorMock.mockResolvedValue(new Response("Forbidden", { status: 403 }));
}

function shareStore() {
  const store = createMemoryDocumentStore();
  store.rows.push(previewDocumentRow());
  return store;
}

describe("preview session routes", () => {
  beforeEach(() => {
    requireActorMock.mockReset();
    allowActor();
  });

  it("mints and activates in one request: the response sets the HttpOnly cookie", async () => {
    const response = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ snapshotId: SNAPSHOT }),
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

  it("puts the whole view context in the cookie (D1)", async () => {
    // Fails on 675702f1: the mint body accepted `snapshotId` only, so locale/audience/environment had no
    // way to reach the signed session and stayed URL parameters.
    const response = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        environment: "preview",
        snapshotId: SNAPSHOT,
        audienceKey: "vip",
        locale: "fr-fr",
      }),
    });
    expect(response.status).toBe(201);
    const cookie = response.headers.get("set-cookie") ?? "";
    const token = /nn_preview=([^;]+)/.exec(cookie)?.[1] ?? "";
    expect(verifyPreviewSession(token)).toMatchObject({
      orgId: "org-1",
      environment: "preview",
      snapshotId: SNAPSHOT,
      audienceKey: "vip",
      // Canonicalized once, at the boundary.
      locale: "fr-FR",
    });
  });

  it("refuses the audience axis without tenant:manage, server-side", async () => {
    // The toolbar only offers the selector to callers who can list audiences, but a client flag is not a
    // permission: the mint re-checks it.
    requireActorMock
      .mockResolvedValueOnce({ type: "human", userId: "editor-1" })
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
    const response = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ audienceKey: "vip" }),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(requireActorMock).toHaveBeenLastCalledWith(expect.anything(), "tenant:manage");
  });

  it("rejects an invalid locale or snapshot instead of signing a context that cannot resolve", async () => {
    const badLocale = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale: "not a locale" }),
    });
    expect(badLocale.status).toBe(400);

    const badSnapshot = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ snapshotId: "snap-1" }),
    });
    expect(badSnapshot.status).toBe(400);
  });

  it("propagates a denied mint without setting a cookie", async () => {
    denyActor();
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
        body: JSON.stringify({ snapshotId: SNAPSHOT }),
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

  it("reports the active view context and reads it from the cookie", async () => {
    const { token } = signPreviewSession({
      orgId: "org-1",
      environment: "live",
      snapshotId: null,
      audienceKey: "vip",
      locale: "de-DE",
    });
    const response = await api().request("/api/preview/session", {
      headers: { cookie: `nn_preview=${token}` },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        active: boolean;
        orgId?: string;
        environment?: string;
        snapshotId?: string | null;
        audienceKey?: string | null;
        locale?: string | null;
      };
    };
    expect(body.data).toMatchObject({
      active: true,
      orgId: "org-1",
      environment: "live",
      snapshotId: null,
      audienceKey: "vip",
      locale: "de-DE",
    });

    const anonymous = await api().request("/api/preview/session");
    expect(((await anonymous.json()) as { data: { active: boolean } }).data.active).toBe(false);
  });

  it("exposes a cookie reader the edge route can trust", async () => {
    const { token } = signPreviewSession({ orgId: "org-2", snapshotId: SNAPSHOT });
    const app = new Hono();
    let seen: unknown = null;
    app.get("/probe", (c) => {
      seen = readPreviewSession(c);
      return c.text("ok");
    });

    await app.request("/probe", { headers: { cookie: `nn_preview=${token}` } });
    expect(seen).toMatchObject({ orgId: "org-2", snapshotId: SNAPSHOT, environment: "preview" });
  });
});

describe("review share routes (D2)", () => {
  beforeEach(() => {
    requireActorMock.mockReset();
    allowActor();
  });

  async function createShare(app: Hono, body: Record<string, unknown> = {}) {
    return app.request("/api/preview/shares", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ snapshotId: SNAPSHOT, audienceKey: "vip", locale: "fr", ...body }),
    });
  }

  it("answers 503 with a reason when the composition root has not mounted a store", async () => {
    const response = await createShare(api());
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toMatch(/share store/);
  });

  it("creates a link the reviewer can open without a session", async () => {
    const app = api({ shareStore: shareStore() });
    const created = await createShare(app);
    expect(created.status).toBe(201);
    const body = (await created.json()) as {
      data: { shareId: string; path: string; expiresAt: string };
    };
    expect(body.data.path).toMatch(/^\/api\/preview\/share\/[^/]+$/);
    expect(Date.parse(body.data.expiresAt)).toBeGreaterThan(Date.now());

    // The reviewer is anonymous: no cookie, no bearer, no session. The token is the credential.
    requireActorMock.mockClear();
    const page = await app.request(body.data.path);
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie") ?? "").toContain("nn_preview=");
    expect(page.headers.get("location")).toBeNull();
    expect(requireActorMock).not.toHaveBeenCalled();
    const html = await page.text();
    expect(html).toContain("Approve this version");
    expect(html).toContain("Request changes");
    expect(html).toContain("Open the page");
    expect(html).not.toContain("/login");
  });

  it("records an approval from the anonymous review page and redirects back", async () => {
    const store = shareStore();
    const app = api({ shareStore: store });
    const body = (await (await createShare(app)).json()) as { data: { path: string } };

    const response = await app.request(`${body.data.path}/approval`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "decision=approved",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(body.data.path);
    expect(store.rows.find((row) => row.type === REVIEW_SHARE_DOCUMENT_TYPE)?.data).toMatchObject({
      decision: "approved",
    });

    const page = await app.request(body.data.path);
    expect(await page.text()).toContain("Approved");
  });

  it("accepts a JSON approval and answers with the derived state", async () => {
    const app = api({ shareStore: shareStore() });
    const body = (await (await createShare(app)).json()) as { data: { path: string } };
    const response = await app.request(`${body.data.path}/approval`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "changes_requested" }),
    });
    expect(response.status).toBe(200);
    const status = (await response.json()) as { data: { state: string; stale: boolean } };
    expect(status.data).toMatchObject({ state: "changes_requested", stale: false });
  });

  it("404s a revoked link immediately and 410s an expired one", async () => {
    const store = shareStore();
    const app = api({ shareStore: store, now: () => Date.parse("2026-12-05T12:00:00Z") });
    const body = (await (await createShare(app)).json()) as { data: { path: string } };
    // Revoke through the row (the service is the only writer; there is no public revoke route).
    const row = store.rows.find((candidate) => candidate.type === REVIEW_SHARE_DOCUMENT_TYPE);
    if (!row) throw new Error("share row missing");
    row.data = { ...row.data, revokedAt: "2026-12-05T12:05:00.000Z" };
    const revoked = await app.request(body.data.path);
    expect(revoked.status).toBe(404);
    expect(await revoked.text()).toContain("no longer available");

    const fresh = shareStore();
    const expiringApp = api({
      shareStore: fresh,
      now: () => Date.parse("2026-12-05T12:00:00Z"),
    });
    const expiring = (await (
      await expiringApp.request("/api/preview/shares", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ snapshotId: SNAPSHOT, expiresInDays: 1 }),
      })
    ).json()) as { data: { path: string } };
    const daysLater = api({
      shareStore: fresh,
      now: () => Date.parse("2026-12-07T12:00:00Z"),
    });
    const expired = await daysLater.request(expiring.data.path);
    expect(expired.status).toBe(410);
    expect(await expired.text()).toContain("expired");
  });

  it("rejects a share without a snapshot: an approval must bind to a changeset", async () => {
    const app = api({ shareStore: shareStore() });
    const response = await app.request("/api/preview/shares", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
  });

  it("reports the state on the status route and hides a bad token behind 404", async () => {
    const app = api({ shareStore: shareStore() });
    const body = (await (await createShare(app)).json()) as { data: { path: string } };
    const status = await app.request(`${body.data.path}/status`);
    expect(status.status).toBe(200);
    expect(((await status.json()) as { data: { state: string } }).data.state).toBe("pending");

    const missing = await app.request("/api/preview/share/not-a-token/status");
    expect(missing.status).toBe(404);
  });

  it("requires an editor to create a link but never a session to review one", async () => {
    const app = api({ shareStore: shareStore() });
    denyActor();
    const denied = await createShare(app);
    expect(denied.status).toBe(403);
  });
});
