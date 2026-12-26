import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { ConflictError, NotFoundError } from "../../kernel/errors/domain-error";
import type { NotifyInput, SendEmailResult } from "../notifications/ports";
import { createIdentityService } from "./identity-service";

/**
 * Team invite (RFC §6.4/D7): the ACTIVE human and its project role come first, then the branded Noname
 * set-password link (redirect `/admin`, tenant-org sender) is requested and mailed; the existing welcome
 * notification stays byte-for-byte unchanged. A code/mail failure after the user+role creation must not throw
 * or strand the account — the user is ACTIVE and Forgot password works — and a duplicate email still conflicts
 * before any link or mail exists.
 *
 * ZITADEL adapters (user creation, role write) and the notifications transport are mocked; the identity
 * ordering, link redirect, mail payload and failure handling are the logic under test.
 */
const mocks = vi.hoisted(() => ({
  inviteHumanUser: vi.fn(),
  upsertUserTeamRole: vi.fn(),
}));

vi.mock("../../kernel/auth/zitadel/authorizations", () => ({
  teamRoleAssignments: vi.fn(),
  upsertUserTeamRole: (...args: unknown[]) => mocks.upsertUserTeamRole(...args),
  upsertUserProjectRoles: vi.fn(),
}));

vi.mock("./adapters/zitadel/users", () => ({
  inviteHumanUser: (...args: unknown[]) => mocks.inviteHumanUser(...args),
  listOrgUsers: vi.fn(),
  findUserIdByEmail: vi.fn(),
  registerHumanUser: vi.fn(),
  setPasswordWithVerificationCode: vi.fn(),
  clearUserAvatar: vi.fn(),
  deactivateUser: vi.fn(),
  reactivateUser: vi.fn(),
  removeTotpFactor: vi.fn(),
  updateUserDisplayName: vi.fn(),
  writeUserAvatar: vi.fn(),
  requestPasswordResetCode: vi.fn(),
  // Present so this same file can run against parent bf25d6e0 (which still imports them) and fail on
  // behaviour assertions rather than a missing mock export.
  passwordResetUrlTemplate: vi.fn(),
  requestPasswordResetEmail: vi.fn(),
}));

vi.mock("../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectId: () => "project-1",
}));

const tenantSettings = {
  get: vi.fn(async () => ({
    id: "ts-1",
    orgId: "org-1",
    slug: "yogastore",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: {},
  })),
  upsert: vi.fn(),
  resolveStoreSlug: vi.fn(),
};

type NotifyFn = (orgId: string, input: NotifyInput) => Promise<SendEmailResult>;
type IssueFn = (input: {
  orgId: string;
  userId: string;
  slug: string;
  redirect?: string | null;
}) => Promise<{ url: string }>;
type MailFn = (input: {
  flow: "first_admin_invite" | "signup_owner" | "team_invite" | "password_reset";
  orgId: string;
  to: string;
  slug: string;
  url: string;
  userId?: string;
}) => Promise<{ queued: boolean }>;

function service(
  overrides: { issue?: Mock<IssueFn>; send?: Mock<MailFn>; notify?: Mock<NotifyFn> } = {},
) {
  const order: string[] = [];
  mocks.inviteHumanUser.mockReset();
  mocks.upsertUserTeamRole.mockReset();
  mocks.inviteHumanUser.mockImplementation(async () => {
    order.push("invite");
    return { userId: "user-new-1" };
  });
  mocks.upsertUserTeamRole.mockImplementation(async () => {
    order.push("role");
  });
  const notify =
    overrides.notify ??
    vi.fn<NotifyFn>(async () => {
      order.push("welcome");
      return { deliveryId: "d1", jobId: "j1" };
    });
  const upsertContact = vi.fn(async () => ({ id: "contact-1" }));
  const issue =
    overrides.issue ??
    vi.fn<IssueFn>(async (input) => {
      order.push("link");
      return {
        url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}&redirect=%2Fadmin`,
      };
    });
  const send =
    overrides.send ??
    vi.fn<MailFn>(async () => {
      order.push("mail");
      return { queued: true };
    });
  const identity = createIdentityService({
    tenantSettings: tenantSettings as never,
    assets: {} as never,
    content: { findByType: vi.fn() },
    avatarPointers: {} as never,
    avatarStorage: {} as never,
    notifications: { notify },
    contacts: { upsertContact } as never,
    setPasswordLinks: { issuer: { issue }, mail: { send } },
  });
  return { identity, order, notify, upsertContact, issue, send };
}

describe("inviteTeamUser: role, set-password link, branded mail and unchanged welcome", () => {
  beforeEach(() => {
    tenantSettings.get.mockClear();
    vi.restoreAllMocks();
  });

  it("grants the role before requesting the link, mails it from the tenant org, and keeps the welcome notification unchanged", async () => {
    const { identity, order, notify, upsertContact, issue, send } = service();

    const result = await identity.inviteTeamUser("org-1", {
      email: "new@example.com",
      givenName: "Sam",
      familyName: "Lee",
      role: "editor",
    });

    expect(result).toEqual({ userId: "user-new-1" });
    // The link exists only after the role write; the welcome notification stays in its existing position.
    expect(order).toEqual(["invite", "role", "welcome", "link", "mail"]);
    expect(mocks.inviteHumanUser).toHaveBeenCalledWith("org-1", {
      email: "new@example.com",
      givenName: "Sam",
      familyName: "Lee",
      role: "editor",
    });
    expect(mocks.upsertUserTeamRole).toHaveBeenCalledWith(
      "org-1",
      "project-1",
      "user-new-1",
      "editor",
    );
    expect(issue).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "user-new-1",
      slug: "yogastore",
      redirect: "/admin",
    });
    expect(send).toHaveBeenCalledWith({
      flow: "team_invite",
      orgId: "org-1",
      to: "new@example.com",
      slug: "yogastore",
      url: "https://yogastore.example.test/login?userID=user-new-1&code=CODE123&orgID=org-1&redirect=%2Fadmin",
      userId: "user-new-1",
    });
    // The existing welcome notification (and its contact write-through) are unchanged.
    expect(notify).toHaveBeenCalledWith("org-1", {
      trigger: "welcome",
      to: "new@example.com",
      userId: "user-new-1",
      variables: { name: "Sam Lee", storeName: "yogastore" },
      idempotencyKey: "welcome:user-new-1",
    });
    expect(upsertContact).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "user-new-1",
      email: "new@example.com",
      displayName: "Sam Lee",
      source: "invite",
    });
  });

  it("keeps the duplicate-email Conflict before any link/mail (a prior invite was sent exactly once)", async () => {
    const { identity, issue, send } = service();

    await expect(
      identity.inviteTeamUser("org-1", { email: "new@example.com", role: "editor" }),
    ).resolves.toEqual({ userId: "user-new-1" });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);

    mocks.inviteHumanUser.mockRejectedValueOnce(
      new ConflictError("A user with this email already exists in this organization", {
        email: "new@example.com",
      }),
    );

    await expect(
      identity.inviteTeamUser("org-1", { email: "new@example.com", role: "editor" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps the ACTIVE account and {userId} when the code request fails after user+role creation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const issue = vi.fn<IssueFn>(async () => {
      throw new Error(
        "ZITADEL v2 /users/user-new-1/password_reset → 400: User is not yet initialized",
      );
    });
    const { identity, order, notify, send } = service({ issue });

    await expect(
      identity.inviteTeamUser("org-1", { email: "new@example.com", role: "editor" }),
    ).resolves.toEqual({ userId: "user-new-1" });
    // The user+role write and the welcome notification still happened; only the link/mail step failed.
    expect(order).toEqual(["invite", "role", "welcome"]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[auth.inviteTeamUser] set-password link or mail failed; ACTIVE account and role kept:",
      "Error",
    );
  });

  it("keeps the ACTIVE account and {userId} when the mail enqueue throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const send = vi.fn<MailFn>(async () => {
      throw new Error("queue down");
    });
    const { identity, issue } = service({ send });

    await expect(
      identity.inviteTeamUser("org-1", { email: "new@example.com", role: "editor" }),
    ).resolves.toEqual({ userId: "user-new-1" });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "[auth.inviteTeamUser] set-password link or mail failed; ACTIVE account and role kept:",
      "Error",
    );
  });

  it("reports a missing welcome template as a typed warning and still sends set-password", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const notify = vi.fn<NotifyFn>(async () => {
      throw new NotFoundError("Notification template", "welcome");
    });
    const { identity, issue, send } = service({ notify });

    const result = await identity.inviteTeamUser("org-1", {
      email: "new@example.com",
      role: "editor",
    });

    expect(result).toEqual({
      userId: "user-new-1",
      warnings: [
        {
          code: "WELCOME_TEMPLATE_MISSING",
          message: expect.stringContaining("no published welcome notification template"),
        },
      ],
    });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "[auth.inviteTeamUser] welcome notification not queued (WELCOME_TEMPLATE_MISSING):",
      "NotFoundError: Notification template not found: welcome",
    );
  });

  it("reports any other welcome enqueue failure as a typed warning, not a silent catch", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const notify = vi.fn<NotifyFn>(async () => {
      throw new Error("queue down");
    });
    const { identity, issue, send } = service({ notify });

    const result = await identity.inviteTeamUser("org-1", {
      email: "new@example.com",
      role: "editor",
    });

    expect(result).toEqual({
      userId: "user-new-1",
      warnings: [
        {
          code: "WELCOME_NOTIFICATION_FAILED",
          message: "The welcome email was not queued; set-password delivery is unaffected.",
        },
      ],
    });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
