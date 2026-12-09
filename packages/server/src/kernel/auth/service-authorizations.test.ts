import { beforeEach, describe, expect, it, vi } from "vitest";
import { cachedProjectRoles, clearProjectRolesCache } from "./service-authorizations";

const rows = [{ user: { id: "sa-1" }, roles: [{ key: "editor" }, { key: " viewer " }] }];

beforeEach(() => {
  clearProjectRolesCache();
});

describe("cachedProjectRoles", () => {
  it("lists once and serves the next call from cache", async () => {
    const list = vi.fn(async () => rows);
    const now = () => 1_000;

    expect(await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", now)).toEqual([
      "editor",
      "viewer",
    ]);
    expect(await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", now)).toEqual([
      "editor",
      "viewer",
    ]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("refreshes after the TTL", async () => {
    const list = vi.fn(async () => rows);
    let at = 1_000;

    await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", () => at);
    at += 30_001;
    await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", () => at);

    expect(list).toHaveBeenCalledTimes(2);
  });

  it("keys by org, project and user", async () => {
    const list = vi.fn(async () => rows);
    const now = () => 1_000;

    await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", now);
    await cachedProjectRoles(list, "org-2", "proj-1", "sa-1", now);
    await cachedProjectRoles(list, "org-1", "proj-2", "sa-1", now);
    await cachedProjectRoles(list, "org-1", "proj-1", "sa-2", now);

    expect(list).toHaveBeenCalledTimes(4);
  });

  it("does not cache an error", async () => {
    const failing = vi.fn(async () => {
      throw new Error("zitadel unavailable");
    });
    const succeeding = vi.fn(async () => rows);

    await expect(cachedProjectRoles(failing, "org-1", "proj-1", "sa-1")).rejects.toThrow(
      /unavailable/,
    );
    expect(await cachedProjectRoles(succeeding, "org-1", "proj-1", "sa-1")).toEqual([
      "editor",
      "viewer",
    ]);
  });

  it("returns an empty list for a user with no roles, and caches that", async () => {
    const list = vi.fn(async () => []);

    expect(await cachedProjectRoles(list, "org-1", "proj-1", "nobody")).toEqual([]);
    expect(await cachedProjectRoles(list, "org-1", "proj-1", "nobody")).toEqual([]);
    expect(list).toHaveBeenCalledTimes(1);
  });
});
