import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  invalidateSessionSnapshot,
  readSessionSnapshot,
  SESSION_SNAPSHOT_TTL_MS,
} from "./session-snapshot";
import type { AuthSessionStatus } from "./team-users";

/**
 * H2: the page loader and the admin panel hooks used to read `/session` independently — two authorities for one
 * question, two requests, and a slow first answer could win. These pin the contract of the single shared read: a burst
 * is one fetch, a failure is not cached, an invalidation re-reads, and a response issued before an invalidation cannot
 * overwrite the newer snapshot.
 */
const hoisted = vi.hoisted(() => ({
  fetches: [] as Array<{
    resolve: (session: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
}));

vi.mock("./team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./team-users")>();
  return {
    ...actual,
    fetchAuthSessionStatus: () =>
      new Promise<AuthSessionStatus>((resolve, reject) => {
        hoisted.fetches.push({ resolve, reject });
      }),
  };
});

const SESSION_A: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["editor"],
  permissions: ["content:draft_write"],
  email: "editor@example.com",
  displayName: "Ed Editor",
  avatarUrl: null,
  avatarVersion: null,
  avatarVisibility: "team",
};

const SESSION_B: AuthSessionStatus = {
  ...SESSION_A,
  displayName: "Ada Admin",
  roles: ["admin"],
  permissions: ["auth:manage"],
};

beforeEach(() => {
  hoisted.fetches = [];
  invalidateSessionSnapshot();
});

afterEach(() => {
  invalidateSessionSnapshot();
  vi.useRealTimers();
});

describe("the shared /session read", () => {
  it("issues one fetch for two consumers that ask at the same time", async () => {
    const loader = readSessionSnapshot();
    const panel = readSessionSnapshot();

    expect(hoisted.fetches).toHaveLength(1);
    hoisted.fetches[0]?.resolve(SESSION_A);

    // Same answer object, not two independent reads that could disagree for a tick.
    await expect(loader).resolves.toBe(SESSION_A);
    await expect(panel).resolves.toBe(SESSION_A);
  });

  it("serves the fresh snapshot to a later consumer without a second request", async () => {
    const first = readSessionSnapshot();
    hoisted.fetches[0]?.resolve(SESSION_A);
    await first;

    await expect(readSessionSnapshot()).resolves.toBe(SESSION_A);
    expect(hoisted.fetches).toHaveLength(1);
  });

  it("re-reads once the short TTL has passed", async () => {
    vi.useFakeTimers();
    const first = readSessionSnapshot();
    hoisted.fetches[0]?.resolve(SESSION_A);
    await first;

    vi.advanceTimersByTime(SESSION_SNAPSHOT_TTL_MS + 1);
    const second = readSessionSnapshot();
    expect(hoisted.fetches).toHaveLength(2);
    hoisted.fetches[1]?.resolve(SESSION_B);

    await expect(second).resolves.toBe(SESSION_B);
  });

  it("lets a revalidation or retry bypass the cache but still joins a read that is already open", async () => {
    const mount = readSessionSnapshot();
    const revalidation = readSessionSnapshot({ fresh: true });

    // Fresh means "do not answer from the cache", not "open a second request next to one already running".
    expect(hoisted.fetches).toHaveLength(1);
    hoisted.fetches[0]?.resolve(SESSION_A);
    await Promise.all([mount, revalidation]);

    const retry = readSessionSnapshot({ fresh: true });
    expect(hoisted.fetches).toHaveLength(2);
    hoisted.fetches[1]?.resolve(SESSION_B);
    await expect(retry).resolves.toBe(SESSION_B);
  });

  it("does not cache a failed read, so the next consumer asks again", async () => {
    const failed = readSessionSnapshot();
    hoisted.fetches[0]?.reject(new Error("HTTP 503"));
    await expect(failed).rejects.toThrow("HTTP 503");

    const retried = readSessionSnapshot();
    expect(hoisted.fetches).toHaveLength(2);
    hoisted.fetches[1]?.resolve(SESSION_A);
    await expect(retried).resolves.toBe(SESSION_A);
  });

  it("re-reads after an explicit invalidation (a self-profile or avatar write)", async () => {
    const first = readSessionSnapshot();
    hoisted.fetches[0]?.resolve(SESSION_A);
    await first;

    invalidateSessionSnapshot();
    const afterWrite = readSessionSnapshot();
    expect(hoisted.fetches).toHaveLength(2);
    hoisted.fetches[1]?.resolve(SESSION_B);

    await expect(afterWrite).resolves.toBe(SESSION_B);
  });

  it("never lets a response issued before an invalidation overwrite the newer snapshot", async () => {
    const stale = readSessionSnapshot();
    invalidateSessionSnapshot();
    const newer = readSessionSnapshot();

    // The newer navigation/save answers first...
    hoisted.fetches[1]?.resolve(SESSION_B);
    await newer;
    // ...and the older request lands afterwards carrying the old identity.
    hoisted.fetches[0]?.resolve(SESSION_A);

    // Its own caller still receives the answer it asked for...
    await expect(stale).resolves.toBe(SESSION_A);
    // ...but it is not the snapshot, and the next consumer does not need a request to see the newer one.
    await expect(readSessionSnapshot()).resolves.toBe(SESSION_B);
    expect(hoisted.fetches).toHaveLength(2);
  });
});
