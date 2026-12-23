import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createUserIdentityResolver,
  resetUserIdentityCacheForTests,
  type UserDirectory,
} from "./user-identity";

beforeEach(() => {
  resetUserIdentityCacheForTests();
});

function directory(overrides: Partial<UserDirectory> = {}): UserDirectory {
  return {
    findById: vi.fn(async () => ({
      userId: "u1",
      email: "editor@zitadel.localhost",
      displayName: "Editor",
    })),
    findIdByEmail: vi.fn(async () => "u1"),
    ...overrides,
  };
}

describe("user identity resolver", () => {
  it("resolves a user once and serves repeats from the cache", async () => {
    const dir = directory();
    const resolver = createUserIdentityResolver(dir);

    const first = await resolver.resolve("org-1", "u1");
    const second = await resolver.resolve("org-1", "u1");

    expect(first).toEqual({
      userId: "u1",
      email: "editor@zitadel.localhost",
      displayName: "Editor",
    });
    expect(second).toEqual(first);
    // One ZITADEL call for a list of a hundred rows that mention the same user.
    expect(dir.findById).toHaveBeenCalledTimes(1);
  });

  it("falls back to no identity (the numeric id) when ZITADEL fails, suppressing repeats for a few seconds", async () => {
    const dir = directory({
      findById: vi.fn(async () => {
        throw new Error("ZITADEL v2 /users/u1 → 503");
      }),
    });
    const resolver = createUserIdentityResolver(dir);

    await expect(resolver.resolve("org-1", "u1")).resolves.toBeNull();
    await expect(resolver.resolve("org-1", "u1")).resolves.toBeNull();
    expect(dir.findById).toHaveBeenCalledTimes(1);
  });

  it("resolves many users with one deduplicated pass", async () => {
    const dir = directory();
    const resolver = createUserIdentityResolver(dir);

    const resolved = await resolver.resolveMany("org-1", ["u1", "u1", "", "u2"]);

    expect(Object.keys(resolved).sort()).toEqual(["u1", "u2"]);
    expect(dir.findById).toHaveBeenCalledTimes(2);
  });

  it("resolves an email to an id, and answers null instead of throwing when the lookup fails", async () => {
    const failing = directory({
      findIdByEmail: vi.fn(async () => {
        throw new Error("down");
      }),
    });

    await expect(
      createUserIdentityResolver(directory()).findIdByEmail("org-1", "editor@zitadel.localhost"),
    ).resolves.toBe("u1");
    await expect(
      createUserIdentityResolver(failing).findIdByEmail("org-1", "editor@zitadel.localhost"),
    ).resolves.toBeNull();
  });
});
