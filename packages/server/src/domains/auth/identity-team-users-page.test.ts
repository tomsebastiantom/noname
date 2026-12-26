import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";

const listOrgUsers = vi.fn();
const teamRoleAssignments = vi.fn();
const userHasTotpFactor = vi.fn();

vi.mock("./adapters/zitadel/users", async () => {
  const actual = await vi.importActual<typeof import("./adapters/zitadel/users")>(
    "./adapters/zitadel/users",
  );
  return { ...actual, listOrgUsers: (...args: unknown[]) => listOrgUsers(...args) };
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

vi.mock("./adapters/zitadel/mfa", async () => {
  const actual =
    await vi.importActual<typeof import("./adapters/zitadel/mfa")>("./adapters/zitadel/mfa");
  return { ...actual, userHasTotpFactor: (...args: unknown[]) => userHasTotpFactor(...args) };
});

vi.mock("../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectId: () => "proj-1",
  zitadelProjectIdOrNull: () => "proj-1",
}));

const { createIdentityService } = await import("./identity-service");
const { AUTH_TEAM_USERS_CURSOR_KIND, authTeamUsersFingerprint } = await import("./pagination");

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "57".repeat(32) }],
});

const ROSTER = [
  {
    userId: "u-1",
    email: "maya@example.com",
    displayName: "Marketing Lead",
    state: "USER_STATE_ACTIVE",
  },
  {
    userId: "u-2",
    email: "ada@finance.example",
    displayName: "Ada Admin",
    state: "USER_STATE_ACTIVE",
  },
  {
    userId: "u-3",
    email: "bob@marketing.example",
    displayName: "Bob Builder",
    state: "USER_STATE_ACTIVE",
  },
] as const;

function service() {
  return createIdentityService(
    {
      tenantSettings: { get: vi.fn(), upsert: vi.fn(), resolveStoreSlug: vi.fn() } as never,
      assets: {} as never,
      content: { findByType: vi.fn() } as never,
      avatarPointers: {} as never,
      avatarStorage: {} as never,
    },
    { cursorCodec: TEST_CURSOR_CODEC },
  );
}

beforeEach(() => {
  listOrgUsers.mockReset().mockResolvedValue([...ROSTER]);
  teamRoleAssignments.mockReset().mockResolvedValue(
    new Map([
      ["u-1", "editor"],
      ["u-2", "admin"],
      ["u-3", "publisher"],
    ]),
  );
  userHasTotpFactor.mockReset().mockResolvedValue(false);
});

describe("identity roster search page", () => {
  it("keeps a failed factors read unknown instead of coercing it to not enrolled", async () => {
    userHasTotpFactor.mockResolvedValueOnce(null);

    const page = await service().listTeamUsersPage("org-1", { limit: 10, position: null });

    expect(page.items.find((row) => row.userId === "u-1")?.mfaEnrolled).toBeNull();
    expect(page.items.find((row) => row.userId === "u-2")?.mfaEnrolled).toBe(false);
  });

  it("filters email, display name and role on the server across the whole roster", async () => {
    const page = await service().listTeamUsersPage("org-1", {
      limit: 10,
      position: null,
      q: "  MARKETING  ",
    });

    expect(page.items.map((row) => row.userId)).toEqual(["u-1", "u-3"]);
    expect(page.nextCursor).toBeNull();

    const byRole = await service().listTeamUsersPage("org-1", {
      limit: 10,
      position: null,
      q: "admin",
    });
    expect(byRole.items.map((row) => row.userId)).toEqual(["u-2"]);
  });

  it("round-trips its nextCursor for the same mixed-case search and refuses another search", async () => {
    const scope = service();
    const first = await scope.listTeamUsersPage("org-1", {
      limit: 1,
      position: null,
      q: "Marketing",
    });
    expect(first.items.map((row) => row.userId)).toEqual(["u-1"]);
    expect(first.nextCursor).not.toBeNull();

    const binding = {
      kind: AUTH_TEAM_USERS_CURSOR_KIND,
      fingerprint: authTeamUsersFingerprint("marketing"),
    };
    const position = TEST_CURSOR_CODEC.decode<readonly string[]>(first.nextCursor!, binding);
    const second = await scope.listTeamUsersPage("org-1", {
      limit: 10,
      position,
      q: "  MARKETING  ",
    });
    expect(second.items.map((row) => row.userId)).toEqual(["u-3"]);
    expect(second.nextCursor).toBeNull();

    expect(() =>
      TEST_CURSOR_CODEC.decode(first.nextCursor!, {
        kind: AUTH_TEAM_USERS_CURSOR_KIND,
        fingerprint: authTeamUsersFingerprint("finance"),
      }),
    ).toThrow(InvalidCursorError);
    expect(() =>
      TEST_CURSOR_CODEC.decode(first.nextCursor!, {
        kind: AUTH_TEAM_USERS_CURSOR_KIND,
        fingerprint: authTeamUsersFingerprint(),
      }),
    ).toThrow(InvalidCursorError);
  });
});
