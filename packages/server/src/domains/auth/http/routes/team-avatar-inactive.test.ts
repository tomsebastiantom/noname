import type { StaffRole } from "@noname/auth";
import { Hono } from "hono";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import type { TeamUser } from "../../ports";
import { createMemoryLifecycleAttemptStore } from "../../testing/lifecycle-attempts.test-helper";
import type { OrgLock } from "./deps";
import { registerAuthTeamRoutes } from "./team";

/**
 * The deactivation/upload race (H1 round 2, P2-2).
 *
 * An unexpired token on a deactivated account must not recreate a photo. The upload and the deactivation share the
 * per-org cross-replica lock, and the upload re-reads the caller's ZITADEL state **inside** it: a deactivation that
 * commits first makes the waiting upload refuse; an upload that commits first is swept by the deactivation's cleanup.
 */
const actorFromRequest = vi.hoisted(() => () => ({
  userId: "admin-1",
  permissions: ["auth:manage", "scope:manage"],
}));

vi.mock("./deps", async () => {
  const actual = await vi.importActual<typeof import("./deps")>("./deps");
  return { ...actual, requireScopeOrAuthManage: () => actorFromRequest() };
});

const requireAuthenticatedUserMock = vi.fn();

vi.mock("../../../../kernel/auth/http/guards", async () => {
  const actual = await vi.importActual<typeof import("../../../../kernel/auth/http/guards")>(
    "../../../../kernel/auth/http/guards",
  );
  return { ...actual, requireAuthenticatedUser: (c: never) => requireAuthenticatedUserMock(c) };
});

function user(userId: string, role: StaffRole, state: string): TeamUser {
  return {
    userId,
    email: `${userId}@example.com`,
    displayName: userId.toUpperCase(),
    state,
    role,
    mfaEnrolled: false,
  };
}

/** A transaction-bound store stand-in; the race test never reaches the upload because the state check refuses first. */
const txPointers = {
  get: vi.fn(async () => null),
  upsert: vi.fn(async () => undefined),
  insertIfAbsent: vi.fn(async () => true),
  delete: vi.fn(async () => undefined),
  deleteByUser: vi.fn(async () => undefined),
};

/** A serializing stand-in for the injected Postgres advisory lock. */
function serializingLock() {
  const tails = new Map<string, Promise<void>>();
  const lock: OrgLock = async (orgId, work) => {
    const previous = tails.get(orgId) ?? Promise.resolve();
    const run = previous.then(
      () => work({ avatarPointers: txPointers }),
      () => work({ avatarPointers: txPointers }),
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

async function png(): Promise<Buffer> {
  return sharp({
    create: { width: 32, height: 32, channels: 3, background: { r: 1, g: 2, b: 3 } },
  })
    .png()
    .toBuffer();
}

describe("deactivation/upload race (H1 round 2)", () => {
  beforeEach(() => {
    requireAuthenticatedUserMock.mockReset().mockImplementation(async (c: never) => {
      const request = c as unknown as { req: { header(name: string): string | undefined } };
      const userId = request.req.header("x-test-user") ?? "admin-1";
      return { userId, userToken: "token", payload: { sub: userId } };
    });
  });

  it("refuses an upload that waits for a deactivation, so no photo is recreated", async () => {
    const roster = [
      user("admin-1", "admin", "USER_STATE_ACTIVE"),
      user("e1", "editor", "USER_STATE_ACTIVE"),
    ];
    const stateByUser = new Map(roster.map((entry) => [entry.userId, entry.state]));

    let releaseDeactivation: () => void = () => undefined;
    const deactivationGate = new Promise<void>((resolve) => {
      releaseDeactivation = resolve;
    });
    let deactivationEntered: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      deactivationEntered = resolve;
    });

    const identity = {
      listTeamUsers: vi.fn(async () => roster.map((entry) => ({ ...entry }))),
      deactivateUser: vi.fn(async () => {
        deactivationEntered();
        await deactivationGate;
        stateByUser.set("e1", "USER_STATE_INACTIVE");
      }),
      removeAvatar: vi.fn(async () => null),
      getTeamUserRole: vi.fn(async (_orgId: string, userId: string) =>
        userId === "e1" ? "editor" : null,
      ),
      getTeamUserState: vi.fn(async (_orgId: string, userId: string) => ({
        resolved: true,
        state: stateByUser.get(userId) ?? null,
      })),
      uploadAvatar: vi.fn(async () => ({ key: "avatars/v1/org-1/e1/new", version: "new" })),
    };

    const routes = new Hono();
    routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
    routes.use("*", async (c, next) => {
      c.set("orgId", "org-1");
      await next();
    });
    registerAuthTeamRoutes(routes, {
      identity,
      audit: async () => undefined,
      lifecycleAttempts: createMemoryLifecycleAttemptStore(),
      withOrgLock: serializingLock(),
      tenantSettings: {
        resolveStoreSlug: async (slug: string) => (slug === "org-1" ? "org-1" : null),
      },
    } as never);

    // The admin's deactivation enters the lock and waits on the gate.
    const deactivation = routes.request("/org-1/users/e1/deactivate", {
      method: "POST",
      headers: { "x-test-user": "admin-1" },
    });
    await entered;

    // The deactivated person's still-valid token tries to upload while the deactivation holds the lock.
    const form = new FormData();
    form.append("file", new File([new Uint8Array(await png())], "me.png", { type: "image/png" }));
    const upload = routes.request("/org-1/me/avatar", {
      method: "POST",
      headers: { "x-test-user": "e1" },
      body: form,
    });

    releaseDeactivation();
    const [deactivationResponse, uploadResponse] = await Promise.all([deactivation, upload]);

    expect(deactivationResponse.status).toBe(200);
    expect(uploadResponse.status).toBe(403);
    expect((await uploadResponse.json()) as { code: string }).toMatchObject({
      code: "AVATAR_ACCOUNT_INACTIVE",
    });
    expect(identity.uploadAvatar).not.toHaveBeenCalled();
    // The deactivation's own cleanup still ran after the lock.
    expect(identity.removeAvatar).toHaveBeenCalledWith("org-1", "e1");
  });
});
