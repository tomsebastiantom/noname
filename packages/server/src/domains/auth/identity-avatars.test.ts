import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../kernel/errors/domain-error";

/**
 * Avatar orchestration in the identity service (L60).
 *
 * The service is the one place the pointer and the bytes are written together, so these tests are about the transaction
 * and its failure modes rather than about HTTP: re-encode before storage, point only after the bytes exist, delete the
 * old version on replace, clean up the new object when the pointer write fails, clear the pointer before deleting bytes,
 * and read the tenant policy fresh.
 */
const readUserAvatar = vi.fn();
const writeUserAvatar = vi.fn();
const clearUserAvatar = vi.fn();
const teamRoleAssignments = vi.fn();

vi.mock("./adapters/zitadel/users", async () => {
  const actual = await vi.importActual<typeof import("./adapters/zitadel/users")>(
    "./adapters/zitadel/users",
  );
  return {
    ...actual,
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
    teamRoleAssignments: (...args: unknown[]) => teamRoleAssignments(...args),
  };
});

vi.mock("../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectId: () => "proj-1",
  zitadelProjectIdOrNull: () => "proj-1",
}));

const { createIdentityService } = await import("./identity-service");

interface CallLog {
  calls: string[];
}

function setup(options: { auth?: Record<string, unknown>; tenantSettings?: unknown } = {}) {
  const log: CallLog = { calls: [] };
  const storage = {
    put: vi.fn(async () => {
      log.calls.push("storage.put");
      return { key: "avatars/v1/org-1/user-1/new", version: "new" };
    }),
    get: vi.fn(async () => null),
    delete: vi.fn(async (key: string) => {
      log.calls.push(`storage.delete:${key}`);
    }),
    deleteAllForUser: vi.fn(async () => {
      log.calls.push("storage.deleteAllForUser");
    }),
  };
  const tenantSettings = options.tenantSettings ?? {
    get: vi.fn(async () => ({ auth: options.auth ?? {} })),
    getFresh: vi.fn(async () => ({ auth: options.auth ?? {} })),
    upsert: vi.fn(),
    resolveStoreSlug: vi.fn(),
  };
  const identity = createIdentityService({
    tenantSettings: tenantSettings as never,
    assets: {} as never,
    content: { findByType: vi.fn() },
    avatarStorage: storage,
  });
  return { identity, storage, log, tenantSettings };
}

async function png(width = 64, height = 64): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 10, b: 10 } },
  })
    .png()
    .toBuffer();
}

beforeEach(() => {
  readUserAvatar.mockReset().mockResolvedValue(null);
  writeUserAvatar.mockReset().mockResolvedValue(undefined);
  clearUserAvatar.mockReset().mockResolvedValue(undefined);
  teamRoleAssignments.mockReset().mockResolvedValue(new Map());
});

describe("uploadAvatar", () => {
  it("stores re-encoded bytes and then points the metadata at them", async () => {
    const { identity, storage, log } = setup();

    const stored = await identity.uploadAvatar("org-1", "user-1", {
      bytes: await png(),
      declaredMime: "image/png",
    });

    expect(stored).toEqual({ key: "avatars/v1/org-1/user-1/new", version: "new" });
    // The bytes that reached storage are the WebP the module produced, not the PNG the caller sent.
    const written = storage.put.mock.calls[0]?.[0] as { bytes: Buffer; contentType: string };
    expect(written.contentType).toBe("image/webp");
    expect(written.bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
    // Pointer after bytes, and no deletion when there was no previous avatar.
    expect(log.calls).toEqual(["storage.put"]);
    expect(writeUserAvatar).toHaveBeenCalledWith("org-1", "user-1", {
      key: "avatars/v1/org-1/user-1/new",
      version: "new",
    });
  });

  it("replacing an avatar deletes the previous version after the pointer moves", async () => {
    readUserAvatar.mockResolvedValue({ key: "avatars/v1/org-1/user-1/old", version: "old" });
    const { identity, log } = setup();

    await identity.uploadAvatar("org-1", "user-1", {
      bytes: await png(),
      declaredMime: "image/png",
    });

    expect(log.calls).toEqual(["storage.put", "storage.delete:avatars/v1/org-1/user-1/old"]);
    expect(writeUserAvatar).toHaveBeenCalledTimes(1);
  });

  it("removes the new object when the pointer cannot be written, and keeps the old pointer", async () => {
    readUserAvatar.mockResolvedValue({ key: "avatars/v1/org-1/user-1/old", version: "old" });
    writeUserAvatar.mockRejectedValue(new Error("ZITADEL metadata write failed"));
    const { identity, storage, log } = setup();

    await expect(
      identity.uploadAvatar("org-1", "user-1", {
        bytes: await png(),
        declaredMime: "image/png",
      }),
    ).rejects.toThrow("ZITADEL metadata write failed");

    expect(storage.delete).toHaveBeenCalledWith("avatars/v1/org-1/user-1/new");
    // The old avatar is untouched: the replace never happened.
    expect(log.calls).not.toContain("storage.delete:avatars/v1/org-1/user-1/old");
  });

  it("does not fail the upload when the old version cannot be deleted", async () => {
    readUserAvatar.mockResolvedValue({ key: "avatars/v1/org-1/user-1/old", version: "old" });
    const { identity, storage } = setup();
    storage.delete.mockRejectedValue(new Error("S3 delete failed"));

    await expect(
      identity.uploadAvatar("org-1", "user-1", {
        bytes: await png(),
        declaredMime: "image/png",
      }),
    ).resolves.toEqual({ key: "avatars/v1/org-1/user-1/new", version: "new" });
  });

  it("refuses an SVG before it reaches storage", async () => {
    const { identity, storage } = setup();

    await expect(
      identity.uploadAvatar("org-1", "user-1", {
        bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        declaredMime: "image/svg+xml",
      }),
    ).rejects.toMatchObject({ code: "AVATAR_UNSUPPORTED_TYPE", httpStatus: 415 });
    await expect(
      identity.uploadAvatar("org-1", "user-1", {
        bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        declaredMime: "image/svg+xml",
      }),
    ).rejects.toBeInstanceOf(DomainError);

    expect(storage.put).not.toHaveBeenCalled();
    expect(writeUserAvatar).not.toHaveBeenCalled();
  });
});

describe("removeAvatar", () => {
  it("clears the pointer before deleting every version and reports what was removed", async () => {
    readUserAvatar.mockResolvedValue({ key: "avatars/v1/org-1/user-1/old", version: "old" });
    const { identity, log } = setup();

    await expect(identity.removeAvatar("org-1", "user-1")).resolves.toEqual({
      key: "avatars/v1/org-1/user-1/old",
      version: "old",
    });

    expect(clearUserAvatar).toHaveBeenCalledWith("org-1", "user-1");
    // Pointer first: clearing it stops delivery even if the byte sweep fails.
    expect(log.calls).toEqual(["storage.deleteAllForUser"]);
  });

  it("still sweeps stored versions when there is no pointer (an orphan from a failed replace)", async () => {
    const { identity, storage } = setup();

    await expect(identity.removeAvatar("org-1", "user-1")).resolves.toBeNull();

    expect(clearUserAvatar).not.toHaveBeenCalled();
    expect(storage.deleteAllForUser).toHaveBeenCalledWith("org-1", "user-1");
  });

  it("propagates a metadata failure rather than claiming the avatar was removed", async () => {
    readUserAvatar.mockResolvedValue({ key: "k", version: "v" });
    clearUserAvatar.mockRejectedValue(new Error("ZITADEL down"));
    const { identity, storage } = setup();

    await expect(identity.removeAvatar("org-1", "user-1")).rejects.toThrow("ZITADEL down");
    expect(storage.deleteAllForUser).not.toHaveBeenCalled();
  });
});

describe("getAvatarImage", () => {
  it("serves the current pointer's bytes with its version", async () => {
    readUserAvatar.mockResolvedValue({ key: "avatars/v1/org-1/user-1/v1", version: "v1" });
    const { identity, storage } = setup();
    storage.get.mockResolvedValue({ bytes: Buffer.from("webp"), contentType: "image/webp" });

    await expect(identity.getAvatarImage("org-1", "user-1", "v1")).resolves.toEqual({
      bytes: Buffer.from("webp"),
      contentType: "image/webp",
      version: "v1",
    });
  });

  it("refuses a stale version Ã¢â‚¬â€� a cached URL cannot resurrect replaced bytes", async () => {
    readUserAvatar.mockResolvedValue({ key: "avatars/v1/org-1/user-1/v1", version: "v1" });
    const { identity, storage } = setup();

    await expect(identity.getAvatarImage("org-1", "user-1", "v0")).resolves.toBeNull();
    expect(storage.get).not.toHaveBeenCalled();
  });

  it("answers null when the pointer exists but the object is gone", async () => {
    readUserAvatar.mockResolvedValue({ key: "k", version: "v" });
    const { identity } = setup();

    await expect(identity.getAvatarImage("org-1", "user-1")).resolves.toBeNull();
  });

  it("answers null when there is no pointer", async () => {
    const { identity, storage } = setup();

    await expect(identity.getAvatarImage("org-1", "user-1")).resolves.toBeNull();
    expect(storage.get).not.toHaveBeenCalled();
  });
});

describe("getAvatarVisibility", () => {
  it("defaults to team when the tenant has never chosen", async () => {
    const { identity } = setup({ auth: {} });
    await expect(identity.getAvatarVisibility("org-1")).resolves.toBe("team");
  });

  it("reads the stored public policy", async () => {
    const { identity } = setup({ auth: { avatarVisibility: "public" } });
    await expect(identity.getAvatarVisibility("org-1")).resolves.toBe("public");
  });

  it("reads past the settings cache so switching back to team is immediate", async () => {
    const get = vi.fn(async () => ({ auth: { avatarVisibility: "public" } }));
    const getFresh = vi.fn(async () => ({ auth: { avatarVisibility: "team" } }));
    const { identity } = setup({
      tenantSettings: { get, getFresh, upsert: vi.fn(), resolveStoreSlug: vi.fn() },
    });

    await expect(identity.getAvatarVisibility("org-1")).resolves.toBe("team");
    expect(getFresh).toHaveBeenCalledWith("org-1");
    expect(get).not.toHaveBeenCalled();
  });
});

describe("getTeamUserRole", () => {
  it("answers the project role the roster rule assigns, or null", async () => {
    teamRoleAssignments.mockResolvedValue(new Map([["user-1", "editor"]]));
    const { identity } = setup();

    await expect(identity.getTeamUserRole("org-1", "user-1")).resolves.toBe("editor");
    await expect(identity.getTeamUserRole("org-1", "user-2")).resolves.toBeNull();
    expect(teamRoleAssignments).toHaveBeenCalledWith("org-1", "proj-1");
  });
});
