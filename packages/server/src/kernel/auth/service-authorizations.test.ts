import { beforeEach, describe, expect, it, vi } from "vitest";
import { eventBus } from "../runtime/event-bus";
import {
  cachedProjectRoles,
  clearProjectRolesCache,
  invalidateProjectRoles,
  PROJECT_ROLES_CHANGED_EVENT,
} from "./service-authorizations";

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

  it("refetches immediately after the subject's roles are invalidated", async () => {
    const list = vi.fn(async () => rows);
    const now = () => 1_000;

    await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", now);
    invalidateProjectRoles("org-1", "proj-1", "sa-1");
    await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", now);

    expect(list).toHaveBeenCalledTimes(2);
  });

  it("evicts the entry when the role-change event is dispatched locally", async () => {
    const list = vi.fn(async () => rows);
    const now = () => 1_000;

    await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", now);
    await eventBus.publish(PROJECT_ROLES_CHANGED_EVENT, {
      orgId: "org-1",
      projectId: "proj-1",
      userId: "sa-1",
    });
    await cachedProjectRoles(list, "org-1", "proj-1", "sa-1", now);

    expect(list).toHaveBeenCalledTimes(2);
  });

  it("does not let a read that raced a write re-store the old roles", async () => {
    let release: (value: typeof rows) => void = () => {};
    const slow = new Promise<typeof rows>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => {};
    const startedAt = new Promise<void>((resolve) => {
      started = resolve;
    });
    const list = vi.fn(async () => {
      started();
      return slow;
    });

    const first = cachedProjectRoles(list, "org-1", "proj-1", "sa-1", () => 1_000);
    await startedAt;
    // The provider write lands while the read is still in flight.
    invalidateProjectRoles("org-1", "proj-1", "sa-1");
    release(rows);
    expect(await first).toEqual(["editor", "viewer"]);

    // The stale read must not have been stored: the next call asks the provider again.
    const fresh = vi.fn(async () => [{ user: { id: "sa-1" }, roles: [{ key: "admin" }] }]);
    expect(await cachedProjectRoles(fresh, "org-1", "proj-1", "sa-1", () => 1_000)).toEqual([
      "admin",
    ]);
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it("does not discard another subject's in-flight fill when one key is invalidated", async () => {
    let release: (value: typeof rows) => void = () => {};
    const slow = new Promise<typeof rows>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => {};
    const startedAt = new Promise<void>((resolve) => {
      started = resolve;
    });
    const list = vi.fn(async () => {
      started();
      return slow;
    });

    const first = cachedProjectRoles(list, "org-1", "proj-1", "sa-1", () => 1_000);
    await startedAt;
    // A different subject changes roles while this fill is in flight.
    invalidateProjectRoles("org-2", "proj-1", "sa-1");
    release(rows);
    expect(await first).toEqual(["editor", "viewer"]);

    // The untouched key's fill is still allowed to cache, so the next read is a hit.
    const fresh = vi.fn(async () => [{ user: { id: "sa-1" }, roles: [{ key: "admin" }] }]);
    expect(await cachedProjectRoles(fresh, "org-1", "proj-1", "sa-1", () => 1_000)).toEqual([
      "editor",
      "viewer",
    ]);
    expect(fresh).not.toHaveBeenCalled();
  });
});
