import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireAuthenticatedActor } from "../../auth/http/middleware";
import { resolveObservabilityAccess } from "./access";

vi.mock("../../auth/http/middleware", () => ({
  requireAuthenticatedActor: vi.fn(),
}));
vi.mock("../../../platform/org", () => ({
  getOrgId: vi.fn(() => "org-1"),
}));

const actorMock = vi.mocked(requireAuthenticatedActor);

function app() {
  const routes = new Hono();
  routes.get("/probe", async (c) => {
    const resolved = await resolveObservabilityAccess(c, [
      PERMISSIONS.ANALYTICS_VIEW,
      PERMISSIONS.SESSION_REPLAY,
    ]);
    if (resolved instanceof Response) return resolved;
    return c.json({ ok: true, access: resolved.access, orgId: resolved.orgId });
  });
  return routes;
}

beforeEach(() => {
  actorMock.mockReset();
});

describe("observability access guard", () => {
  it("refuses agent and service actors even when their grant carries the read permission", async () => {
    for (const actor of [
      {
        type: "agent" as const,
        agentId: "agent-1",
        agentSlug: "agent",
        onBehalfOf: "user-1",
        orgId: "org-1",
        permissions: [
          PERMISSIONS.ANALYTICS_VIEW,
          PERMISSIONS.SESSION_REPLAY,
          PERMISSIONS.TRACES_VIEW,
        ],
      },
      {
        type: "service" as const,
        serviceId: "service-1",
        orgId: "org-1",
        permissions: [PERMISSIONS.ANALYTICS_VIEW],
      },
    ]) {
      actorMock.mockResolvedValue(actor);
      const response = await app().request("/probe");
      expect(response.status).toBe(403);
    }
  });

  it("requires one of the route's permissions for a human and returns the effective access flags", async () => {
    actorMock.mockResolvedValue({
      type: "human",
      userId: "human-1",
      permissions: [PERMISSIONS.SESSION_REPLAY],
      userToken: "token",
    });
    const replayOnly = await app().request("/probe");
    expect(replayOnly.status).toBe(200);
    expect(await replayOnly.json()).toEqual({
      ok: true,
      access: { analytics: false, replay: true, traces: false },
      orgId: "org-1",
    });

    actorMock.mockResolvedValue({
      type: "human",
      userId: "human-2",
      permissions: [PERMISSIONS.TRACES_VIEW],
      userToken: "token",
    });
    expect((await app().request("/probe")).status).toBe(403);

    actorMock.mockResolvedValue({
      type: "human",
      userId: "human-3",
      permissions: [
        PERMISSIONS.ANALYTICS_VIEW,
        PERMISSIONS.SESSION_REPLAY,
        PERMISSIONS.TRACES_VIEW,
      ],
      userToken: "token",
    });
    const all = await app().request("/probe");
    expect(await all.json()).toMatchObject({
      access: { analytics: true, replay: true, traces: true },
    });
  });
});
