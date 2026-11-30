import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ASSERTED_IDENTITY_KEY } from "../../../platform/edge-assertion";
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
