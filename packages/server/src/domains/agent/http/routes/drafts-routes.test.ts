import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { agentCatalogueDtoSchema, agentDraftDtoSchema } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import { registerAgentDraftRoutes } from "./drafts";
import { registerAgentKillSwitchRoutes } from "./kill-switches";

/**
 * The F1/F2 HTTP surfaces.
 *
 * `requireHumanPermission` is replaced with a real authorizer over a mutable permission set, so the tests assert the
 * dynamic per-kind permission rather than "the middleware was called".
 */
let permissions: PermissionKey[] = [];

vi.mock("../../../auth/http/middleware", () => ({
  requireAuthenticatedActor: vi.fn(async () => {
    // Read is authenticated-then-any-draft-permission; the route checks the permission set itself.
    if (permissions.length === 0) {
      return new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 });
    }
    return { type: "human", userId: "user-1", permissions };
  }),
  requireHumanPermission: vi.fn(async (_c: unknown, permission: PermissionKey) => {
    if (permissions.includes(permission)) {
      return { userId: "user-1", userToken: "token", permissions };
    }
    return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  }),
}));

function draft(overrides: Record<string, unknown> = {}) {
  return {
    id: "draft-1",
    orgId: "org-1",
    taskId: "task-1",
    registeredAgentId: "agent-1",
    agentType: "automation",
    kind: "machine",
    status: "draft",
    summary: "Define receipt-flow",
    payload: { name: "receipt-flow" },
    baseHash: null,
    appliedRef: null,
    createdBy: null,
    approvedBy: null,
    appliedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    ...overrides,
  };
}

const REGISTRY = {
  list: vi.fn(async () => [
    {
      id: "agent-1",
      orgId: "org-1",
      slug: "automation",
      label: "Automation",
      ownerUserId: "someone-else",
      zitadelAgentUserId: null,
      allowedTools: [],
      createdAt: new Date("2026-12-05T00:00:00Z"),
    },
  ]),
  findById: vi.fn(async () => ({
    id: "agent-1",
    orgId: "org-1",
    slug: "automation",
    label: "Automation",
    ownerUserId: "user-1",
    zitadelAgentUserId: null,
    allowedTools: [],
    createdAt: new Date("2026-12-05T00:00:00Z"),
  })),
};

function app(withDrafts = true, withSwitches = false) {
  permissions = [
    PERMISSIONS.CONTENT_DRAFT_WRITE,
    PERMISSIONS.MACHINES_DEFINE,
    PERMISSIONS.AGENT_MANAGE,
  ];
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  const draftService = {
    get: vi.fn(async () => draft()),
    review: vi.fn(async () => ({
      ...draft(),
      diff: {
        hasBase: false,
        baseHash: null,
        currentHash: null,
        drifted: false,
        entries: [{ path: "$.name", change: "added", before: null, after: "receipt-flow" }],
        truncated: false,
      },
    })),
    list: vi.fn(async () => [draft()]),
    apply: vi.fn(async () => draft({ status: "applied", appliedRef: "receipt-flow" })),
    approve: vi.fn(async () => draft({ status: "approved" })),
    reject: vi.fn(async () => draft({ status: "rejected" })),
    rejectForTask: vi.fn(async () => 0),
    permissionFor: vi.fn((kind: string) =>
      kind === "machine" ? PERMISSIONS.MACHINES_DEFINE : null,
    ),
  };
  const killSwitchService = {
    list: vi.fn(async () => []),
    set: vi.fn(async (_orgId: string, input: { scope: string; enabled: boolean }) =>
      draft({
        orgId: "org-1",
        scope: input.scope,
        agentId: input.scope === "agent" ? "agent-1" : null,
        enabled: input.enabled,
        reason: null,
        updatedBy: "user-1",
      }),
    ),
  };
  if (withDrafts) {
    registerAgentDraftRoutes(routes, {
      draftService: draftService as never,
      registryStorage: REGISTRY as never,
    });
  }
  if (withSwitches) {
    registerAgentKillSwitchRoutes(routes, {
      service: killSwitchService as never,
      registryStorage: REGISTRY as never,
    });
  }
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return { routes, draftService, killSwitchService };
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

describe("draft routes", () => {
  beforeEach(() => {
    permissions = [];
  });

  it("serves the 8-agent catalogue and the draft vocabulary", async () => {
    const { routes } = app();
    const response = await routes.request("/catalogue");
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(agentCatalogueDtoSchema.safeParse(payload).success).toBe(true);
    expect((payload as { agents: unknown[] }).agents).toHaveLength(8);
    expect((payload as { draftKinds: string[] }).draftKinds).toContain("machine");
  });

  it("returns the review diff on the detail route", async () => {
    const { routes } = app();
    const response = await routes.request("/drafts/draft-1");
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(agentDraftDtoSchema.safeParse(payload).success).toBe(true);
    expect((payload as { diff: { entries: unknown[] } }).diff.entries).toHaveLength(1);
  });

  it("scopes the list to the caller's own agents when they are not an agent admin", async () => {
    const { routes, draftService } = app();
    permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];

    const response = await routes.request("/drafts");

    expect(response.status).toBe(200);
    // The registry's only agent is owned by someone else, so a non-admin sees nothing rather than everything.
    expect(draftService.list).toHaveBeenCalledWith("org-1", { registeredAgentIds: [] });
  });

  it("lets a machines-only reviewer read the review surface", async () => {
    const { routes } = app();
    permissions = [PERMISSIONS.MACHINES_READ];

    const response = await routes.request("/drafts/draft-1");

    expect(response.status).toBe(200);
  });

  it("approves a draft through its descriptor route", async () => {
    const { routes, draftService } = app();

    const response = await routes.request("/drafts/draft-1/approve", { method: "POST" });
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect((payload as { status: string }).status).toBe("approved");
    expect(draftService.approve).toHaveBeenCalledWith(
      "org-1",
      "draft-1",
      expect.objectContaining({ userId: "user-1" }),
      expect.objectContaining({ actorType: "human" }),
    );
  });

  it("rejects a draft with the reviewer's reason", async () => {
    const { routes, draftService } = app();

    const response = await routes.request("/drafts/draft-1/reject", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "wrong tone" }),
    });

    expect(response.status).toBe(200);
    expect(draftService.reject).toHaveBeenCalledWith(
      "org-1",
      "draft-1",
      expect.objectContaining({ userId: "user-1" }),
      expect.anything(),
      "wrong tone",
    );
  });

  it("forward a force reason so a forced apply is audited", async () => {
    const { routes, draftService } = app();

    await routes.request("/drafts/draft-1/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ force: true, forceReason: "previous apply died" }),
    });

    expect(draftService.apply).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      { force: true, forceReason: "previous apply died" },
    );
  });

  it("applies with the permission the human machine route requires", async () => {
    const { routes, draftService } = app();
    const response = await routes.request("/drafts/draft-1/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect((payload as { status: string }).status).toBe("applied");
    expect(draftService.apply).toHaveBeenCalledWith(
      "org-1",
      "draft-1",
      expect.objectContaining({ userId: "user-1" }),
      expect.objectContaining({ actorType: "human" }),
      { force: false },
    );
  });

  it("refuses apply without the kind permission and writes nothing", async () => {
    const { routes, draftService } = app();
    permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];

    const response = await routes.request("/drafts/draft-1/apply", { method: "POST" });

    expect(response.status).toBe(403);
    expect(draftService.apply).not.toHaveBeenCalled();
  });

  it("forwards a force reason so a forced apply is audited", async () => {
    const { routes, draftService } = app();
    await routes.request("/drafts/draft-1/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ force: true, forceReason: "previous apply died" }),
    });
    expect(draftService.apply).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      { force: true, forceReason: "previous apply died" },
    );
  });
});

describe("kill-switch routes", () => {
  beforeEach(() => {
    permissions = [];
  });

  it("lists switches for an agent manager", async () => {
    const { routes } = app(false, true);
    const response = await routes.request("/kill-switches");
    expect(response.status).toBe(200);
  });

  it("requires AGENT_MANAGE, not a content key", async () => {
    const { routes } = app(false, true);
    permissions = [PERMISSIONS.CONTENT_DRAFT_WRITE];
    const response = await routes.request("/kill-switches");
    expect(response.status).toBe(403);
  });

  it("sets the tenant stop with the acting user as the audit actor", async () => {
    const { routes, killSwitchService } = app(false, true);
    const response = await routes.request("/kill-switches", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "tenant", enabled: true, reason: "incident" }),
    });

    expect(response.status).toBe(200);
    expect(killSwitchService.set).toHaveBeenCalledWith("org-1", {
      scope: "tenant",
      agentId: null,
      enabled: true,
      reason: "incident",
      actorId: "user-1",
    });
  });

  it("rejects a per-agent switch for an agent outside the tenant", async () => {
    const { routes } = app(false, true);
    REGISTRY.findById.mockResolvedValueOnce(null as never);

    const response = await routes.request("/kill-switches", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "agent",
        agentId: "00000000-0000-4000-8000-000000000000",
        enabled: true,
      }),
    });

    expect(response.status).toBe(404);
  });
});
