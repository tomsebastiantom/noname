import type { StaffRole } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConflictError,
  ServiceUnavailableError,
  StorageError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import type { TeamUser } from "../../ports";
import { createMemoryLifecycleAttemptStore } from "../../testing/lifecycle-attempts.test-helper";
import type { OrgLock } from "./deps";
import { registerAuthTeamRoutes } from "./team";

/**
 * The admin lifecycle routes (L57): deactivate/reactivate, remove-from-store, reset MFA, admin-initiated password
 * reset, profile edit, and the two guards that must hold at the route boundary — the access-manager cap and the
 * last-admin 1→0 refusal.
 *
 * The routes are driven for real (Hono + the domain error envelope); only the permission guard, the role guard and
 * the identity port are replaced, because each has its own focused test.
 */
const { actorFromRequest, assertCanAssignRoleMock } = vi.hoisted(() => ({
  actorFromRequest: (c: {
    req: { header: (name: string) => string | undefined };
  }): { userId: string; permissions: string[] } => {
    const userId = c.req.header("x-test-actor") ?? "admin-1";
    const actorRole = c.req.header("x-test-permissions") ?? "admin";
    return {
      userId,
      permissions:
        actorRole === "access_manager" ? ["scope:manage"] : ["auth:manage", "scope:manage"],
    };
  },
  assertCanAssignRoleMock: vi.fn(async () => undefined),
}));

vi.mock("./deps", async () => {
  const actual = await vi.importActual<typeof import("./deps")>("./deps");
  return {
    ...actual,
    requireScopeOrAuthManage: (c: unknown) => actorFromRequest(c as never),
  };
});

vi.mock("./role-guards", () => ({
  assertCanAssignRole: (...args: unknown[]) => assertCanAssignRoleMock(...args),
}));

function user(
  userId: string,
  role: StaffRole,
  state = "USER_STATE_ACTIVE",
  email = `${userId}@example.com`,
  overrides: Partial<TeamUser> = {},
): TeamUser {
  return {
    userId,
    email,
    displayName: userId.toUpperCase(),
    state,
    role,
    mfaEnrolled: false,
    ...overrides,
  };
}

let roster: TeamUser[] = [];

function makeIdentity() {
  return {
    listTeamUsers: vi.fn(async () => roster.map((entry) => ({ ...entry }))),
    updateTeamUserRole: vi.fn(async (_orgId: string, userId: string, role: StaffRole) => {
      roster = roster.map((entry) => (entry.userId === userId ? { ...entry, role } : entry));
    }),
    deactivateUser: vi.fn(async (_orgId: string, userId: string) => {
      roster = roster.map((entry) =>
        entry.userId === userId ? { ...entry, state: "USER_STATE_INACTIVE" } : entry,
      );
    }),
    reactivateUser: vi.fn(async (_orgId: string, userId: string) => {
      roster = roster.map((entry) =>
        entry.userId === userId ? { ...entry, state: "USER_STATE_ACTIVE" } : entry,
      );
    }),
    unlockUser: vi.fn(async (_orgId: string, userId: string) => {
      roster = roster.map((entry) =>
        entry.userId === userId ? { ...entry, state: "USER_STATE_ACTIVE" } : entry,
      );
    }),
    removeStaffRole: vi.fn(async (_orgId: string, userId: string) => {
      roster = roster.filter((entry) => entry.userId !== userId);
    }),
    resetMfa: vi.fn(async () => ({ removed: true })),
    requestPasswordReset: vi.fn(async () => undefined),
    requestAdminPasswordReset: vi.fn(async () => undefined),
    prepareAdminPasswordReset: vi.fn(async () => ({ slug: "org-1" })),
    updateProfile: vi.fn(async (_orgId: string, userId: string, input: { displayName: string }) => {
      roster = roster.map((entry) =>
        entry.userId === userId ? { ...entry, displayName: input.displayName } : entry,
      );
    }),
    // Deactivation now cleans the avatar afterwards (H1); no pointer in these fixtures.
    removeAvatar: vi.fn(async () => null),
  };
}

/**
 * A serializing stand-in for the injected org lock.
 *
 * Production's is a Postgres advisory lock (composition.ts); this fake keeps the same contract — one org's
 * read-check-write at a time, release on success *and* on failure — so the route can be tested without a database.
 */
function serializingLock() {
  const tails = new Map<string, Promise<void>>();
  const lock: OrgLock = async (orgId, work) => {
    const previous = tails.get(orgId) ?? Promise.resolve();
    const run = previous.then(
      () => work(),
      () => work(),
    );
    tails.set(
      orgId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  };
  return vi.fn(lock);
}

function app(initial: TeamUser[], options: { audit?: boolean } = {}) {
  roster = initial.map((entry) => ({ ...entry }));
  const identity = makeIdentity();
  const audit = vi.fn(async () => undefined);
  const withOrgLock = serializingLock();
  const attempts = createMemoryLifecycleAttemptStore();

  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  registerAuthTeamRoutes(routes, {
    identity,
    audit: options.audit === false ? undefined : audit,
    lifecycleAttempts: attempts,
    withOrgLock,
    tenantSettings: {
      resolveStoreSlug: async (slug: string) => (slug === "org-1" ? "org-1" : null),
    },
  } as never);

  return { routes, identity, audit, withOrgLock, attempts };
}

type Actor = { actor?: string; permissions?: "admin" | "access_manager" };

function headers(actor: Actor = {}): Record<string, string> {
  return {
    "x-test-actor": actor.actor ?? "admin-1",
    "x-test-permissions": actor.permissions ?? "admin",
  };
}

async function call(
  routes: Hono,
  path: string,
  init: { method?: string; body?: unknown; actor?: Actor } = {},
) {
  const response = await routes.request(path, {
    // POST is the shape of every lifecycle action except the role DELETE and the profile PATCH.
    method: init.method ?? "POST",
    headers: { ...headers(init.actor), "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { response, body: (await response.json()) as Record<string, unknown> };
}

beforeEach(() => {
  assertCanAssignRoleMock.mockReset().mockResolvedValue(undefined);
});

describe("deactivate / reactivate", () => {
  it("deactivates a staff user and audits actor, target and before/after", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response, body } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ ok: true });
    expect(identity.deactivateUser).toHaveBeenCalledWith("org-1", "e1");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        action: "auth.user.deactivated",
        // The row describes a human acting on a human, so `evidence.listAudit(org, "user", id)` finds it.
        actorType: "user",
        subjectType: "user",
        actorId: "admin-1",
        subjectId: "e1",
        occurredAt: expect.any(Date),
        idempotencyKey: expect.stringMatching(/^auth\.lifecycle:/),
        metadata: {
          targetEmail: "e1@example.com",
          before: { state: "USER_STATE_ACTIVE", role: "editor" },
          after: { state: "USER_STATE_INACTIVE", role: "editor" },
        },
      }),
    );
  });

  it("runs the lifecycle write inside the injected org lock", async () => {
    const { routes, withOrgLock, identity } = app([user("admin-1", "admin"), user("e1", "editor")]);

    await call(routes, "/org-1/users/e1/deactivate");

    expect(withOrgLock).toHaveBeenCalledWith("org-1", expect.any(Function));
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
  });

  it("releases the org lock when the check inside it refuses", async () => {
    const { routes, withOrgLock } = app([user("a1", "admin")]);

    const first = await call(routes, "/org-1/users/a1/deactivate", {
      actor: { actor: "a1" },
    });
    const second = await call(routes, "/org-1/users/a1/deactivate", {
      actor: { actor: "a1" },
    });

    // Both were refused by the last-admin rule, and both got through the lock — a rejected work function must not
    // wedge the org's queue.
    expect(first.response.status).toBe(400);
    expect(second.response.status).toBe(400);
    expect(withOrgLock).toHaveBeenCalledTimes(2);
  });

  it("round-trips deactivation and reactivation", async () => {
    const { routes, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    await call(routes, "/org-1/users/e1/deactivate");
    expect(roster.find((entry) => entry.userId === "e1")?.state).toBe("USER_STATE_INACTIVE");

    const { response } = await call(routes, "/org-1/users/e1/reactivate");
    expect(response.status).toBe(200);
    expect(roster.find((entry) => entry.userId === "e1")?.state).toBe("USER_STATE_ACTIVE");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.reactivated",
        actorType: "user",
        subjectType: "user",
        metadata: expect.objectContaining({
          before: { state: "USER_STATE_INACTIVE", role: "editor" },
          after: { state: "USER_STATE_ACTIVE", role: "editor" },
        }),
      }),
    );
  });

  it("answers 409 for an already-deactivated user without calling ZITADEL or auditing", async () => {
    const { routes, identity, audit } = app([
      user("admin-1", "admin"),
      user("e1", "editor", "USER_STATE_INACTIVE"),
    ]);

    const { response, body } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(409);
    expect(String(body.error)).toContain("already deactivated");
    expect(identity.deactivateUser).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("answers 409 for an already-active user without calling ZITADEL or auditing", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response, body } = await call(routes, "/org-1/users/e1/reactivate");

    expect(response.status).toBe(409);
    expect(String(body.error)).toContain("already active");
    expect(identity.reactivateUser).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  /**
   * ZITADEL has more states than active/inactive (an invite is INITIAL, a lockout is LOCKED, a suspension is
   * SUSPENDED). Deactivate/reactivate are only meaningful for the two the UI offers; anything else is refused as a
   * typed 409 naming the state, before the provider is called and without an audit row for a change that never
   * happened.
   */
  it.each(["USER_STATE_INITIAL", "USER_STATE_LOCKED", "USER_STATE_SUSPENDED"])(
    "answers 409 naming %s for deactivate, without calling ZITADEL or auditing",
    async (state) => {
      const { routes, identity, audit } = app([
        user("admin-1", "admin"),
        user("e1", "editor", state),
      ]);

      const { response, body } = await call(routes, "/org-1/users/e1/deactivate");

      expect(response.status).toBe(409);
      expect(String(body.error)).toContain(state);
      expect(identity.deactivateUser).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    },
  );

  it.each(["USER_STATE_INITIAL", "USER_STATE_LOCKED", "USER_STATE_SUSPENDED"])(
    "answers 409 naming %s for reactivate, without calling ZITADEL or auditing",
    async (state) => {
      const { routes, identity, audit } = app([
        user("admin-1", "admin"),
        user("e1", "editor", state),
      ]);

      const { response, body } = await call(routes, "/org-1/users/e1/reactivate");

      expect(response.status).toBe(409);
      expect(String(body.error)).toContain(state);
      expect(identity.reactivateUser).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    },
  );

  it("returns 404 and calls nothing for a user with no staff role", async () => {
    const { routes, identity } = app([user("admin-1", "admin")]);

    const { response } = await call(routes, "/org-1/users/ghost/deactivate");

    expect(response.status).toBe(404);
    expect(identity.deactivateUser).not.toHaveBeenCalled();
  });

  it("refuses before changing anything when the audit sink is not configured", async () => {
    const { routes, identity } = app([user("admin-1", "admin"), user("e1", "editor")], {
      audit: false,
    });

    const { response } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(503);
    expect(identity.deactivateUser).not.toHaveBeenCalled();
  });
});

describe("unlock LOCKED accounts", () => {
  it("unlocks a LOCKED user through ZITADEL and audits the transition", async () => {
    const { routes, identity, audit } = app([
      user("admin-1", "admin"),
      user("e1", "editor", "USER_STATE_LOCKED"),
    ]);

    const { response, body } = await call(routes, "/org-1/users/e1/unlock");

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ ok: true });
    expect(identity.unlockUser).toHaveBeenCalledWith("org-1", "e1");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.unlocked",
        actorType: "user",
        subjectType: "user",
        actorId: "admin-1",
        subjectId: "e1",
        occurredAt: expect.any(Date),
        metadata: expect.objectContaining({
          before: { state: "USER_STATE_LOCKED", role: "editor" },
          after: { state: "USER_STATE_ACTIVE", role: "editor" },
        }),
      }),
    );
  });

  it.each([
    "USER_STATE_ACTIVE",
    "USER_STATE_INACTIVE",
    "USER_STATE_SUSPENDED",
    "USER_STATE_INITIAL",
  ])("answers 409 naming %s and does not call unlock", async (state) => {
    const { routes, identity, audit } = app([
      user("admin-1", "admin"),
      user("e1", "editor", state),
    ]);

    const { response, body } = await call(routes, "/org-1/users/e1/unlock");

    expect(response.status).toBe(409);
    expect(String(body.error)).toContain(state === "USER_STATE_ACTIVE" ? "already active" : state);
    expect(identity.unlockUser).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("keeps the access-manager cap over an admin lockout", async () => {
    const { routes, identity } = app([
      user("a1", "admin", "USER_STATE_LOCKED"),
      user("am", "access_manager"),
    ]);

    const { response } = await call(routes, "/org-1/users/a1/unlock", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.unlockUser).not.toHaveBeenCalled();
  });
});

describe("durable lifecycle attempt protocol (D-021)", () => {
  it("retries by finalizing the provider-applied attempt after an audit failure, without calling ZITADEL twice", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor"),
    ]);
    audit.mockRejectedValueOnce(new ServiceUnavailableError("audit sink unavailable"));

    const first = await call(routes, "/org-1/users/e1/deactivate");
    expect(first.response.status).toBe(503);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    expect(roster.find((entry) => entry.userId === "e1")?.state).toBe("USER_STATE_INACTIVE");
    expect(attempts.attempts[0]?.status).toBe("provider_applied");
    expect(attempts.attempts[0]?.metadata).toBeTruthy();

    const second = await call(routes, "/org-1/users/e1/deactivate");
    expect(second.response.status).toBe(200);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(2);
    const firstAudit = audit.mock.calls[0]?.[0] as {
      idempotencyKey?: string;
      occurredAt?: Date;
    };
    const secondAudit = audit.mock.calls[1]?.[0] as {
      idempotencyKey?: string;
      occurredAt?: Date;
    };
    expect(secondAudit.idempotencyKey).toBe(firstAudit.idempotencyKey);
    expect(secondAudit.occurredAt).toEqual(firstAudit.occurredAt);
    expect(attempts.attempts[0]?.status).toBe("finalized");
    expect(attempts.attempts[0]?.metadata).toBeNull();
  });

  it("finalizes a pending attempt when the IdP state already reflects the write", async () => {
    const occurredAt = new Date("2026-12-25T12:00:00.000Z");
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor", "USER_STATE_INACTIVE"),
    ]);
    const attempt = await attempts.begin({
      orgId: "org-1",
      action: "auth.user.deactivated",
      targetUserId: "e1",
      actorId: "admin-1",
      occurredAt,
      metadata: {
        targetEmail: "e1@example.com",
        before: { state: "USER_STATE_ACTIVE", role: "editor" },
        after: { state: "USER_STATE_INACTIVE", role: "editor" },
      },
    });

    const { response } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(200);
    expect(identity.deactivateUser).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.deactivated",
        idempotencyKey: attempt.idempotencyKey,
        occurredAt,
      }),
    );
    expect(attempts.attempts[0]?.status).toBe("finalized");
  });

  it("refuses a different action while another action's pending attempt is unresolved", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor"),
    ]);
    await attempts.begin({
      orgId: "org-1",
      action: "auth.user.role_changed",
      targetUserId: "e1",
      actorId: "admin-1",
      occurredAt: new Date(),
      metadata: { before: { role: "editor" }, after: { role: "publisher" } },
    });

    const { response, body } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(409);
    expect(String(body.error)).toContain("awaiting confirmation");
    expect(identity.deactivateUser).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("finalizes an old provider-applied role attempt and applies a changed role payload as a fresh command", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("p1", "editor"),
    ]);
    audit.mockRejectedValueOnce(new ServiceUnavailableError("audit sink unavailable"));

    const first = await call(routes, "/org-1/users/p1/role", {
      method: "PUT",
      body: { role: "publisher" },
    });
    expect(first.response.status).toBe(503);
    expect(roster.find((entry) => entry.userId === "p1")?.role).toBe("publisher");

    const second = await call(routes, "/org-1/users/p1/role", {
      method: "PUT",
      body: { role: "editor" },
    });

    expect(second.response.status).toBe(200);
    expect(identity.updateTeamUserRole.mock.calls).toEqual([
      ["org-1", "p1", "publisher"],
      ["org-1", "p1", "editor"],
    ]);
    expect(audit).toHaveBeenCalledTimes(3);
    const audits = audit.mock.calls.map(
      ([input]) =>
        input as {
          idempotencyKey?: string;
          metadata?: { before?: { role?: unknown }; after?: { role?: unknown } };
        },
    );
    expect(audits[0]?.metadata?.after?.role).toBe("publisher");
    expect(audits[1]?.metadata?.after?.role).toBe("publisher");
    expect(audits[2]?.metadata?.before?.role).toBe("publisher");
    expect(audits[2]?.metadata?.after?.role).toBe("editor");
    expect(attempts.attempts[0]?.status).toBe("finalized");
    expect(attempts.attempts[1]?.status).toBe("finalized");
  });

  it("reconciles a pending role attempt against its recorded after-state, not the new body", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("p1", "publisher"),
    ]);
    const attempt = await attempts.begin({
      orgId: "org-1",
      action: "auth.user.role_changed",
      targetUserId: "p1",
      targetRole: "editor",
      actorId: "admin-1",
      occurredAt: new Date("2026-12-25T12:00:00.000Z"),
      metadata: {
        before: { state: "USER_STATE_ACTIVE", role: "editor" },
        after: { state: "USER_STATE_ACTIVE", role: "publisher" },
      },
    });

    const { response } = await call(routes, "/org-1/users/p1/role", {
      method: "PUT",
      body: { role: "editor" },
    });

    expect(response.status).toBe(200);
    expect(identity.updateTeamUserRole).toHaveBeenCalledWith("org-1", "p1", "editor");
    expect(audit).toHaveBeenCalledTimes(2);
    expect(audit.mock.calls[0]?.[0]).toMatchObject({
      idempotencyKey: attempt.idempotencyKey,
      metadata: { after: { role: "publisher" } },
    });
    expect(attempts.attempts[0]?.status).toBe("finalized");
    expect(attempts.attempts[1]?.status).toBe("finalized");
  });

  it("applies a changed profile payload after finalizing an old provider-applied attempt", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor"),
    ]);
    audit.mockRejectedValueOnce(new ServiceUnavailableError("audit sink unavailable"));

    const first = await call(routes, "/org-1/users/e1/profile", {
      method: "PATCH",
      body: { displayName: "Publisher Name" },
    });
    expect(first.response.status).toBe(503);
    expect(roster.find((entry) => entry.userId === "e1")?.displayName).toBe("Publisher Name");

    const second = await call(routes, "/org-1/users/e1/profile", {
      method: "PATCH",
      body: { displayName: "Admin Name" },
    });

    expect(second.response.status).toBe(200);
    expect(identity.updateProfile.mock.calls).toEqual([
      ["org-1", "e1", { displayName: "Publisher Name" }],
      ["org-1", "e1", { displayName: "Admin Name" }],
    ]);
    expect(audit).toHaveBeenCalledTimes(3);
    expect(attempts.attempts[0]?.status).toBe("finalized");
    expect(attempts.attempts[1]?.status).toBe("finalized");
  });

  it("keeps an ambiguous provider failure pending and reconciles the applied state on retry", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor"),
    ]);
    identity.deactivateUser.mockImplementationOnce(async (_orgId: string, userId: string) => {
      roster = roster.map((entry) =>
        entry.userId === userId ? { ...entry, state: "USER_STATE_INACTIVE" } : entry,
      );
      throw new ServiceUnavailableError("ZITADEL timeout after applying the write");
    });

    const first = await call(routes, "/org-1/users/e1/deactivate");
    expect(first.response.status).toBe(503);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    expect(attempts.attempts[0]?.status).toBe("pending");
    expect(attempts.attempts[0]?.metadata).toBeTruthy();
    expect(audit).not.toHaveBeenCalled();

    const retry = await call(routes, "/org-1/users/e1/deactivate");
    expect(retry.response.status).toBe(200);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(attempts.attempts[0]?.status).toBe("finalized");
  });

  it("marks a definitive provider rejection failed with its provider status", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor"),
    ]);
    identity.deactivateUser.mockRejectedValueOnce(new ConflictError("User is already inactive"));

    const { response } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(409);
    expect(audit).not.toHaveBeenCalled();
    expect(attempts.attempts[0]?.status).toBe("failed");
    expect(attempts.attempts[0]?.failureReason).toBe("provider_rejected:409:CONFLICT");
    expect(attempts.attempts[0]?.metadata).toBeNull();
  });

  it("classifies a 4xx wrapped by the ZITADEL adapter as definitive and records its upstream status", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor"),
    ]);
    identity.deactivateUser.mockRejectedValueOnce(
      new ServiceUnavailableError("ZITADEL v2 /users/e1/deactivate → 400: invalid state", {
        status: 400,
        code: 7,
      }),
    );

    const { response } = await call(routes, "/org-1/users/e1/deactivate");

    expect(response.status).toBe(503);
    expect(audit).not.toHaveBeenCalled();
    expect(attempts.attempts[0]?.status).toBe("failed");
    expect(attempts.attempts[0]?.failureReason).toBe("provider_rejected:400:7");
  });

  it("keeps a provider-applied attempt retryable when markProviderApplied fails", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor"),
    ]);
    const originalApplied = attempts.markProviderApplied;
    attempts.markProviderApplied = vi
      .fn(originalApplied)
      .mockRejectedValueOnce(new StorageError("attempt store write failed"));

    const first = await call(routes, "/org-1/users/e1/deactivate");
    expect(first.response.status).toBe(500);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    expect(attempts.attempts[0]?.status).toBe("pending");
    expect(audit).not.toHaveBeenCalled();

    const retry = await call(routes, "/org-1/users/e1/deactivate");
    expect(retry.response.status).toBe(200);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(attempts.attempts[0]?.status).toBe("finalized");
  });

  it("re-finalizes the same audit event when markFinalized fails", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor"),
    ]);
    const originalFinalized = attempts.markFinalized;
    attempts.markFinalized = vi
      .fn(originalFinalized)
      .mockRejectedValueOnce(new StorageError("attempt finalize write failed"));

    const first = await call(routes, "/org-1/users/e1/deactivate");
    expect(first.response.status).toBe(500);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(attempts.attempts[0]?.status).toBe("provider_applied");

    const retry = await call(routes, "/org-1/users/e1/deactivate");
    expect(retry.response.status).toBe(200);
    expect(identity.deactivateUser).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(2);
    const firstAudit = audit.mock.calls[0]?.[0] as { idempotencyKey?: string };
    const retryAudit = audit.mock.calls[1]?.[0] as { idempotencyKey?: string };
    expect(retryAudit.idempotencyKey).toBe(firstAudit.idempotencyKey);
    expect(attempts.attempts[0]?.status).toBe("finalized");
  });

  it("refuses a lower-privileged retry of an admin profile attempt using the stored target role", async () => {
    const { routes, audit, attempts } = app([user("a1", "admin"), user("am", "access_manager")]);
    await attempts.begin({
      orgId: "org-1",
      action: "auth.user.profile_updated",
      targetUserId: "a1",
      targetRole: "admin",
      actorId: "admin-original",
      occurredAt: new Date("2026-12-25T12:00:00.000Z"),
      metadata: {
        targetEmail: "a1@example.com",
        before: { displayName: "Old Name" },
        after: { displayName: "New Name" },
      },
    });
    const [attempt] = attempts.attempts;
    // Mark provider-applied through the store while keeping the admin target role recorded.
    await attempts.markProviderApplied(attempt!.id, attempt!.metadata ?? {});

    const { response } = await call(routes, "/org-1/users/a1/profile", {
      method: "PATCH",
      body: { displayName: "New Name" },
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
    expect(attempts.attempts[0]?.status).toBe("provider_applied");
  });

  it("preserves the original attempt actor when a retry finalizes the audit row", async () => {
    const { routes, audit, attempts } = app([
      user("admin-1", "admin"),
      user("admin-2", "admin"),
      user("e1", "editor"),
    ]);
    const attempt = await attempts.begin({
      orgId: "org-1",
      action: "auth.user.profile_updated",
      targetUserId: "e1",
      targetRole: "editor",
      actorId: "admin-1",
      occurredAt: new Date("2026-12-25T12:00:00.000Z"),
      metadata: {
        targetEmail: "e1@example.com",
        before: { displayName: "E1" },
        after: { displayName: "New Name" },
      },
    });
    await attempts.markProviderApplied(attempt.id, attempt.metadata ?? {});

    const { response } = await call(routes, "/org-1/users/e1/profile", {
      method: "PATCH",
      body: { displayName: "New Name" },
      actor: { actor: "admin-2" },
    });

    expect(response.status).toBe(200);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "admin-1",
        subjectId: "e1",
        idempotencyKey: attempt.idempotencyKey,
      }),
    );
  });
});

describe("remove from store", () => {
  it("clears the staff role without deleting the account and audits the transition", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);
    identity.removeAvatar.mockResolvedValueOnce({ key: "avatars/v1/org-1/e1/v9", version: "v9" });

    const { response, body } = await call(routes, "/org-1/users/e1/role", { method: "DELETE" });

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ ok: true });
    expect(identity.removeStaffRole).toHaveBeenCalledWith("org-1", "e1");
    expect(identity.removeAvatar).toHaveBeenCalledWith("org-1", "e1");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.avatar_removed",
        metadata: expect.objectContaining({ reason: "staff_role_removed" }),
      }),
    );
    // The account is still there; only the staff grant is gone.
    expect(identity.removeStaffRole).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.staff_role_removed",
        actorType: "user",
        subjectType: "user",
        actorId: "admin-1",
        subjectId: "e1",
        metadata: expect.objectContaining({
          before: { state: "USER_STATE_ACTIVE", role: "editor" },
          after: { state: "USER_STATE_ACTIVE", role: null },
        }),
      }),
    );
  });
});

describe("role change audit and guard", () => {
  it("audits a role change with before/after", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("p1", "publisher")]);

    const { response } = await call(routes, "/org-1/users/p1/role", {
      method: "PUT",
      body: { role: "editor" },
    });

    expect(response.status).toBe(200);
    expect(identity.updateTeamUserRole).toHaveBeenCalledWith("org-1", "p1", "editor");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.role_changed",
        actorType: "user",
        subjectType: "user",
        metadata: expect.objectContaining({
          before: { state: "USER_STATE_ACTIVE", role: "publisher" },
          after: { state: "USER_STATE_ACTIVE", role: "editor" },
        }),
      }),
    );
  });

  it("records a first role grant without an empty target email", async () => {
    // A role can be granted to a user who is not staff yet; that person is not in the roster, so there is no email to
    // copy into the row. An empty string would read as "the target had no email", which is a different fact.
    const { routes, audit } = app([user("admin-1", "admin")]);

    const { response } = await call(routes, "/org-1/users/newcomer/role", {
      method: "PUT",
      body: { role: "editor" },
    });

    expect(response.status).toBe(200);
    const callInput = audit.mock.calls[0]?.[0] as {
      metadata?: Record<string, unknown>;
    };
    expect(callInput.metadata).toBeDefined();
    expect(callInput.metadata && "targetEmail" in callInput.metadata).toBe(false);
  });

  it("still refuses a role the caller may not assign, before any write or audit", async () => {
    assertCanAssignRoleMock.mockRejectedValueOnce(
      new ValidationError("role", "Cannot assign this role"),
    );
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response, body } = await call(routes, "/org-1/users/e1/role", {
      method: "PUT",
      body: { role: "admin" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error)).toContain("Cannot assign this role");
    expect(identity.updateTeamUserRole).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("last-admin guard (1 → 0)", () => {
  it("refuses demoting the only active admin", async () => {
    const { routes, identity, audit } = app([user("a1", "admin")]);

    const { response, body } = await call(routes, "/org-1/users/a1/role", {
      method: "PUT",
      body: { role: "editor" },
      actor: { actor: "a1" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error).toLowerCase()).toContain("add another admin first");
    expect(identity.updateTeamUserRole).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("refuses removing the staff role of the only active admin", async () => {
    const { routes, identity } = app([user("a1", "admin")]);

    const { response, body } = await call(routes, "/org-1/users/a1/role", {
      method: "DELETE",
      actor: { actor: "a1" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error).toLowerCase()).toContain("add another admin first");
    expect(identity.removeStaffRole).not.toHaveBeenCalled();
  });

  it("refuses deactivating the only active admin", async () => {
    const { routes, identity } = app([user("a1", "admin")]);

    const { response, body } = await call(routes, "/org-1/users/a1/deactivate", {
      actor: { actor: "a1" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error).toLowerCase()).toContain("add another admin first");
    expect(identity.deactivateUser).not.toHaveBeenCalled();
  });

  it("allows self-demotion when another active admin remains", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("a2", "admin")]);

    const { response } = await call(routes, "/org-1/users/a1/role", {
      method: "PUT",
      body: { role: "editor" },
      actor: { actor: "a1" },
    });

    expect(response.status).toBe(200);
    expect(identity.updateTeamUserRole).toHaveBeenCalledWith("org-1", "a1", "editor");
  });

  it("does not count an inactive admin as the remaining admin", async () => {
    const { routes, identity } = app([
      user("a1", "admin"),
      user("a2", "admin", "USER_STATE_INACTIVE"),
    ]);

    const { response } = await call(routes, "/org-1/users/a1/deactivate", {
      actor: { actor: "a2" },
    });

    expect(response.status).toBe(400);
    expect(identity.deactivateUser).not.toHaveBeenCalled();
  });

  it("serializes concurrent demotions so two admins cannot race to zero", async () => {
    const { routes } = app([user("a1", "admin"), user("a2", "admin")]);

    const [first, second] = await Promise.all([
      call(routes, "/org-1/users/a1/role", {
        method: "PUT",
        body: { role: "editor" },
        actor: { actor: "a2" },
      }),
      call(routes, "/org-1/users/a2/role", {
        method: "PUT",
        body: { role: "editor" },
        actor: { actor: "a1" },
      }),
    ]);

    expect([first.response.status, second.response.status].sort()).toEqual([200, 400]);
    expect(roster.filter((entry) => entry.role === "admin")).toHaveLength(1);
  });
});

describe("access-manager cap", () => {
  it("refuses an access manager deactivating an admin", async () => {
    const { routes, identity, audit } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response, body } = await call(routes, "/org-1/users/a1/deactivate", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(String(body.error)).toContain(
      "Only a store admin may perform account actions on a store admin",
    );
    expect(identity.deactivateUser).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("refuses an access manager resetting an admin's MFA", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response } = await call(routes, "/org-1/users/a1/mfa/reset", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.resetMfa).not.toHaveBeenCalled();
  });

  it("refuses an access manager reactivating an admin", async () => {
    const { routes, identity } = app([
      user("a1", "admin", "USER_STATE_INACTIVE"),
      user("am", "access_manager"),
    ]);

    const { response } = await call(routes, "/org-1/users/a1/reactivate", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.reactivateUser).not.toHaveBeenCalled();
  });

  it("refuses an access manager changing an admin's role", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response } = await call(routes, "/org-1/users/a1/role", {
      method: "PUT",
      body: { role: "editor" },
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.updateTeamUserRole).not.toHaveBeenCalled();
  });

  it("refuses an access manager sending an admin a password reset", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response } = await call(routes, "/org-1/users/a1/password-reset", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.requestPasswordReset).not.toHaveBeenCalled();
  });

  it("refuses an access manager editing an admin's profile", async () => {
    const { routes, identity } = app([user("a1", "admin"), user("am", "access_manager")]);

    const { response } = await call(routes, "/org-1/users/a1/profile", {
      method: "PATCH",
      body: { displayName: "Renamed" },
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(400);
    expect(identity.updateProfile).not.toHaveBeenCalled();
  });

  it("lets an access manager manage a non-admin", async () => {
    const { routes, identity } = app([
      user("a1", "admin"),
      user("am", "access_manager"),
      user("e1", "editor"),
    ]);

    const { response } = await call(routes, "/org-1/users/e1/deactivate", {
      actor: { actor: "am", permissions: "access_manager" },
    });

    expect(response.status).toBe(200);
    expect(identity.deactivateUser).toHaveBeenCalledWith("org-1", "e1");
  });
});

describe("reset MFA", () => {
  it("reports whether a factor was removed and audits the reset", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response, body } = await call(routes, "/org-1/users/e1/mfa/reset");

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ ok: true, removed: true });
    expect(identity.resetMfa).toHaveBeenCalledWith("org-1", "e1");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.mfa_reset",
        actorType: "user",
        subjectType: "user",
        metadata: expect.objectContaining({
          // The public route stays `mfa/reset`; the row names the factor that was actually removed.
          factor: "totp",
          before: { mfaEnrolled: false },
          after: { mfaEnrolled: false, removed: true },
        }),
      }),
    );
  });

  it("does not audit, and does not answer 200, when the factor removal fails", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);
    identity.resetMfa.mockRejectedValueOnce(new Error("factors endpoint unavailable"));

    const { response } = await call(routes, "/org-1/users/e1/mfa/reset");

    expect(response.status).toBe(500);
    expect(audit).not.toHaveBeenCalled();
  });

  it("omits before.mfaEnrolled when the roster's factors read was unknown", async () => {
    const { routes, audit } = app([
      user("admin-1", "admin"),
      user("e1", "editor", "USER_STATE_ACTIVE", "e1@example.com", { mfaEnrolled: null }),
    ]);

    const { response } = await call(routes, "/org-1/users/e1/mfa/reset");

    expect(response.status).toBe(200);
    const input = audit.mock.calls[0]?.[0] as { metadata?: Record<string, unknown> };
    expect(input.metadata).toBeDefined();
    expect(input.metadata?.before).toBeUndefined();
    expect(input.metadata?.after).toEqual({ mfaEnrolled: false, removed: true });
  });

  it("keeps a pending reset pending while the retry factors read is unknown, then finalizes from the recorded before-state", async () => {
    const { routes, identity, audit, attempts } = app([
      user("admin-1", "admin"),
      user("e1", "editor", "USER_STATE_ACTIVE", "e1@example.com", { mfaEnrolled: null }),
    ]);
    await attempts.begin({
      orgId: "org-1",
      action: "auth.user.mfa_reset",
      targetUserId: "e1",
      targetRole: "editor",
      actorId: "admin-1",
      occurredAt: new Date("2026-12-25T12:00:00.000Z"),
      metadata: {
        targetEmail: "e1@example.com",
        before: { mfaEnrolled: true },
        extra: { factor: "totp" },
        after: { mfaEnrolled: false },
      },
    });

    const unknown = await call(routes, "/org-1/users/e1/mfa/reset");
    expect(unknown.response.status).toBe(503);
    expect(identity.resetMfa).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    expect(attempts.attempts[0]?.status).toBe("pending");
    expect(attempts.attempts[0]?.metadata).toBeTruthy();

    // The provider already removed the factor; once the read recovers the retry finalizes instead of resetting again.
    roster = roster.map((entry) =>
      entry.userId === "e1" ? { ...entry, mfaEnrolled: false } : entry,
    );
    const retry = await call(routes, "/org-1/users/e1/mfa/reset");

    expect(retry.response.status).toBe(200);
    expect(retry.body.data).toEqual({ ok: true, removed: true });
    expect(identity.resetMfa).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          before: { mfaEnrolled: true },
          after: { mfaEnrolled: false, removed: true },
        }),
      }),
    );
    expect(attempts.attempts[0]?.status).toBe("finalized");
  });
});

describe("admin-initiated password reset", () => {
  it("uses the strict admin reset path with the target's email and audits only after it succeeds", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response } = await call(routes, "/org-1/users/e1/password-reset");

    expect(response.status).toBe(200);
    expect(identity.requestAdminPasswordReset).toHaveBeenCalledWith({
      orgId: "org-1",
      email: "e1@example.com",
      slug: "org-1",
    });
    expect(identity.prepareAdminPasswordReset).toHaveBeenCalledWith("org-1");
    // The public constant-success path is not used by the authenticated admin route.
    expect(identity.requestPasswordReset).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.password_reset_requested",
        actorType: "user",
        subjectType: "user",
        subjectId: "e1",
        metadata: expect.objectContaining({
          targetEmail: "e1@example.com",
          // Audited only after the strict reset path (code + enqueue) succeeded; not an implied delivery receipt.
          after: { state: "USER_STATE_ACTIVE", role: "editor", passwordResetRequested: true },
        }),
      }),
    );
  });

  it("surfaces a code-request failure as an error and records no passwordResetRequested audit", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);
    identity.requestAdminPasswordReset.mockRejectedValueOnce(
      new ServiceUnavailableError(
        "ZITADEL v2 /users/e1/password_reset → 400: User is not yet initialized",
      ),
    );

    const { response } = await call(routes, "/org-1/users/e1/password-reset");

    expect(response.status).toBe(503);
    expect(identity.requestPasswordReset).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("surfaces a mail enqueue failure as an error and records no passwordResetRequested audit", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);
    identity.requestAdminPasswordReset.mockRejectedValueOnce(
      new ServiceUnavailableError("Password reset email could not be queued", {
        orgId: "org-1",
        queued: false,
      }),
    );

    const { response } = await call(routes, "/org-1/users/e1/password-reset");

    expect(response.status).toBe(503);
    expect(identity.requestPasswordReset).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("resolves settings before taking the org lock", async () => {
    const { routes, identity, withOrgLock } = app([user("admin-1", "admin"), user("e1", "editor")]);
    const order: string[] = [];
    identity.prepareAdminPasswordReset.mockImplementation(async () => {
      order.push("prepare");
      return { slug: "org-1" };
    });
    const lock = withOrgLock.getMockImplementation();
    if (!lock) throw new Error("the test lock lost its implementation");
    withOrgLock.mockImplementation(async (orgId, work) => {
      order.push("lock");
      return lock(orgId, work);
    });

    const { response } = await call(routes, "/org-1/users/e1/password-reset");

    expect(response.status).toBe(200);
    expect(order.slice(0, 2)).toEqual(["prepare", "lock"]);
  });
});

describe("profile update", () => {
  it("updates the display name and audits before/after", async () => {
    const { routes, identity, audit } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response } = await call(routes, "/org-1/users/e1/profile", {
      method: "PATCH",
      body: { displayName: "  Ada Lovelace  " },
    });

    expect(response.status).toBe(200);
    expect(identity.updateProfile).toHaveBeenCalledWith("org-1", "e1", {
      displayName: "Ada Lovelace",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.user.profile_updated",
        actorType: "user",
        subjectType: "user",
        metadata: expect.objectContaining({
          before: { displayName: "E1" },
          after: { displayName: "Ada Lovelace" },
        }),
      }),
    );
  });

  it("refuses a blank display name before calling the port", async () => {
    const { routes, identity } = app([user("admin-1", "admin"), user("e1", "editor")]);

    const { response } = await call(routes, "/org-1/users/e1/profile", {
      method: "PATCH",
      body: { displayName: "   " },
    });

    expect(response.status).toBe(400);
    expect(identity.updateProfile).not.toHaveBeenCalled();
  });
});
