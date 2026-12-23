import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireActorMock } = vi.hoisted(() => ({ requireActorMock: vi.fn() }));

vi.mock("../../../kernel/auth/http/guards", () => ({ requireHumanPermission: requireActorMock }));

import { REVIEW_SHARE_DOCUMENT_TYPE } from "../shares";
import {
  createMemoryCommentStore,
  createMemoryDocumentStore,
  previewDocumentRow,
  snapshotRow,
} from "../test-helpers";
import { signPreviewSession, verifyPreviewSession } from "../token";
import { createPreviewRoutes, type PreviewRouteDeps } from "./routes";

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
  // The changeset's published layout, in the **stored** shape (`data.spec`): `hero` and `cta` are real
  // elements, so a comment anchored to them is not an orphan. The panel's orphan path is exercised in
  // `comments.test.ts`, where an element disappears.
  store.rows.push(
    previewDocumentRow({
      data: {
        spec: {
          root: "root",
          elements: {
            root: { type: "Page", children: ["hero", "cta"] },
            hero: { type: "Hero", props: { title: "Header" } },
            cta: { type: "Cta", props: { label: "Buy now" } },
          },
        },
      },
    }),
  );
  store.snapshots.push(snapshotRow());
  return store;
}

function shareRow(store: ReturnType<typeof createMemoryDocumentStore>) {
  return store.rows.find((row) => row.type === REVIEW_SHARE_DOCUMENT_TYPE);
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
    const { verifyPreviewSession } = await import("../token");
    expect(verifyPreviewSession(token)).toMatchObject({
      orgId: "org-1",
      environment: "preview",
      snapshotId: SNAPSHOT,
      audienceKey: "vip",
      // Canonicalized once, at the boundary.
      locale: "fr-FR",
      shareId: null,
    });
  });

  it("signs a creator's page draft only with layout draft permission", async () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "community-pottery-studio",
      contentRef: null,
    };
    requireActorMock.mockResolvedValue({
      type: "human",
      userId: "editor-1",
      permissions: ["content:draft_write", "layout:draft_write"],
    });
    const authorize = vi.fn(async () => pageDraft);
    const response = await api({ authorizePageDraft: authorize }).request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ environment: "live", pageDraft }),
    });
    expect(response.status).toBe(201);
    const token = /nn_preview=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1] ?? "";
    expect(verifyPreviewSession(token)?.pageDraft).toEqual(pageDraft);

    requireActorMock.mockResolvedValue({
      type: "human",
      userId: "editor-1",
      permissions: ["content:draft_write"],
    });
    const denied = await api({ authorizePageDraft: authorize }).request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ environment: "live", pageDraft }),
    });
    expect(denied.status).toBe(403);
    expect(denied.headers.get("set-cookie")).toBeNull();
    expect(authorize).toHaveBeenCalledTimes(1);
  });

  it("reports the page draft in the active session state", async () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "community-pottery-studio",
      contentRef: null,
    };
    const { token } = signPreviewSession({ orgId: "org-1", environment: "live", pageDraft });
    const response = await api().request("/api/preview/session", {
      headers: { cookie: `nn_preview=${token}` },
    });
    const body = (await response.json()) as { data: { active: boolean; pageDraft: unknown } };
    expect(body.data).toMatchObject({ active: true, pageDraft });
  });

  it("signs the server-resolved page draft, not the refs the caller supplied", async () => {
    requireActorMock.mockResolvedValue({
      type: "human",
      userId: "editor-1",
      permissions: ["content:draft_write", "layout:draft_write"],
    });
    const resolved = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "resolved-layout",
      contentRef: "product:content-1",
    };
    const callerDraft = {
      runId: "run-1",
      path: "/caller-supplied",
      locale: "fr-FR",
      layoutRef: "caller-layout",
      contentRef: "product:caller",
    };
    const authorize = vi.fn(async () => resolved);
    const authorized = await api({ authorizePageDraft: authorize }).request(
      "/api/preview/sessions",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          environment: "live",
          pageDraft: callerDraft,
        }),
      },
    );
    expect(authorized.status).toBe(201);
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "editor-1",
        pageDraft: callerDraft,
      }),
    );
    const token = /nn_preview=([^;]+)/.exec(authorized.headers.get("set-cookie") ?? "")?.[1] ?? "";
    expect(verifyPreviewSession(token)?.pageDraft).toEqual(resolved);
  });

  it("refuses a page draft when no run-scoped authorizer is wired", async () => {
    requireActorMock.mockResolvedValue({
      type: "human",
      userId: "editor-1",
      permissions: ["content:draft_write", "layout:draft_write"],
    });
    const response = await api().request("/api/preview/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        environment: "live",
        pageDraft: {
          runId: "run-1",
          path: "/community-pottery-studio",
          locale: "en-US",
          layoutRef: "community-pottery-studio",
          contentRef: null,
        },
      }),
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a page draft the run-scoped authorizer declines", async () => {
    requireActorMock.mockResolvedValue({
      type: "human",
      userId: "editor-1",
      permissions: ["content:draft_write", "layout:draft_write"],
    });
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "community-pottery-studio",
      contentRef: null,
    };
    const response = await api({ authorizePageDraft: vi.fn(async () => null) }).request(
      "/api/preview/sessions",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ environment: "live", pageDraft }),
      },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a page draft mint in a locale other than its planned one", async () => {
    requireActorMock.mockResolvedValue({
      type: "human",
      userId: "editor-1",
      permissions: ["content:draft_write", "layout:draft_write"],
    });
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "community-pottery-studio",
      contentRef: null,
    };
    const response = await api({ authorizePageDraft: vi.fn(async () => pageDraft) }).request(
      "/api/preview/sessions",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ environment: "live", locale: "fr-FR", pageDraft }),
      },
    );
    expect(response.status).toBe(409);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses the audience axis without tenant:manage, server-side", async () => {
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

  it("does not describe a session minted for another org (tenant switch)", async () => {
    const { token } = signPreviewSession({ orgId: "org-2", audienceKey: "vip" });
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("orgId", "org-1");
      await next();
    });
    app.route("/api/preview", createPreviewRoutes());
    const response = await app.request("/api/preview/session", {
      headers: { cookie: `nn_preview=${token}` },
    });
    expect(((await response.json()) as { data: { active: boolean } }).data.active).toBe(false);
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

  it("answers 503 with a reason on every share route when no store is mounted", async () => {
    // Not just create: the entry, status and approval routes would otherwise 404 through the router and look
    // like a missing link instead of a missing wiring.
    const app = api();
    expect((await createShare(app)).status).toBe(503);
    expect((await app.request("/api/preview/share/tok.abc")).status).toBe(503);
    expect((await app.request("/api/preview/share/tok.abc/status")).status).toBe(503);
    expect(
      (
        await app.request("/api/preview/share/tok.abc/approval", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision: "approved" }),
        })
      ).status,
    ).toBe(503);
    const body = (await createShare(app).then((response) => response.json())) as {
      error: string;
    };
    expect(body.error).toMatch(/share store/);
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
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("location")).toBeNull();
    expect(requireActorMock).not.toHaveBeenCalled();
    const html = await page.text();
    expect(html).toContain("Approve this version");
    expect(html).toContain("Request changes");
    expect(html).toContain("Open the page");
    expect(html).not.toContain("/login");
  });

  it("clamps the reviewer's cookie to minutes and marks it as share-derived", async () => {
    // Revocation cannot be re-checked per request without a store lookup on the render path, so the
    // reviewer's credential is short-lived instead of an hour — and it says which share it came from.
    const app = api({ shareStore: shareStore() });
    const body = (await (await createShare(app)).json()) as { data: { path: string } };
    const page = await app.request(body.data.path);
    const cookie = page.headers.get("set-cookie") ?? "";
    const maxAge = Number(/Max-Age=(\d+)/i.exec(cookie)?.[1] ?? "0");
    expect(maxAge).toBeGreaterThan(0);
    expect(maxAge).toBeLessThanOrEqual(600);
    const token = /nn_preview=([^;]+)/.exec(cookie)?.[1] ?? "";
    const session = verifyPreviewSession(token);
    expect(session?.shareId).toBeTruthy();
    expect(session?.audienceKey).toBe("vip");
    // Ten minutes, not the hour an editor's preview gets.
    expect((session?.exp ?? 0) - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
  });

  it("refuses a changeset that does not exist, and one that is no longer open", async () => {
    const store = shareStore();
    const app = api({ shareStore: store });
    const unknown = await createShare(app, {
      snapshotId: "11111111-1111-4111-8111-111111111111",
    });
    expect(unknown.status).toBe(404);

    store.snapshots[0] = snapshotRow({ state: "promoted" });
    const promoted = await createShare(app);
    expect(promoted.status).toBe(409);
    expect(store.rows.filter((row) => row.type === REVIEW_SHARE_DOCUMENT_TYPE)).toHaveLength(0);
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
    expect(shareRow(store)?.data).toMatchObject({ decision: "approved" });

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

  it("revokes a link through the authenticated route, and the link 404s afterwards", async () => {
    const store = shareStore();
    const app = api({ shareStore: store });
    const body = (await (await createShare(app)).json()) as { data: { path: string } };

    const revoked = await app.request(`${body.data.path}/revoke`, { method: "POST" });
    expect(revoked.status).toBe(200);
    const status = (await revoked.json()) as { data: { state: string } };
    expect(status.data.state).toBe("revoked");
    expect(shareRow(store)?.data.revokedAt).toBeTruthy();

    expect((await app.request(body.data.path)).status).toBe(404);
    expect((await app.request(`${body.data.path}/status`)).status).toBe(404);
    expect(requireActorMock).toHaveBeenCalledWith(expect.anything(), "content:draft_write");
  });

  it("does not let one tenant revoke another tenant's link", async () => {
    const store = shareStore();
    const app = api({ shareStore: store });
    const body = (await (await createShare(app)).json()) as { data: { path: string } };

    const otherTenant = new Hono();
    otherTenant.use("*", async (c, next) => {
      c.set("orgId", "org-2");
      c.set("userId", "editor-2");
      await next();
    });
    otherTenant.route("/api/preview", createPreviewRoutes({ shareStore: store }));
    expect((await otherTenant.request(`${body.data.path}/revoke`, { method: "POST" })).status).toBe(
      404,
    );
  });

  it("404s a revoked link with no-store and without setting a cookie", async () => {
    const store = shareStore();
    const app = api({ shareStore: store });
    const body = (await (await createShare(app)).json()) as { data: { path: string } };
    const row = shareRow(store);
    if (!row) throw new Error("share row missing");
    row.data = { ...row.data, revokedAt: "2026-12-05T12:05:00.000Z" };
    const revoked = await app.request(body.data.path);
    expect(revoked.status).toBe(404);
    expect(revoked.headers.get("cache-control")).toBe("no-store");
    // A dead link must not hand out a session on its way to the error page.
    expect(revoked.headers.get("set-cookie")).toBeNull();
    expect(await revoked.text()).toContain("no longer available");
  });

  it("410s an expired link", async () => {
    const store = shareStore();
    const created = api({ shareStore: store, now: () => Date.parse("2026-12-05T12:00:00Z") });
    const body = (await (
      await created.request("/api/preview/shares", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ snapshotId: SNAPSHOT, expiresInDays: 1 }),
      })
    ).json()) as { data: { path: string } };
    const daysLater = api({ shareStore: store, now: () => Date.parse("2026-12-07T12:00:00Z") });
    const expired = await daysLater.request(body.data.path);
    expect(expired.status).toBe(410);
    expect(expired.headers.get("cache-control")).toBe("no-store");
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

  it("requires an editor to create or revoke a link but never a session to review one", async () => {
    const app = api({ shareStore: shareStore() });
    denyActor();
    expect((await createShare(app)).status).toBe(403);
    expect(
      (await app.request("/api/preview/share/tok.abc/revoke", { method: "POST" })).status,
    ).toBe(403);
  });
});

describe("preview comment and trace routes (D3/D4)", () => {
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

  function reviewedStore() {
    const store = shareStore();
    const comments = createMemoryCommentStore();
    return { store, comments, deps: { shareStore: store, commentStore: comments } };
  }

  function commentBody(overrides: Record<string, unknown> = {}) {
    return JSON.stringify({
      snapshotId: SNAPSHOT,
      pageKey: "home",
      elementId: "hero",
      body: "Tighten the headline",
      ...overrides,
    });
  }

  it("answers 503 on every comment and trace route when no comment store is mounted", async () => {
    const app = api({ shareStore: shareStore() });
    // All four, not a sample: a route that 404s through the router looks like a missing comment rather
    // than a missing wiring.
    const responses = await Promise.all([
      app.request(`/api/preview/comments?snapshotId=${SNAPSHOT}&pageKey=home`),
      app.request("/api/preview/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: commentBody(),
      }),
      app.request("/api/preview/comments/00000000-0000-4000-8000-000000000001/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ resolved: true }),
      }),
      app.request(`/api/preview/changesets/${SNAPSHOT}/trace`),
    ]);
    expect(responses.map((response) => response.status)).toEqual([503, 503, 503, 503]);
    const body = (await responses[0]?.json()) as { error: string };
    expect(body.error).toMatch(/comment store/);
  });

  it("refuses an anchor this changeset did not publish, and derives the path when it did", async () => {
    const { deps } = reviewedStore();
    const app = api(deps);
    const anchored = await app.request("/api/preview/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: commentBody({ elementId: "cta", body: "Buy button copy" }),
    });
    expect(anchored.status).toBe(201);
    const body = (await anchored.json()) as { data: { elementPath: string | null } };
    // Derived from the changeset's spec, never sent by the client (the root page wrapper is omitted; `cta`
    // is a direct child of the root in this fixture).
    expect(body.data.elementPath).toBe("Buy now");

    const unpublished = await app.request("/api/preview/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: commentBody({ elementId: "not-a-section" }),
    });
    expect(unpublished.status).toBe(409);
  });

  it("adds, lists and resolves a section comment as a signed-in member", async () => {
    const { deps, comments } = reviewedStore();
    const app = api(deps);

    const created = await app.request("/api/preview/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: commentBody(),
    });
    expect(created.status).toBe(201);
    const comment = (await created.json()) as {
      data: {
        id: string;
        elementId: string;
        authorKind: string;
        authorId: string;
        orphaned: boolean;
      };
    };
    expect(comment.data).toMatchObject({
      elementId: "hero",
      authorKind: "member",
      authorId: "editor-1",
      orphaned: false,
    });

    const list = await app.request(`/api/preview/comments?snapshotId=${SNAPSHOT}&pageKey=home`);
    expect(list.status).toBe(200);
    const listed = (await list.json()) as {
      data: { items: Array<{ body: string }>; nextCursor: string | null };
    };
    expect(listed.data.items.map((entry) => entry.body)).toEqual(["Tighten the headline"]);
    expect(listed.data.nextCursor).toBeNull();

    const resolved = await app.request(`/api/preview/comments/${comment.data.id}/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resolved: true }),
    });
    expect(resolved.status).toBe(200);
    const resolvedBody = (await resolved.json()) as {
      data: { resolvedAt: string | null; resolvedBy: string | null };
    };
    expect(resolvedBody.data.resolvedAt).toBeTruthy();
    expect(resolvedBody.data.resolvedBy).toBe("editor-1");
    expect(comments.rows).toHaveLength(1);
  });

  it("refuses an anonymous write with no row, and refuses to resolve without the member permission", async () => {
    const { deps, comments } = reviewedStore();
    const app = api(deps);
    denyActor();
    const added = await app.request("/api/preview/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: commentBody(),
    });
    expect(added.status).toBe(403);
    expect(comments.rows).toHaveLength(0);

    allowActor();
    const created = await app.request("/api/preview/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: commentBody(),
    });
    const id = ((await created.json()) as { data: { id: string } }).data.id;
    denyActor();
    const resolved = await app.request(`/api/preview/comments/${id}/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resolved: true }),
    });
    expect(resolved.status).toBe(403);
    expect(comments.rows[0]?.resolvedAt).toBeNull();
  });

  it("lets a reviewer comment through the signed link but never resolve", async () => {
    const { deps, comments } = reviewedStore();
    const app = api(deps);
    const share = (await (await createShare(app)).json()) as { data: { path: string } };

    // The reviewer has no session and no bearer: the token plus the live row is the credential.
    requireActorMock.mockClear();
    const posted = await app.request(`${share.data.path}/comments`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "body=The+price+is+wrong",
    });
    expect(posted.status).toBe(303);
    expect(posted.headers.get("location")).toBe(share.data.path);
    expect(requireActorMock).not.toHaveBeenCalled();
    const row = comments.rows[0];
    expect(row).toMatchObject({
      authorKind: "reviewer",
      pageKey: "",
      body: "The price is wrong",
    });

    // Reopening the page shows the note: it is the review bar's thread, rendered by the server.
    const page = await app.request(share.data.path);
    const html = await page.text();
    expect(html).toContain("The price is wrong");
    expect(html).toContain("Comments on this version");
    expect(html).toContain("Post comment");

    // A reviewer has no route to resolution — the agency decides what is closed. The member route refuses
    // the call when the caller does not hold the permission, and no share-scoped resolve route exists.
    denyActor();
    expect(
      (
        await app.request(`/api/preview/comments/${row?.id ?? "x"}/resolve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ resolved: true }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`${share.data.path}/comments/${row?.id ?? "x"}/resolve`, {
          method: "POST",
        })
      ).status,
    ).toBe(404);
    allowActor();
  });

  it("refuses a reviewer comment on a revoked link", async () => {
    const { deps, comments } = reviewedStore();
    const app = api(deps);
    const share = (await (await createShare(app)).json()) as { data: { path: string } };
    await app.request(`${share.data.path}/revoke`, { method: "POST" });

    const posted = await app.request(`${share.data.path}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Too late" }),
    });
    expect(posted.status).toBe(404);
    expect(comments.rows).toHaveLength(0);
  });

  it("renders a styled page, not JSON, when the reviewer's form hits an unmounted or closed comment store", async () => {
    // Unmounted: the reviewer's form post must not answer JSON a browser would render as raw text.
    const unmounted = api({ shareStore: shareStore() });
    const share = (await (await createShare(unmounted)).json()) as { data: { path: string } };
    const noStore = await unmounted.request(`${share.data.path}/comments`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "body=Hello",
    });
    expect(noStore.status).toBe(503);
    expect(noStore.headers.get("content-type") ?? "").toContain("text/html");
    expect(await noStore.text()).toContain("Comments are not available yet");

    // Closed: same rule for a form post to a promoted changeset.
    const { deps, store } = reviewedStore();
    const app = api(deps);
    const live = (await (await createShare(app)).json()) as { data: { path: string } };
    store.snapshots[0] = snapshotRow({ state: "promoted" });
    const closed = await app.request(`${live.data.path}/comments`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "body=Too late",
    });
    expect(closed.status).toBe(409);
    expect(closed.headers.get("content-type") ?? "").toContain("text/html");
    expect(await closed.text()).toContain("closed for comments");
  });

  it("refuses a comment on a promoted changeset", async () => {
    const { deps, store } = reviewedStore();
    store.snapshots[0] = snapshotRow({ state: "promoted" });
    const app = api(deps);
    const created = await app.request("/api/preview/comments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: commentBody(),
    });
    expect(created.status).toBe(409);
  });

  it("answers the decision trace for an approved changeset and 404s an unknown one", async () => {
    const { deps } = reviewedStore();
    const app = api(deps);
    const share = (await (await createShare(app)).json()) as { data: { path: string } };
    await app.request(`${share.data.path}/approval`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approved" }),
    });

    const trace = await app.request(`/api/preview/changesets/${SNAPSHOT}/trace`);
    expect(trace.status).toBe(200);
    const body = (await trace.json()) as {
      data: {
        verdict: { decision: string; stale: boolean } | null;
        promotion: { allowed: boolean; blockers: unknown[] };
        revision: { matches: boolean };
      };
    };
    expect(body.data.verdict).toMatchObject({ decision: "approved", stale: false });
    expect(body.data.promotion).toMatchObject({ allowed: true, blockers: [] });
    expect(body.data.revision.matches).toBe(true);

    expect(
      (await app.request("/api/preview/changesets/11111111-1111-4111-8111-111111111111/trace"))
        .status,
    ).toBe(404);
  });

  it("validates the wire boundary: bad snapshot, missing body and a non-uuid comment id", async () => {
    const { deps } = reviewedStore();
    const app = api(deps);
    expect((await app.request("/api/preview/comments?snapshotId=nope")).status).toBe(400);
    expect(
      (
        await app.request("/api/preview/comments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ snapshotId: SNAPSHOT, pageKey: "home", body: "   " }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request("/api/preview/comments/not-a-uuid/resolve", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ resolved: true }),
        })
      ).status,
    ).toBe(400);
  });
});
