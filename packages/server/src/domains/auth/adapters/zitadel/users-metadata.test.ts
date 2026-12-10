import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The avatar pointer in ZITADEL user metadata (RFC D5).
 *
 * The endpoints are the three verified against the running instance (ADMIN-ACCESS Ã‚Â§5.4): set `POST Ã¢â‚¬Â¦/metadata`, search
 * `POST Ã¢â‚¬Â¦/metadata/search` with a key filter, delete `DELETE Ã¢â‚¬Â¦/metadata?keys=`. The adapter is the seam that turns those
 * into `avatarKey` + `avatarVersion`; these tests pin the request shapes, the base64 encoding, and the two rules the
 * rest of the domain relies on: a 404 is "no avatar", every other failure propagates.
 */
const v2Request = vi.fn();
const v2RequestAllowingNotFound = vi.fn();

vi.mock("../../../../kernel/auth/zitadel/management", async () => {
  const actual = await vi.importActual<typeof import("../../../../kernel/auth/zitadel/management")>(
    "../../../../kernel/auth/zitadel/management",
  );
  return {
    ...actual,
    v2Request: (...args: unknown[]) => v2Request(...args),
    v2RequestAllowingNotFound: (...args: unknown[]) => v2RequestAllowingNotFound(...args),
  };
});

const {
  AVATAR_KEY_METADATA,
  AVATAR_VERSION_METADATA,
  clearUserAvatar,
  readUserAvatar,
  writeUserAvatar,
} = await import("./users");

function base64(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

beforeEach(() => {
  v2Request.mockReset().mockResolvedValue({});
  v2RequestAllowingNotFound.mockReset().mockResolvedValue(null);
});

describe("readUserAvatar", () => {
  it("searches both metadata keys with the verified key filter and decodes the pointer", async () => {
    v2RequestAllowingNotFound
      .mockResolvedValueOnce({
        result: [{ key: AVATAR_KEY_METADATA, value: base64("avatars/v1/org-1/user-1/v1") }],
      })
      .mockResolvedValueOnce({ result: [{ key: AVATAR_VERSION_METADATA, value: base64("v1") }] });

    await expect(readUserAvatar("org-1", "user-1")).resolves.toEqual({
      key: "avatars/v1/org-1/user-1/v1",
      version: "v1",
    });

    expect(v2RequestAllowingNotFound).toHaveBeenNthCalledWith(
      1,
      "org-1",
      "POST",
      "/users/user-1/metadata/search",
      {
        filters: [{ keyFilter: { key: AVATAR_KEY_METADATA, method: "TEXT_FILTER_METHOD_EQUALS" } }],
      },
    );
    expect(v2RequestAllowingNotFound).toHaveBeenNthCalledWith(
      2,
      "org-1",
      "POST",
      "/users/user-1/metadata/search",
      {
        filters: [
          { keyFilter: { key: AVATAR_VERSION_METADATA, method: "TEXT_FILTER_METHOD_EQUALS" } },
        ],
      },
    );
  });

  it("accepts the metadata array spelling the other ZITADEL build returns", async () => {
    v2RequestAllowingNotFound
      .mockResolvedValueOnce({ metadata: [{ key: AVATAR_KEY_METADATA, value: base64("k") }] })
      .mockResolvedValueOnce({ metadata: [{ key: AVATAR_VERSION_METADATA, value: base64("v") }] });

    await expect(readUserAvatar("org-1", "user-1")).resolves.toEqual({ key: "k", version: "v" });
  });

  it("answers null when the user has no avatar Ã¢â‚¬â€� a 404 from the IdP is not an error", async () => {
    v2RequestAllowingNotFound.mockResolvedValue(null);

    await expect(readUserAvatar("org-1", "user-1")).resolves.toBeNull();
  });

  it("answers null when only one half of the pointer exists, rather than inventing a key", async () => {
    v2RequestAllowingNotFound
      .mockResolvedValueOnce({ result: [{ key: AVATAR_KEY_METADATA, value: base64("k") }] })
      .mockResolvedValueOnce({ result: [] });

    await expect(readUserAvatar("org-1", "user-1")).resolves.toBeNull();
  });

  it("propagates a metadata failure instead of reporting 'no avatar'", async () => {
    v2RequestAllowingNotFound.mockRejectedValue(new Error("ZITADEL 500"));

    await expect(readUserAvatar("org-1", "user-1")).rejects.toThrow("ZITADEL 500");
  });

  it("encodes the user id in the path", async () => {
    v2RequestAllowingNotFound.mockResolvedValue(null);

    await readUserAvatar("org-1", "user 1/../admin");

    for (const call of v2RequestAllowingNotFound.mock.calls) {
      expect(call[2]).toBe("/users/user%201%2F..%2Fadmin/metadata/search");
    }
  });
});

describe("writeUserAvatar", () => {
  it("sets both keys in one call, base64 values and no URL or bytes", async () => {
    await writeUserAvatar("org-1", "user-1", {
      key: "avatars/v1/org-1/user-1/v1",
      version: "v1",
    });

    expect(v2Request).toHaveBeenCalledWith("org-1", "POST", "/users/user-1/metadata", {
      metadata: [
        { key: AVATAR_KEY_METADATA, value: base64("avatars/v1/org-1/user-1/v1") },
        { key: AVATAR_VERSION_METADATA, value: base64("v1") },
      ],
    });
    const body = v2Request.mock.calls[0]?.[3] as { metadata: { value: string }[] };
    for (const entry of body.metadata) {
      // A pointer, never a capability: no scheme, no signature.
      expect(Buffer.from(entry.value, "base64").toString("utf8")).not.toContain("http");
    }
  });
});

describe("clearUserAvatar", () => {
  it("deletes both keys with the verified query form", async () => {
    await clearUserAvatar("org-1", "user-1");

    expect(v2Request).toHaveBeenNthCalledWith(
      1,
      "org-1",
      "DELETE",
      `/users/user-1/metadata?keys=${AVATAR_KEY_METADATA}`,
    );
    expect(v2Request).toHaveBeenNthCalledWith(
      2,
      "org-1",
      "DELETE",
      `/users/user-1/metadata?keys=${AVATAR_VERSION_METADATA}`,
    );
  });
});
