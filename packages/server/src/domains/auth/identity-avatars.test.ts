import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../kernel/errors/domain-error";

/**
 * Avatar orchestration in the identity service (L60, re-pointed at the local projection by H1).
 *
 * The service is the one place the pointer and the bytes are written together, so these tests are about the transaction
 * and its failure modes rather than about HTTP: re-encode before storage, point the local row only after the bytes
 * exist, delete the old version on replace, clean up the new object when the pointer write fails, clear the pointer
 * before deleting bytes, write ZITADEL metadata best-effort, bind a pointer key to its owner, and read the tenant
 * policy fresh.
 */
const writeUserAvatar = vi.fn();
const clearUserAvatar = vi.fn();
const teamRoleAssignments = vi.fn();
const noteSwallowed = vi.fn();

vi.mock("./adapters/zitadel/users", async () => {
  const actual = await vi.importActual<typeof import("./adapters/zitadel/users")>(
    "./adapters/zitadel/users",
  );
  return {
    ...actual,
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

vi.mock("../../platform/swallowed", () => ({
  noteSwallowed: (...args: unknown[]) => noteSwallowed(...args),
}));

const { createIdentityService } = await import("./identity-service");

interface CallLog {
  calls: string[];
}

const CURRENT_KEY = "avatars/v1/org-1/user-1/new";

function pointerStore(
  log: CallLog,
  options: { current?: { key: string; version: string } | null; upsertFails?: boolean } = {},
) {
  let current = options.current ?? null;
  return {
    get: vi.fn(async () => current),
    upsert: vi.fn(
      async (_orgId: string, _userId: string, pointer: { key: string; version: string }) => {
        log.calls.push(`pointer.upsert:${pointer.version}`);
        if (options.upsertFails) throw new Error("pointer write failed");
        current = pointer;
      },
    ),
    insertIfAbsent: vi.fn(
      async (_orgId: string, _userId: string, pointer: { key: string; version: string }) => {
        if (current) return false;
        current = pointer;
        return true;
      },
    ),
    delete: vi.fn(async () => {
      log.calls.push("pointer.delete");
      current = null;
    }),
    deleteByUser: vi.fn(async () => {
      log.calls.push("pointer.deleteByUser");
      current = null;
    }),
    current: () => current,
  };
}

function setup(
  options: {
    auth?: Record<string, unknown>;
    tenantSettings?: unknown;
    pointers?: { current?: { key: string; version: string } | null; upsertFails?: boolean };
  } = {},
) {
  const log: CallLog = { calls: [] };
  const storage = {
    put: vi.fn(async () => {
      log.calls.push("storage.put");
      return { key: CURRENT_KEY, version: "new" };
    }),
    get: vi.fn(async () => null),
    delete: vi.fn(async (key: string) => {
      log.calls.push(`storage.delete:${key}`);
    }),
    deleteAllForUser: vi.fn(async () => {
      log.calls.push("storage.deleteAllForUser");
    }),
  };
  const pointers = pointerStore(log, options.pointers);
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
    avatarPointers: pointers,
    avatarStorage: storage,
  });
  return { identity, storage, pointers, log, tenantSettings };
}

async function png(width = 64, height = 64): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 10, b: 10 } },
  })
    .png()
    .toBuffer();
}

beforeEach(() => {
  writeUserAvatar.mockReset().mockResolvedValue(undefined);
  clearUserAvatar.mockReset().mockResolvedValue(undefined);
  teamRoleAssignments.mockReset().mockResolvedValue(new Map());
  noteSwallowed.mockReset();
});

const OLD = { key: "avatars/v1/org-1/user-1/old", version: "old" };

describe("uploadAvatar", () => {
  it("returns the stored pointer and previous pointer, leaving the mirror and delete to finalize", async () => {
    const { identity, storage, pointers, log } = setup();

    const result = await identity.uploadAvatar("org-1", "user-1", {
      bytes: await png(),
      declaredMime: "image/png",
    });

    expect(result).toEqual({ stored: { key: CURRENT_KEY, version: "new" }, previous: null });
    // The bytes that reached storage are the WebP the module produced, not the PNG the caller sent.
    const written = storage.put.mock.calls[0]?.[0] as { bytes: Buffer; contentType: string };
    expect(written.contentType).toBe("image/webp");
    expect(written.bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
    // Bytes → local pointer only; the post-commit mirror/delete have not run yet.
    expect(log.calls).toEqual(["storage.put", "pointer.upsert:new"]);
    expect(pointers.upsert).toHaveBeenCalledWith("org-1", "user-1", {
      key: CURRENT_KEY,
      version: "new",
    });
    expect(writeUserAvatar).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();

    await identity.finalizeAvatarUpload("org-1", "user-1", result.stored, result.previous);
    expect(writeUserAvatar).toHaveBeenCalledWith("org-1", "user-1", {
      key: CURRENT_KEY,
      version: "new",
    });
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("finalizing a replace deletes the previous version after the pointer commit", async () => {
    const { identity, pointers, storage, log } = setup({ pointers: { current: OLD } });

    const result = await identity.uploadAvatar("org-1", "user-1", {
      bytes: await png(),
      declaredMime: "image/png",
    });

    expect(result).toEqual({ stored: { key: CURRENT_KEY, version: "new" }, previous: OLD });
    expect(log.calls).toEqual(["storage.put", "pointer.upsert:new"]);
    expect(pointers.current()).toEqual({ key: CURRENT_KEY, version: "new" });

    await identity.finalizeAvatarUpload("org-1", "user-1", result.stored, result.previous);
    expect(storage.delete).toHaveBeenCalledWith(OLD.key);
    expect(writeUserAvatar).toHaveBeenCalledTimes(1);
  });

  it("refuses to delete a corrupt previous key on finalize, and records it", async () => {
    const corrupt = { key: "avatars/v1/org-1/user-2/old", version: "old" };
    const { identity, storage } = setup({ pointers: { current: corrupt } });

    const result = await identity.uploadAvatar("org-1", "user-1", {
      bytes: await png(),
      declaredMime: "image/png",
    });

    await identity.finalizeAvatarUpload("org-1", "user-1", result.stored, result.previous);

    // The new pointer moved and the new object exists; the old row's key was never passed to storage.
    expect(storage.delete).not.toHaveBeenCalled();
    expect(noteSwallowed).toHaveBeenCalledWith("auth.avatar-pointer-mismatch", {
      orgId: "org-1",
      userId: "user-1",
      version: "old",
    });
  });

  it("uses the lock's transaction-bound store for both the replace read and the pointer write (H1 round 3)", async () => {
    const { identity } = setup();
    const tx = {
      get: vi.fn(async () => OLD),
      upsert: vi.fn(async () => undefined),
      insertIfAbsent: vi.fn(async () => true),
      delete: vi.fn(async () => undefined),
      deleteByUser: vi.fn(async () => undefined),
    };

    await expect(
      identity.uploadAvatar(
        "org-1",
        "user-1",
        { bytes: await png(), declaredMime: "image/png" },
        { pointers: tx },
      ),
    ).resolves.toEqual({ stored: { key: CURRENT_KEY, version: "new" }, previous: OLD });

    // One connection: the replace read and the upsert both ran through the store the lock handed in.
    expect(tx.get).toHaveBeenCalledWith("org-1", "user-1");
    expect(tx.upsert).toHaveBeenCalledWith("org-1", "user-1", {
      key: CURRENT_KEY,
      version: "new",
    });
  });

  it("removes the new object when the local pointer cannot be written, and keeps the old pointer", async () => {
    const { identity, pointers, storage, log } = setup({
      pointers: { current: OLD, upsertFails: true },
    });

    await expect(
      identity.uploadAvatar("org-1", "user-1", {
        bytes: await png(),
        declaredMime: "image/png",
      }),
    ).rejects.toThrow("pointer write failed");

    expect(storage.delete).toHaveBeenCalledWith(CURRENT_KEY);
    // The old avatar is untouched: the replace never happened.
    expect(log.calls).not.toContain("storage.delete:avatars/v1/org-1/user-1/old");
    expect(pointers.current()).toEqual(OLD);
  });

  it("does not fail finalize when the ZITADEL metadata mirror cannot be written", async () => {
    writeUserAvatar.mockRejectedValueOnce(new Error("ZITADEL metadata write failed"));
    const { identity, log } = setup();

    const result = await identity.uploadAvatar("org-1", "user-1", {
      bytes: await png(),
      declaredMime: "image/png",
    });
    await expect(
      identity.finalizeAvatarUpload("org-1", "user-1", result.stored, result.previous),
    ).resolves.toBeUndefined();

    // The local pointer — the delivery authority — is committed, so the user action succeeds; the mirror failure is
    // recorded for an operator.
    expect(log.calls).toEqual(["storage.put", "pointer.upsert:new"]);
    expect(noteSwallowed).toHaveBeenCalledWith(
      "auth.avatar-metadata-write-through",
      expect.any(Error),
    );
  });

  it("does not fail finalize when the old version cannot be deleted", async () => {
    const { identity, storage } = setup({ pointers: { current: OLD } });
    storage.delete.mockRejectedValue(new Error("S3 delete failed"));

    const result = await identity.uploadAvatar("org-1", "user-1", {
      bytes: await png(),
      declaredMime: "image/png",
    });
    await expect(
      identity.finalizeAvatarUpload("org-1", "user-1", result.stored, result.previous),
    ).resolves.toBeUndefined();
    expect(noteSwallowed).toHaveBeenCalledWith("auth.avatar-replace-delete", expect.any(Error));
  });

  it("discards an uncommitted new object without touching the old one", async () => {
    const { identity, storage } = setup({ pointers: { current: OLD } });

    await identity.discardAvatarUpload({ key: CURRENT_KEY, version: "new" });

    expect(storage.delete).toHaveBeenCalledWith(CURRENT_KEY);
    expect(storage.delete).not.toHaveBeenCalledWith(OLD.key);
    expect(writeUserAvatar).not.toHaveBeenCalled();
  });

  it("refuses an SVG before it reaches storage", async () => {
    const { identity, storage, pointers } = setup();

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
    expect(pointers.upsert).not.toHaveBeenCalled();
    expect(writeUserAvatar).not.toHaveBeenCalled();
  });
});

describe("removeAvatar", () => {
  it("clears the local pointer before deleting every version and reports what was removed", async () => {
    const { identity, pointers, log } = setup({ pointers: { current: OLD } });

    await expect(identity.removeAvatar("org-1", "user-1")).resolves.toEqual(OLD);

    expect(pointers.delete).toHaveBeenCalledWith("org-1", "user-1");
    // Pointer first, then the validated direct delete and the sweep: clearing the row stops delivery even if the
    // object deletion fails.
    expect(log.calls).toEqual([
      "pointer.delete",
      "storage.delete:avatars/v1/org-1/user-1/old",
      "storage.deleteAllForUser",
    ]);
    expect(clearUserAvatar).toHaveBeenCalledWith("org-1", "user-1");
  });

  it("still sweeps stored versions when there is no pointer (an orphan from a failed replace)", async () => {
    const { identity, storage, pointers } = setup();

    await expect(identity.removeAvatar("org-1", "user-1")).resolves.toBeNull();

    expect(pointers.delete).not.toHaveBeenCalled();
    // No local row means no delivery to stop; the metadata mirror is not touched for a no-op.
    expect(clearUserAvatar).not.toHaveBeenCalled();
    expect(storage.deleteAllForUser).toHaveBeenCalledWith("org-1", "user-1");
  });

  it("propagates a local pointer failure rather than claiming the avatar was removed", async () => {
    const { identity, pointers, storage } = setup({ pointers: { current: OLD } });
    pointers.delete.mockRejectedValueOnce(new Error("database down"));

    await expect(identity.removeAvatar("org-1", "user-1")).rejects.toThrow("database down");
    expect(storage.deleteAllForUser).not.toHaveBeenCalled();
  });

  it("still sweeps when the ZITADEL metadata mirror cannot be cleared", async () => {
    clearUserAvatar.mockRejectedValueOnce(new Error("ZITADEL down"));
    const { identity, log } = setup({ pointers: { current: OLD } });

    await expect(identity.removeAvatar("org-1", "user-1")).resolves.toEqual(OLD);

    expect(log.calls).toEqual([
      "pointer.delete",
      "storage.delete:avatars/v1/org-1/user-1/old",
      "storage.deleteAllForUser",
    ]);
    expect(noteSwallowed).toHaveBeenCalledWith("auth.avatar-metadata-clear", expect.any(Error));
  });

  it("never deletes a corrupt key; it records the mismatch and still sweeps the user prefix", async () => {
    const { identity, storage, pointers } = setup({
      pointers: { current: { key: "avatars/v1/org-1/user-2/old", version: "old" } },
    });

    await expect(identity.removeAvatar("org-1", "user-1")).resolves.toEqual({
      key: "avatars/v1/org-1/user-2/old",
      version: "old",
    });

    expect(pointers.delete).toHaveBeenCalledWith("org-1", "user-1");
    expect(storage.delete).not.toHaveBeenCalled();
    expect(storage.deleteAllForUser).toHaveBeenCalledWith("org-1", "user-1");
    expect(noteSwallowed).toHaveBeenCalledWith("auth.avatar-pointer-mismatch", {
      orgId: "org-1",
      userId: "user-1",
      version: "old",
    });
  });

  it("treats a malformed version as a recorded dangling pointer, not a bad request", async () => {
    const { identity, storage } = setup({
      pointers: { current: { key: "avatars/v1/org-1/user-1/bad", version: "bad/version" } },
    });

    await expect(identity.removeAvatar("org-1", "user-1")).resolves.toEqual({
      key: "avatars/v1/org-1/user-1/bad",
      version: "bad/version",
    });

    expect(storage.delete).not.toHaveBeenCalled();
    expect(noteSwallowed).toHaveBeenCalledWith(
      "auth.avatar-pointer-version",
      expect.objectContaining({ orgId: "org-1", userId: "user-1", version: "bad/version" }),
    );
  });
});

describe("getAvatarImage", () => {
  it("serves the current pointer's bytes with its version", async () => {
    const { identity, storage } = setup({
      pointers: { current: { key: CURRENT_KEY, version: "new" } },
    });
    storage.get.mockResolvedValue({ bytes: Buffer.from("webp"), contentType: "image/webp" });

    await expect(identity.getAvatarImage("org-1", "user-1", "new")).resolves.toEqual({
      bytes: Buffer.from("webp"),
      contentType: "image/webp",
      version: "new",
    });
  });

  it("refuses a stale version, so a cached URL cannot resurrect replaced bytes", async () => {
    const { identity, storage } = setup({
      pointers: { current: { key: CURRENT_KEY, version: "new" } },
    });

    await expect(identity.getAvatarImage("org-1", "user-1", "old")).resolves.toBeNull();
    expect(storage.get).not.toHaveBeenCalled();
  });

  it("refuses a pointer whose key does not name this org, user and version", async () => {
    const { identity, storage } = setup({
      pointers: {
        // Another person's object, injected into this user's row by an operator or a migration.
        current: { key: "avatars/v1/org-1/user-2/new", version: "new" },
      },
    });

    await expect(identity.getAvatarImage("org-1", "user-1")).resolves.toBeNull();
    // The key is never used to read storage, and the miss is recorded rather than silent.
    expect(storage.get).not.toHaveBeenCalled();
    expect(noteSwallowed).toHaveBeenCalledWith("auth.avatar-pointer-mismatch", {
      orgId: "org-1",
      userId: "user-1",
      version: "new",
    });
  });

  it("answers 404-shaped null for a malformed version instead of throwing a 400", async () => {
    const { identity, storage } = setup({
      pointers: { current: { key: "avatars/v1/org-1/user-1/bad", version: "bad/version" } },
    });

    // `avatarObjectKey` rejects a non-identifier segment; the read path converts that into a dangling pointer.
    await expect(identity.getAvatarImage("org-1", "user-1")).resolves.toBeNull();
    expect(storage.get).not.toHaveBeenCalled();
    expect(noteSwallowed).toHaveBeenCalledWith(
      "auth.avatar-pointer-version",
      expect.objectContaining({ orgId: "org-1", userId: "user-1", version: "bad/version" }),
    );
  });

  it("answers null and records a dangling pointer when the stored object is gone", async () => {
    const { identity } = setup({ pointers: { current: { key: CURRENT_KEY, version: "new" } } });

    await expect(identity.getAvatarImage("org-1", "user-1")).resolves.toBeNull();
    expect(noteSwallowed).toHaveBeenCalledWith("auth.avatar-object-missing", {
      orgId: "org-1",
      userId: "user-1",
      version: "new",
    });
  });

  it("answers null when there is no pointer", async () => {
    const { identity, storage, pointers } = setup();

    await expect(identity.getAvatarImage("org-1", "user-1")).resolves.toBeNull();
    expect(pointers.get).toHaveBeenCalledWith("org-1", "user-1");
    expect(storage.get).not.toHaveBeenCalled();
  });
});

describe("getAvatar", () => {
  it("reads the local projection, not ZITADEL metadata", async () => {
    const { identity } = setup({ pointers: { current: { key: CURRENT_KEY, version: "new" } } });

    await expect(identity.getAvatar("org-1", "user-1")).resolves.toEqual({
      key: CURRENT_KEY,
      version: "new",
    });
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
