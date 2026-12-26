import type { StaffRole } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import type { TeamUser } from "../../ports";
import { createMemoryLifecycleAttemptStore } from "../../testing/lifecycle-attempts.test-helper";
import { registerAuthTeamRoutes } from "./team";

/**
 * Deactivation removes the avatar (H1).
 *
 * The IdP state is the first commit; the avatar pointer and bytes are cleaned afterwards and **best effort**, because
 * failing the action after the account is already deactivated would report a change that happened as an error. Every
 * failure is recorded, and a real removal gets its own audit row with `reason: "deactivated"`.
 */
const { actorFromRequest, noteSwallowed } = vi.hoisted(() => ({
  actorFromRequest: () => ({ userId: "admin-1", permissions: ["auth:manage", "scope:manage"] }),
  noteSwallowed: vi.fn(),
}));

vi.mock("./deps", async () => {
  const actual = await vi.importActual<typeof import("./deps")>("./deps");
  return { ...actual, requireScopeOrAuthManage: () => actorFromRequest() };
});

vi.mock("../../../../platform/swallowed", () => ({
  noteSwallowed: (...args: unknown[]) => noteSwallowed(...args),
}));

function user(userId: string, role: StaffRole): TeamUser {
  return {
    userId,
    email: `${userId}@example.com`,
    displayName: userId.toUpperCase(),
    state: "USER_STATE_ACTIVE",
    role,
    mfaEnrolled: false,
  };
}

function app(options: {
  removeAvatar?: () => Promise<{ key: string; version: string } | null>;
  auditFailsOnAvatar?: boolean;
}) {
  const roster = [user("admin-1", "admin"), user("e1", "editor")];
  const identity = {
    listTeamUsers: vi.fn(async () => roster.map((entry) => ({ ...entry }))),
    deactivateUser: vi.fn(async () => undefined),
    removeAvatar: vi.fn(options.removeAvatar ?? (async () => null)),
  };
  const audit = vi.fn(async (input: { action: string }) => {
    if (options.auditFailsOnAvatar && input.action === "auth.user.avatar_removed") {
      throw new Error("audit sink unavailable");
    }
  });
  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerAuthTeamRoutes(routes, {
    identity,
    audit,
    lifecycleAttempts: createMemoryLifecycleAttemptStore(),
    withOrgLock: async (_orgId, work) => work(),
    tenantSettings: {
      resolveStoreSlug: async (slug: string) => (slug === "org-1" ? "org-1" : null),
    },
  } as never);
  return { routes, identity, audit };
}

async function deactivate(routes: Hono): Promise<Response> {
  return routes.request("/org-1/users/e1/deactivate", {
    method: "POST",
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  noteSwallowed.mockReset();
});

describe("deactivation avatar cleanup (H1)", () => {
  it("removes the avatar after the IdP commit and audits it with reason 'deactivated'", async () => {
    const removed = { key: "avatars/v1/org-1/e1/v1", version: "v1" };
    const { routes, identity, audit } = app({ removeAvatar: async () => removed });

    const response = await deactivate(routes);

    expect(response.status).toBe(200);
    expect(identity.deactivateUser).toHaveBeenCalledWith("org-1", "e1");
    expect(identity.removeAvatar).toHaveBeenCalledWith("org-1", "e1");

    const actions = audit.mock.calls.map(([input]) => (input as { action: string }).action);
    expect(actions).toEqual(["auth.user.deactivated", "auth.user.avatar_removed"]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.avatar_removed",
        actorId: "admin-1",
        subjectId: "e1",
        metadata: expect.objectContaining({
          reason: "deactivated",
          before: { avatarVersion: "v1" },
        }),
      }),
    );
  });

  it("never fails the deactivation when the avatar cleanup fails; the failure is recorded", async () => {
    const { routes, identity, audit } = app({
      removeAvatar: async () => {
        throw new Error("avatar storage unavailable");
      },
    });

    const response = await deactivate(routes);

    // The IdP committed first; reporting 503 here would tell the operator the deactivation failed when it did not.
    expect(response.status).toBe(200);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    const actions = audit.mock.calls.map(([input]) => (input as { action: string }).action);
    expect(actions).toEqual(["auth.user.deactivated"]);
    expect(noteSwallowed).toHaveBeenCalledWith(
      "auth.user.avatar-cleanup-on-deactivate",
      expect.any(Error),
    );
  });

  it("records an audit failure separately from a cleanup failure and still completes the deactivation", async () => {
    const removed = { key: "avatars/v1/org-1/e1/v1", version: "v1" };
    const { routes, audit } = app({
      removeAvatar: async () => removed,
      auditFailsOnAvatar: true,
    });

    const response = await deactivate(routes);

    // The IdP state and the media cleanup succeeded; only the supplementary avatar row failed.
    expect(response.status).toBe(200);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.user.avatar_removed" }),
    );
    expect(noteSwallowed).toHaveBeenCalledWith(
      "auth.user.avatar-audit-on-deactivate",
      expect.any(Error),
    );
    // Not mislabelled as a byte/pointer cleanup failure.
    expect(noteSwallowed).not.toHaveBeenCalledWith(
      "auth.user.avatar-cleanup-on-deactivate",
      expect.anything(),
    );
  });

  it("writes no avatar-removed row when the person had no avatar", async () => {
    const { routes, identity, audit } = app({ removeAvatar: async () => null });

    expect((await deactivate(routes)).status).toBe(200);
    expect(identity.removeAvatar).toHaveBeenCalledWith("org-1", "e1");
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.user.deactivated" }),
    );
  });
});
