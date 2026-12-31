// @vitest-environment happy-dom
import { expandPermissions } from "@noname/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AuthSessionStatus,
  activeAdminCount,
  deactivateTeamUser,
  fetchOwnAvatar,
  fetchTeamUsers,
  isActiveTeamAdmin,
  reactivateTeamUser,
  removeOwnAvatar,
  removeTeamUserFromStore,
  resetTeamUserMfa,
  sendTeamUserPasswordReset,
  type TeamUser,
  teamMemberWriteRefusal,
  unlockTeamUser,
  updateOwnProfile,
  updateTeamUserProfile,
  uploadOwnAvatar,
} from "./team-users";

/**
 * The client half of L57's team routes (L59): one function per descriptor in `teamRouteTable`, so no screen
 * hand-builds a URL, and the server's refusal message reaches the operator unchanged.
 */

vi.mock("./org", () => ({
  requireStoreSlug: () => "yogastore",
}));

function user(
  userId: string,
  role: TeamUser["role"] = "editor",
  state = "USER_STATE_ACTIVE",
): TeamUser {
  return {
    userId,
    email: `${userId}@example.com`,
    displayName: userId.toUpperCase(),
    state,
    role,
    mfaEnrolled: false,
  };
}

function session(overrides: Partial<AuthSessionStatus> = {}): AuthSessionStatus {
  return {
    userId: "user-1",
    requireMfaForAdmin: false,
    mfaEnrolled: false,
    roles: ["admin"],
    permissions: [...expandPermissions(["admin"])],
    teamRole: "admin",
    email: "admin@example.com",
    displayName: "Ada Admin",
    avatarVisibility: "team",
    expiresAt: 1_800_000_000_000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const fetchMock = vi.fn();

beforeEach(() => {
  document.cookie = "__Host-nn_csrf=lane-l59-token-csrf; Path=/; Secure";
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  vi.unstubAllGlobals();
});

describe("own avatar calls (L60/H1)", () => {
  it("reads the self avatar resource and parses nulls as 'no avatar'", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { avatarUrl: null, version: null } }));

    await expect(fetchOwnAvatar()).resolves.toEqual({ avatarUrl: null, version: null });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/yogastore/me/avatar");
    expect(init?.method ?? "GET").toBe("GET");
  });

  it("returns the stable avatar URL the server minted", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: { avatarUrl: "/api/auth/yogastore/users/user-1/avatar?v=v1", version: "v1" },
      }),
    );

    await expect(fetchOwnAvatar()).resolves.toEqual({
      avatarUrl: "/api/auth/yogastore/users/user-1/avatar?v=v1",
      version: "v1",
    });
  });

  it("uploads the file as multipart to the self route and returns the stable URL", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: { avatarUrl: "/api/auth/yogastore/users/user-1/avatar?v=v1", version: "v1" },
      }),
    );
    const file = new File([new Uint8Array([1, 2, 3])], "me.png", { type: "image/png" });

    await expect(uploadOwnAvatar(file)).resolves.toEqual({
      avatarUrl: "/api/auth/yogastore/users/user-1/avatar?v=v1",
      version: "v1",
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/yogastore/me/avatar");
    expect(init.method).toBe("POST");
    const body = init.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect((body.get("file") as File).name).toBe("me.png");
  });

  it("removes the avatar with DELETE and no body", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await removeOwnAvatar();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/yogastore/me/avatar");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
  });

  it("surfaces the server's typed refusal message verbatim", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: "SVG avatars are not accepted.", code: "AVATAR_UNSUPPORTED_TYPE" },
        415,
      ),
    );

    await expect(
      uploadOwnAvatar(new File([new Uint8Array([1])], "x.svg", { type: "image/svg+xml" })),
    ).rejects.toThrow("SVG avatars are not accepted.");
  });
});

describe("team route calls", () => {
  it("passes the trimmed roster search q with the standard page fields", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { items: [], nextCursor: null } }));

    await fetchTeamUsers({ q: "  Marketing  ", limit: 25, cursor: "cursor-2" });

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url, "http://noname.invalid");
    expect(parsed.pathname).toBe("/api/auth/yogastore/users");
    expect(parsed.searchParams.get("q")).toBe("Marketing");
    expect(parsed.searchParams.get("limit")).toBe("25");
    expect(parsed.searchParams.get("cursor")).toBe("cursor-2");
    expect(parsed.searchParams.has("offset")).toBe(false);
  });

  it("omits a blank roster search instead of binding q=''", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { items: [], nextCursor: null } }));

    await fetchTeamUsers({ q: "   " });

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url, "http://noname.invalid").searchParams.has("q")).toBe(false);
  });

  it("PATCHes the caller's own profile under /me, never a user id", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { ok: true } }));

    await updateOwnProfile("Ada Lovelace");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/yogastore/me/profile");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ displayName: "Ada Lovelace" });
  });

  it("posts each lifecycle action to its own descriptor path", async () => {
    // A fresh Response per call: a mocked Response body can only be read once.
    fetchMock.mockImplementation(async () => jsonResponse({ data: { ok: true } }));
    await deactivateTeamUser("e1");
    await reactivateTeamUser("e1");
    await unlockTeamUser("e1");
    await removeTeamUserFromStore("e1");
    await sendTeamUserPasswordReset("e1");
    await updateTeamUserProfile("e1", "Eve Editor");

    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect(calls.map(([url]) => url)).toEqual([
      "/api/auth/yogastore/users/e1/deactivate",
      "/api/auth/yogastore/users/e1/reactivate",
      "/api/auth/yogastore/users/e1/unlock",
      "/api/auth/yogastore/users/e1/role",
      "/api/auth/yogastore/users/e1/password-reset",
      "/api/auth/yogastore/users/e1/profile",
    ]);
    expect(calls.map(([, init]) => init.method)).toEqual([
      "POST",
      "POST",
      "POST",
      "DELETE",
      "POST",
      "PATCH",
    ]);
    expect(JSON.parse(String(calls[5]?.[1].body))).toEqual({ displayName: "Eve Editor" });
  });

  it("returns the MFA reset outcome from the contract", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { ok: true, removed: false } }));

    await expect(resetTeamUserMfa("e1")).resolves.toEqual({ removed: false });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/auth/yogastore/users/e1/mfa/reset");
  });

  it("surfaces a 409 'already deactivated' as the server's message, not a generic label", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: "User is already deactivated", code: "CONFLICT" }, 409),
    );

    await expect(deactivateTeamUser("e1")).rejects.toThrow("User is already deactivated");
  });

  it("surfaces the server's 400 last-admin refusal verbatim", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error:
            "Validation failed for user: Cannot remove the last active store admin — add another admin first",
          code: "VALIDATION_ERROR",
        },
        400,
      ),
    );

    await expect(removeTeamUserFromStore("user-1")).rejects.toThrow(
      "Cannot remove the last active store admin",
    );
  });
});

describe("last-admin affordance (client mirror of the server rule)", () => {
  it("counts only active admins", () => {
    const users = [
      user("a1", "admin"),
      user("a2", "admin", "USER_STATE_INACTIVE"),
      user("a3", "admin", "USER_STATE_INITIAL"),
      user("e1", "editor"),
    ];
    expect(activeAdminCount(users)).toBe(1);
    expect(isActiveTeamAdmin(users[0] as TeamUser)).toBe(true);
    expect(isActiveTeamAdmin(users[1] as TeamUser)).toBe(false);
  });

  it("refuses self-demotion and self-deactivation when no other active admin remains", () => {
    const users = [user("user-1", "admin")];
    expect(
      teamMemberWriteRefusal({
        actor: session(),
        users,
        target: users[0] as TeamUser,
        action: "deactivate",
      }),
    ).toBe("last_admin");
    expect(
      teamMemberWriteRefusal({
        actor: session(),
        users,
        target: users[0] as TeamUser,
        action: "change_role",
        nextRole: "editor",
      }),
    ).toBe("last_admin");
  });

  it("allows self-demotion when another active admin remains, and allows non-removing actions", () => {
    const users = [user("user-1", "admin"), user("admin-2", "admin")];
    expect(
      teamMemberWriteRefusal({
        actor: session(),
        users,
        target: users[0] as TeamUser,
        action: "change_role",
        nextRole: "editor",
      }),
    ).toBeNull();
    expect(
      teamMemberWriteRefusal({
        actor: session(),
        users: [user("user-1", "admin")],
        target: user("user-1", "admin"),
        action: "reset_mfa",
      }),
    ).toBeNull();
  });

  it("refuses an access manager acting on a store admin", () => {
    const users = [user("user-1", "admin"), user("admin-2", "admin")];
    expect(
      teamMemberWriteRefusal({
        actor: session({
          permissions: ["scope:manage"],
          roles: ["access_manager"],
          teamRole: "access_manager",
        }),
        users,
        target: users[1] as TeamUser,
        action: "reset_mfa",
      }),
    ).toBe("protected_admin");
  });
});
