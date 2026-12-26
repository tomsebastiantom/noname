import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ASSERTED_IDENTITY_KEY } from "../../../platform/edge-assertion";
import { signPreviewSession } from "../../preview/token";
import type { EdgeService } from "../ports";
import { createEdgeRoutes } from "./api";

const decisionId = "0ac94ef7-22b0-4a0d-8e5b-56c0d8a58f5c";
const sessionId = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";

function createTestApp(userId: string, roles: string[] = []) {
  const service = {
    getSchema: vi.fn(async () => ({ siteId: "org-1" })),
    recordExperienceRendered: vi.fn(async () => true),
  } as unknown as EdgeService;
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", userId);
    if (roles.length > 0) {
      c.set(ASSERTED_IDENTITY_KEY, {
        iss: "edge",
        aud: "api",
        org: "org-1",
        sub: userId,
        roles,
        iat: 0,
        exp: 0,
      } as never);
    }
    await next();
  });
  app.route("/api/edge", createEdgeRoutes(service, {} as never));
  return { app, service };
}

describe("Edge experience render confirmation route", () => {
  it("requires verified account context and ignores body identity claims", async () => {
    const anonymous = createTestApp("");
    const rejected = await anonymous.app.request("/api/edge/experience/rendered", {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-id": sessionId },
      body: JSON.stringify({ decisionId, userId: "spoofed-user" }),
    });
    expect(rejected.status).toBe(401);
    expect(anonymous.service.recordExperienceRendered).not.toHaveBeenCalled();

    const authenticated = createTestApp("verified-user");
    const accepted = await authenticated.app.request("/api/edge/experience/rendered", {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-id": sessionId },
      body: JSON.stringify({ decisionId, userId: "spoofed-user" }),
    });
    expect(accepted.status).toBe(200);
    expect(authenticated.service.recordExperienceRendered).toHaveBeenCalledWith(
      "org-1",
      "verified-user",
      sessionId,
      decisionId,
    );
  });

  it("rejects malformed session and decision UUIDs without reaching the service", async () => {
    const authenticated = createTestApp("verified-user");
    const invalidSession = await authenticated.app.request("/api/edge/experience/rendered", {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-id": "not-a-uuid" },
      body: JSON.stringify({ decisionId }),
    });
    expect(invalidSession.status).toBe(400);

    const invalidDecision = await authenticated.app.request("/api/edge/experience/rendered", {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-id": sessionId },
      body: JSON.stringify({ decisionId: "not-a-uuid" }),
    });
    expect(invalidDecision.status).toBe(400);
    expect(authenticated.service.recordExperienceRendered).not.toHaveBeenCalled();
  });
});

describe("Edge schema preview authorization (RFC-PREVIEW-001)", () => {
  it("rejects a preview request from an anonymous caller without reaching the service", async () => {
    const anonymous = createTestApp("");
    const res = await anonymous.app.request("/api/edge/schema/org-1?url=/&previewAudience=vip");

    expect(res.status).toBe(403);
    expect(anonymous.service.getSchema).not.toHaveBeenCalled();
  });

  it("rejects a preview request from a signed-in non-admin", async () => {
    const analyst = createTestApp("user-1", ["analyst"]);
    const res = await analyst.app.request("/api/edge/schema/org-1?url=/&previewAudience=vip");

    expect(res.status).toBe(403);
    expect(analyst.service.getSchema).not.toHaveBeenCalled();
  });

  it("rejects a malformed audience key before the service", async () => {
    const admin = createTestApp("admin-1", ["admin"]);
    const res = await admin.app.request(
      "/api/edge/schema/org-1?url=/&previewAudience=Not%20A%20Key",
    );

    expect(res.status).toBe(400);
    expect(admin.service.getSchema).not.toHaveBeenCalled();
  });

  it("passes an authorized preview to the service and leaves visitor requests unchanged", async () => {
    const admin = createTestApp("admin-1", ["admin"]);
    const previewed = await admin.app.request("/api/edge/schema/org-1?url=/&previewAudience=vip");

    expect(previewed.status).toBe(200);
    expect(admin.service.getSchema).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ preview: { audienceKey: "vip" }, verifiedUserId: "admin-1" }),
    );

    const visitor = await admin.app.request("/api/edge/schema/org-1?url=/");
    expect(visitor.status).toBe(200);
    expect(admin.service.getSchema).toHaveBeenLastCalledWith(
      "org-1",
      expect.objectContaining({ preview: null }),
    );
  });
});

describe("Edge schema editor authorization", () => {
  it("rejects ?edit=true from anonymous and non-draft callers without reaching the service", async () => {
    // Edit mode is a higher-privilege lane (stored document, not the projected visitor view) and is
    // exempt from the public readiness gate. The origin route must prove draft authority itself, like
    // the worker's canDraft gate: a direct API caller cannot opt into the editor lane with a query flag.
    const anonymous = createTestApp("");
    const anonRes = await anonymous.app.request("/api/edge/schema/org-1?url=/&edit=true");
    expect(anonRes.status).toBe(403);
    expect(anonymous.service.getSchema).not.toHaveBeenCalled();

    const analyst = createTestApp("user-1", ["analyst"]);
    const analystRes = await analyst.app.request("/api/edge/schema/org-1?url=/&edit=true");
    expect(analystRes.status).toBe(403);
    expect(analyst.service.getSchema).not.toHaveBeenCalled();
  });

  it("passes edit=true to the service for a draft-capable caller", async () => {
    const editor = createTestApp("editor-1", ["editor"]);
    const res = await editor.app.request("/api/edge/schema/org-1?url=/&edit=true");

    expect(res.status).toBe(200);
    expect(editor.service.getSchema).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ edit: true }),
    );
  });
});

describe("Edge schema reads the signed view context (D1)", () => {
  const SNAPSHOT = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";

  function adminWithSession(
    payload: Parameters<typeof signPreviewSession>[0],
    roles: string[] = ["admin"],
  ) {
    const app = createTestApp("admin-1", roles);
    const { token } = signPreviewSession(payload);
    const get = (query = "") =>
      app.app.request(`/api/edge/schema/org-1?url=/${query}`, {
        headers: { cookie: `nn_preview=${token}` },
      });
    return { ...app, get };
  }

  it("applies the session's audience, locale and environment with no query string", async () => {
    // Fails on 675702f1: only `?previewAudience=`/`?locale=` reached the service, so an internal link (or a
    // reviewer's share cookie) dropped the context between pages.
    const app = adminWithSession({
      orgId: "org-1",
      environment: "preview",
      snapshotId: SNAPSHOT,
      audienceKey: "vip",
      locale: "fr-FR",
    });

    const response = await app.get();
    expect(response.status).toBe(200);
    expect(app.service.getSchema).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        preview: { audienceKey: "vip" },
        locale: "fr-FR",
        previewEnvironment: "preview",
        previewSnapshotId: SNAPSHOT,
      }),
    );
  });

  it("lets an explicit query override the session per axis", async () => {
    const app = adminWithSession({
      orgId: "org-1",
      environment: "preview",
      audienceKey: "vip",
      locale: "fr-FR",
    });

    await app.get("&previewAudience=repeat-buyers&locale=de-DE");
    expect(app.service.getSchema).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ preview: { audienceKey: "repeat-buyers" }, locale: "de-DE" }),
    );
  });

  it("treats a live session as live: no preview environment and no snapshot", async () => {
    const app = adminWithSession({
      orgId: "org-1",
      environment: "live",
      snapshotId: SNAPSHOT,
      locale: "en-GB",
    });

    await app.get();
    const options = app.service.getSchema.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(options).toMatchObject({ locale: "en-GB" });
    expect(options.previewEnvironment).toBeUndefined();
    expect(options.previewSnapshotId).toBeUndefined();
  });

  it("ignores a session issued for another org", async () => {
    const app = adminWithSession({
      orgId: "org-2",
      environment: "preview",
      snapshotId: SNAPSHOT,
      audienceKey: "vip",
    });

    await app.get();
    const options = app.service.getSchema.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(options.previewEnvironment).toBeUndefined();
    expect(options.preview).toBeNull();
  });

  it("drops a session audience the caller may no longer preview, without failing the page", async () => {
    // `editor` holds content:draft_write but not tenant:manage; the session was minted before the role was
    // removed. The page must still render — in preview, without the audience override.
    const app = adminWithSession(
      { orgId: "org-1", environment: "preview", snapshotId: SNAPSHOT, audienceKey: "vip" },
      ["editor"],
    );

    const response = await app.get();
    expect(response.status).toBe(200);
    expect(app.service.getSchema).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ preview: null, previewEnvironment: "preview" }),
    );
  });

  it("honours a share-derived session's audience for an anonymous reviewer (P1-A)", async () => {
    // The review link's audience was authorized when the share was created, by an editor with
    // tenant:manage. Demanding that permission again from a reviewer who has no account silently dropped
    // the audience: the review page said "Audience: vip" while the render was the default.
    const { token } = signPreviewSession({
      orgId: "org-1",
      environment: "preview",
      snapshotId: SNAPSHOT,
      audienceKey: "vip",
      shareId: "share-abc",
    });
    const anonymous = createTestApp("", []);
    const response = await anonymous.app.request("/api/edge/schema/org-1?url=/", {
      headers: { cookie: `nn_preview=${token}` },
    });

    expect(response.status).toBe(200);
    expect(anonymous.service.getSchema).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        preview: { audienceKey: "vip" },
        previewEnvironment: "preview",
        previewSnapshotId: SNAPSHOT,
      }),
    );
  });

  it("still drops an anonymous session audience that is not share-derived", async () => {
    // The share id is what makes the audience trusted. A cookie with no share behind it must not let an
    // anonymous caller name an audience.
    const { token } = signPreviewSession({
      orgId: "org-1",
      environment: "preview",
      audienceKey: "vip",
    });
    const anonymous = createTestApp("", []);
    await anonymous.app.request("/api/edge/schema/org-1?url=/", {
      headers: { cookie: `nn_preview=${token}` },
    });
    expect(anonymous.service.getSchema).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ preview: null }),
    );
  });

  it("rejects a malformed explicit locale instead of silently ignoring it", async () => {
    const admin = createTestApp("admin-1", ["admin"]);
    const response = await admin.app.request(
      "/api/edge/schema/org-1?url=/&locale=not%20a%20locale",
    );
    expect(response.status).toBe(400);
    expect(admin.service.getSchema).not.toHaveBeenCalled();
  });
});
