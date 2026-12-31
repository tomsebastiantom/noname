// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { performLogout } from "./logout";
import { invalidateSessionSnapshot, readSessionSnapshot } from "./session-snapshot";
import type { AuthSessionStatus } from "./team-users";

/**
 * H2: the shared `/session` snapshot is module state, so signing out must invalidate it. A sign-out that lands in the
 * same document (no full reload) used to leave the previous identity's answer available to the next read; the snapshot
 * has no way to know the token is gone, so `performLogout` tells it.
 */
const hoisted = vi.hoisted(() => ({
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
  observabilityCleared: 0,
  terminateCalls: 0,
}));

vi.mock("./team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./team-users")>();
  return {
    ...actual,
    fetchAuthSessionStatus: () =>
      new Promise<AuthSessionStatus>((resolve, reject) => {
        hoisted.reads.push({ resolve, reject });
      }),
  };
});

vi.mock("../platform/browser-observability", () => ({
  clearObservabilityUser: () => {
    hoisted.observabilityCleared += 1;
  },
}));

vi.mock("./session-refresh", () => ({
  terminateBrowserSession: async () => {
    hoisted.terminateCalls += 1;
    return true;
  },
}));

const SESSION: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["admin"],
  permissions: ["auth:manage"],
  email: "admin@example.com",
  displayName: "Ada Admin",
  avatarVisibility: "team",
  expiresAt: 1_800_000_000_000,
};

beforeEach(() => {
  hoisted.reads = [];
  hoisted.observabilityCleared = 0;
  hoisted.terminateCalls = 0;
  invalidateSessionSnapshot();
});

afterEach(() => {
  sessionStorage.clear();
  invalidateSessionSnapshot();
});

describe("performLogout and the shared session snapshot", () => {
  it("invalidates the snapshot so the next read is a new request, not the previous identity", async () => {
    const beforeLogout = readSessionSnapshot();
    hoisted.reads[0]?.resolve(SESSION);
    await expect(beforeLogout).resolves.toBe(SESSION);

    await performLogout();

    expect(hoisted.observabilityCleared).toBe(1);
    expect(hoisted.terminateCalls).toBe(1);
    expect(sessionStorage.getItem("noname:access_token")).toBeNull();

    const afterLogout = readSessionSnapshot();
    // A new request, not the cached answer for the identity that just signed out.
    expect(hoisted.reads).toHaveLength(2);
    hoisted.reads[1]?.resolve({ ...SESSION, userId: "user-2", email: "other@example.com" });

    await expect(afterLogout).resolves.toMatchObject({ userId: "user-2" });
  });
});
