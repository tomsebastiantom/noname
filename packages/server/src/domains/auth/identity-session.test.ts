import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Identity-service behaviour for L57: what `/session` resolves as the caller's own identity, and the five lifecycle
 * capabilities the identity port gained.
 *
 * The identity read is the ZITADEL v2 `GET /users/{id}` already used by analytics (`kernel/auth/zitadel/users.ts`);
 * token claims are the documented fallback and are never read from a request. The lifecycle methods delegate; the one
 * piece of policy here is that removing staff roles clears the project grant instead of deleting the account.
 */
const findZitadelUserById = vi.fn();
const userHasTotpFactor = vi.fn();
const deactivateUser = vi.fn();
const reactivateUser = vi.fn();
const unlockUser = vi.fn();
const removeTotpFactor = vi.fn();
const updateUserDisplayName = vi.fn();
const upsertUserProjectRoles = vi.fn();
const readUserAvatar = vi.fn();
const writeUserAvatar = vi.fn();
const clearUserAvatar = vi.fn();

vi.mock("../../kernel/auth/zitadel/users", async () => {
  const actual = await vi.importActual<typeof import("../../kernel/auth/zitadel/users")>(
    "../../kernel/auth/zitadel/users",
  );
  return { ...actual, findZitadelUserById: (...args: unknown[]) => findZitadelUserById(...args) };
});

vi.mock("./adapters/zitadel/mfa", async () => {
  const actual =
    await vi.importActual<typeof import("./adapters/zitadel/mfa")>("./adapters/zitadel/mfa");
  return { ...actual, userHasTotpFactor: (...args: unknown[]) => userHasTotpFactor(...args) };
});

vi.mock("./adapters/zitadel/users", async () => {
  const actual = await vi.importActual<typeof import("./adapters/zitadel/users")>(
    "./adapters/zitadel/users",
  );
  return {
    ...actual,
    deactivateUser: (...args: unknown[]) => deactivateUser(...args),
    reactivateUser: (...args: unknown[]) => reactivateUser(...args),
    unlockUser: (...args: unknown[]) => unlockUser(...args),
    removeTotpFactor: (...args: unknown[]) => removeTotpFactor(...args),
    updateUserDisplayName: (...args: unknown[]) => updateUserDisplayName(...args),
    // The avatar pointer is ZITADEL metadata: mocked at the adapter boundary so these tests exercise the service's
    // rules (null for none, propagate a failure) without an IdP.
    readUserAvatar: (...args: unknown[]) => readUserAvatar(...args),
    writeUserAvatar: (...args: unknown[]) => writeUserAvatar(...args),
    clearUserAvatar: (...args: unknown[]) => clearUserAvatar(...args),
  };
});

vi.mock("../../kernel/auth/zitadel/authorizations", async () => {
  const actual = await vi.importActual<typeof import("../../kernel/auth/zitadel/authorizations")>(
    "../../kernel/auth/zitadel/authorizations",
  );
  return {
    ...actual,
    upsertUserProjectRoles: (...args: unknown[]) => upsertUserProjectRoles(...args),
  };
});

vi.mock("../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectId: () => "proj-l57",
  zitadelProjectIdOrNull: () => "proj-l57",
}));

const { createIdentityService } = await import("./identity-service");

function avatarStorage() {
  return {
    put: vi.fn(async () => ({ key: "avatars/v1/org-1/user-1/stored", version: "stored" })),
    get: vi.fn(async () => null),
    delete: vi.fn(async () => undefined),
    deleteAllForUser: vi.fn(async () => undefined),
  };
}

function avatarPointers() {
  return {
    get: vi.fn(async () => null),
    upsert: vi.fn(async () => undefined),
    insertIfAbsent: vi.fn(async () => true),
    delete: vi.fn(async () => undefined),
    deleteByUser: vi.fn(async () => undefined),
  };
}

function service() {
  return createIdentityService({
    tenantSettings: {
      get: vi.fn(async () => ({
        id: "ts-1",
        orgId: "org-1",
        slug: "yogastore",
        locales: ["en-US"],
        defaultLocale: "en-US",
        seo: {},
        integrations: {},
        auth: {},
      })),
      upsert: vi.fn(),
      resolveStoreSlug: vi.fn(),
    },
    assets: {} as never,
    content: { findByType: vi.fn() },
    avatarPointers: avatarPointers(),
    avatarStorage: avatarStorage(),
  });
}

describe("session identity", () => {
  beforeEach(() => {
    findZitadelUserById.mockReset();
    userHasTotpFactor.mockReset().mockResolvedValue(true);
    readUserAvatar.mockReset().mockResolvedValue(null);
  });

  it("resolves email and display name from the ZITADEL user read", async () => {
    findZitadelUserById.mockResolvedValueOnce({
      userId: "user-1",
      email: "zoe@example.com",
      displayName: "Zoe Z",
    });

    const status = await service().getSessionStatus("org-1", "user-1");

    expect(findZitadelUserById).toHaveBeenCalledWith("org-1", "user-1");
    expect(status).toEqual({
      userId: "user-1",
      requireMfaForAdmin: false,
      mfaEnrolled: true,
      email: "zoe@example.com",
      displayName: "Zoe Z",
      avatarVisibility: "team",
    });
  });

  it("does not read avatar metadata (H1): a profile-photo outage cannot fail the session", async () => {
    findZitadelUserById.mockResolvedValueOnce({ userId: "user-1" });
    readUserAvatar.mockRejectedValueOnce(new Error("ZITADEL metadata unavailable"));

    const status = await service().getSessionStatus("org-1", "user-1");

    // The pointer is not part of this answer anymore, so the failing metadata read is never attempted.
    expect(readUserAvatar).not.toHaveBeenCalled();
    expect(status).not.toHaveProperty("avatarVersion");
  });

  it("prefers the IdP value over a token claim", async () => {
    findZitadelUserById.mockResolvedValueOnce({
      userId: "user-1",
      email: "idp@example.com",
      displayName: "IdP Name",
    });

    const status = await service().getSessionStatus("org-1", "user-1", {
      email: "claim@example.com",
      displayName: "Claim Name",
    });

    expect(status.email).toBe("idp@example.com");
    expect(status.displayName).toBe("IdP Name");
  });

  it("falls back to the verified token claims when the IdP has no value", async () => {
    findZitadelUserById.mockResolvedValueOnce({
      userId: "user-1",
      email: null,
      displayName: null,
    });

    const status = await service().getSessionStatus("org-1", "user-1", {
      email: "claim@example.com",
      displayName: "Claim Name",
    });

    expect(status.email).toBe("claim@example.com");
    expect(status.displayName).toBe("Claim Name");
  });

  it("falls back to claims when the user no longer resolves", async () => {
    findZitadelUserById.mockResolvedValueOnce(null);

    const status = await service().getSessionStatus("org-1", "user-1", {
      email: "claim@example.com",
      displayName: null,
    });

    expect(status.email).toBe("claim@example.com");
    expect(status.displayName).toBeNull();
  });

  it("answers null identity when neither the IdP nor a claim has one", async () => {
    findZitadelUserById.mockResolvedValueOnce(null);

    const status = await service().getSessionStatus("org-1", "user-1");

    expect(status.email).toBeNull();
    expect(status.displayName).toBeNull();
  });

  it("reads the person's state for a self-avatar write (H1 round 2)", async () => {
    findZitadelUserById.mockResolvedValueOnce({
      userId: "user-1",
      state: "USER_STATE_INACTIVE",
    });

    await expect(service().getTeamUserState("org-1", "user-1")).resolves.toEqual({
      resolved: true,
      state: "USER_STATE_INACTIVE",
    });
  });

  it("distinguishes a missing state from an inactive account (H1 round 3)", async () => {
    findZitadelUserById.mockResolvedValueOnce({ userId: "user-1", state: null });

    await expect(service().getTeamUserState("org-1", "user-1")).resolves.toEqual({
      resolved: true,
      state: null,
    });

    findZitadelUserById.mockResolvedValueOnce(null);
    await expect(service().getTeamUserState("org-1", "user-1")).resolves.toEqual({
      resolved: false,
      state: null,
    });
  });

  it("does not swallow an IdP read failure: an outage is not an empty identity", async () => {
    findZitadelUserById.mockRejectedValueOnce(new Error("ZITADEL unreachable"));

    await expect(service().getSessionStatus("org-1", "user-1")).rejects.toThrow(
      "ZITADEL unreachable",
    );
  });
});

describe("lifecycle identity methods", () => {
  beforeEach(() => {
    deactivateUser.mockReset().mockResolvedValue(undefined);
    reactivateUser.mockReset().mockResolvedValue(undefined);
    unlockUser.mockReset().mockResolvedValue(undefined);
    removeTotpFactor.mockReset().mockResolvedValue(true);
    updateUserDisplayName.mockReset().mockResolvedValue(undefined);
    upsertUserProjectRoles.mockReset().mockResolvedValue(undefined);
    userHasTotpFactor.mockReset().mockResolvedValue(true);
  });

  it("deactivates and reactivates through the adapter", async () => {
    const identity = service();
    await identity.deactivateUser("org-1", "user-1");
    await identity.reactivateUser("org-1", "user-1");
    await identity.unlockUser("org-1", "user-1");

    expect(deactivateUser).toHaveBeenCalledWith("org-1", "user-1");
    expect(reactivateUser).toHaveBeenCalledWith("org-1", "user-1");
    expect(unlockUser).toHaveBeenCalledWith("org-1", "user-1");
  });

  it("removes the staff role by clearing the platform project grant, not the account", async () => {
    await service().removeStaffRole("org-1", "user-1");

    // The existing writer replaces the grant with exactly this set, so an empty set revokes every staff role.
    expect(upsertUserProjectRoles).toHaveBeenCalledWith("org-1", "proj-l57", "user-1", []);
  });

  it("removes the TOTP factor without a swallowing presence read", async () => {
    const result = await service().resetMfa("org-1", "user-1");

    expect(removeTotpFactor).toHaveBeenCalledWith("org-1", "user-1");
    // The old path asked `userHasTotpFactor` first, and that helper returns false on ANY error. A broken factors
    // endpoint therefore became `200 {removed:false}` plus an audit row for a reset that never ran. Removal is the
    // asked-for end state; a 404 (already absent) is the only answer normalised to `false`, at the adapter boundary.
    expect(userHasTotpFactor).not.toHaveBeenCalled();
    expect(result).toEqual({ removed: true });
  });

  it("propagates a removal failure instead of reporting a successful no-op", async () => {
    removeTotpFactor.mockRejectedValueOnce(new Error("factors endpoint unavailable"));

    await expect(service().resetMfa("org-1", "user-1")).rejects.toThrow(
      "factors endpoint unavailable",
    );
  });

  it("reports removed:false when the adapter found no factor to remove", async () => {
    removeTotpFactor.mockResolvedValueOnce(false);

    await expect(service().resetMfa("org-1", "user-1")).resolves.toEqual({ removed: false });
  });

  it("updates the display name through the adapter", async () => {
    await service().updateProfile("org-1", "user-1", { displayName: "Ada Lovelace" });

    expect(updateUserDisplayName).toHaveBeenCalledWith("org-1", "user-1", "Ada Lovelace");
  });

  it("updateConfig writes auth without echoing locale fields (never materializes a default)", async () => {
    const upsert = vi.fn(async (_orgId: string, patch: Record<string, unknown>) => patch);
    const identity = createIdentityService({
      tenantSettings: {
        get: vi.fn(async () => ({
          id: "ts-1",
          orgId: "org-1",
          slug: "yogastore",
          locales: [],
          defaultLocale: null,
          seo: {},
          integrations: {},
          auth: {},
        })),
        upsert,
        resolveStoreSlug: vi.fn(),
      } as never,
      assets: {} as never,
      content: { findByType: vi.fn(async () => []) },
      avatarPointers: avatarPointers(),
      avatarStorage: avatarStorage(),
    });

    await identity.updateConfig("org-1", { allowPassword: true });

    expect(upsert).toHaveBeenCalledTimes(1);
    const written = upsert.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(written).toHaveProperty("auth");
    // Locale fields are owned by the locale service; the store preserves omitted fields, so an
    // unrelated auth write cannot persist a synthesized/absent default.
    expect(written).not.toHaveProperty("locales");
    expect(written).not.toHaveProperty("defaultLocale");
    expect(written).not.toHaveProperty("slug");
  });
});
