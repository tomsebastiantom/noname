import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { createIdentityService } from "./identity-service";

/**
 * Forgot password (RFC §6.5/D8): a known address gets a fresh ZITADEL `returnCode` link + the branded Noname reset
 * email from the tenant org (no `/admin` redirect); an unknown address gets no code and no mail; a code/mail
 * failure is logged and still answers the same constant success (no existence oracle). The confirm route stays
 * unchanged and propagates ZITADEL's expired/reused-code refusal.
 *
 * ZITADEL adapters and the mail/link ports are mocked; the identity flow, constant response, guard ordering and
 * error handling are the logic under test.
 */
const mocks = vi.hoisted(() => ({
  findUserIdByEmail: vi.fn(),
  setPasswordWithVerificationCode: vi.fn(),
  requestPasswordResetCode: vi.fn(),
  passwordResetUrlTemplate: vi.fn(),
  requestPasswordResetEmail: vi.fn(),
}));

vi.mock("./adapters/zitadel/users", () => ({
  clearUserAvatar: vi.fn(),
  deactivateUser: vi.fn(),
  findUserIdByEmail: (...args: unknown[]) => mocks.findUserIdByEmail(...args),
  inviteHumanUser: vi.fn(),
  listOrgUsers: vi.fn(),
  reactivateUser: vi.fn(),
  registerHumanUser: vi.fn(),
  removeTotpFactor: vi.fn(),
  setPasswordWithVerificationCode: (...args: unknown[]) =>
    mocks.setPasswordWithVerificationCode(...args),
  updateUserDisplayName: vi.fn(),
  writeUserAvatar: vi.fn(),
  requestPasswordResetCode: (...args: unknown[]) => mocks.requestPasswordResetCode(...args),
  // Present so this file also runs against parent bf25d6e0 (which still imports them); the parent fails on
  // behaviour assertions (old helper called / new issuer not called), not on a missing mock export.
  passwordResetUrlTemplate: (...args: unknown[]) => mocks.passwordResetUrlTemplate(...args),
  requestPasswordResetEmail: (...args: unknown[]) => mocks.requestPasswordResetEmail(...args),
}));

vi.mock("../../kernel/auth/zitadel/authorizations", () => ({
  teamRoleAssignments: vi.fn(),
  upsertUserTeamRole: vi.fn(),
  upsertUserProjectRoles: vi.fn(),
}));

const tenantSettingsBase = {
  id: "ts-1",
  orgId: "org-1",
  locales: ["en-US"],
  defaultLocale: "en-US",
  seo: {},
  integrations: {},
};

type IssueFn = (input: {
  orgId: string;
  userId: string;
  slug: string;
  redirect?: string | null;
}) => Promise<{ url: string }>;
type SendFn = (input: {
  flow: "first_admin_invite" | "signup_owner" | "team_invite" | "password_reset";
  orgId: string;
  to: string;
  slug: string;
  url: string;
  userId?: string;
}) => Promise<{ queued: boolean }>;

function harness(
  options: {
    auth?: Record<string, unknown>;
    slug?: string | null;
    /** Set false to build the identity service without the set-password delivery seam. */
    configured?: boolean;
    issue?: Mock<IssueFn>;
    send?: Mock<SendFn>;
  } = {},
) {
  const state = {
    auth: options.auth ?? {},
    slug: options.slug === undefined ? "yogastore" : options.slug,
  };
  const tenantSettings = {
    get: vi.fn(async () => ({ ...tenantSettingsBase, slug: state.slug, auth: state.auth })),
    upsert: vi.fn(),
    resolveStoreSlug: vi.fn(),
  };
  const issue =
    options.issue ??
    vi.fn<IssueFn>(async (input) => ({
      url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}`,
    }));
  const send = options.send ?? vi.fn<SendFn>(async () => ({ queued: true }));
  const identity = createIdentityService({
    tenantSettings: tenantSettings as never,
    assets: {} as never,
    content: { findByType: vi.fn() },
    avatarPointers: {} as never,
    avatarStorage: {} as never,
    ...(options.configured === false
      ? {}
      : { setPasswordLinks: { issuer: { issue }, mail: { send } } }),
  });
  return { identity, tenantSettings, issue, send, state };
}

describe("requestPasswordReset: returnCode link + Noname mail, constant success", () => {
  beforeEach(() => {
    mocks.findUserIdByEmail.mockReset();
    mocks.setPasswordWithVerificationCode.mockReset();
    mocks.requestPasswordResetCode.mockReset();
    mocks.passwordResetUrlTemplate.mockReset();
    mocks.requestPasswordResetEmail.mockReset();
    vi.restoreAllMocks();
  });

  it("mails a reset link for a known address and sends nothing for an unknown one, with the same success", async () => {
    mocks.findUserIdByEmail.mockResolvedValueOnce("user-1").mockResolvedValueOnce(null);
    const { identity, issue, send } = harness();

    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" }),
    ).resolves.toBeUndefined();
    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "unknown@example.com" }),
    ).resolves.toBeUndefined();

    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-1", slug: "yogastore" });
    const issued = await issue.mock.results[0]?.value;
    if (!issued) throw new Error("issuer was not called");
    expect(issued).toEqual({
      url: "https://yogastore.example.test/login?userID=user-1&code=CODE123&orgID=org-1",
    });
    // No `/admin` redirect on a reset link, and the orgID is part of the link.
    expect(issued.url).not.toContain("redirect");
    expect(issued.url).toContain("orgID=org-1");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      flow: "password_reset",
      orgId: "org-1",
      to: "known@example.com",
      slug: "yogastore",
      url: issued.url,
      userId: "user-1",
    });
    // No ZITADEL-emailed reset path is used.
    expect(mocks.requestPasswordResetEmail).not.toHaveBeenCalled();
    expect(mocks.passwordResetUrlTemplate).not.toHaveBeenCalled();
  });

  it("logs and still succeeds when ZITADEL refuses the code (e.g. INITIAL user / expired state)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.findUserIdByEmail.mockResolvedValueOnce("user-1");
    const issue = vi.fn<IssueFn>(async () => {
      throw new Error("ZITADEL v2 /users/user-1/password_reset → 400: User is not yet initialized");
    });
    const { identity, send } = harness({ issue });

    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" }),
    ).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(mocks.requestPasswordResetEmail).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[auth.requestPasswordReset] reset link or mail failed; constant success kept:",
      "Error",
    );
  });

  it("logs and still succeeds when the mail enqueue fails or reports not queued", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    mocks.findUserIdByEmail.mockResolvedValue("user-1");

    const notQueued = harness({ send: vi.fn<SendFn>(async () => ({ queued: false })) });
    await expect(
      notQueued.identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" }),
    ).resolves.toBeUndefined();
    expect(notQueued.issue).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith("[auth.requestPasswordReset] reset mail", {
      orgId: "org-1",
      queued: false,
    });
    expect(mocks.requestPasswordResetEmail).not.toHaveBeenCalled();

    const throwing = harness({
      send: vi.fn<SendFn>(async () => {
        throw new Error("queue down");
      }),
    });
    await expect(
      throwing.identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" }),
    ).resolves.toBeUndefined();
    expect(throwing.issue).toHaveBeenCalledTimes(1);
    expect(mocks.requestPasswordResetEmail).not.toHaveBeenCalled();
  });

  it("enforces the allowPasswordReset guard and the slug requirement before any code or mail", async () => {
    mocks.findUserIdByEmail.mockResolvedValue("user-1");
    const { identity, issue, send, state } = harness({
      auth: { allowPassword: true, allowPasswordReset: false },
    });

    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(issue).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(mocks.requestPasswordResetEmail).not.toHaveBeenCalled();

    state.auth = {};
    state.slug = null;
    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" }),
    ).rejects.toThrow(/Store slug is required/);
    expect(issue).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(mocks.findUserIdByEmail).not.toHaveBeenCalled();

    // Once both guards pass, the known address is mailed through the new path (the parent never does this).
    state.slug = "yogastore";
    await expect(
      identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" }),
    ).resolves.toBeUndefined();
    expect(issue).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("propagates ZITADEL's expired/reused-code refusal from confirm while reset codes come from the issuer", async () => {
    mocks.findUserIdByEmail.mockResolvedValueOnce("user-1");
    const { identity, issue, send } = harness();

    await identity.requestPasswordReset({ orgId: "org-1", email: "known@example.com" });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(mocks.requestPasswordResetEmail).not.toHaveBeenCalled();

    mocks.setPasswordWithVerificationCode.mockRejectedValueOnce(
      new Error("ZITADEL v2 /users/user-1/password → 400: Invalid code (expired or already used)"),
    );

    await expect(
      identity.confirmPasswordReset({
        orgId: "org-1",
        userId: "user-1",
        verificationCode: "STALE1",
        newPassword: "a-new-password",
      }),
    ).rejects.toThrow(/Invalid code/);
    expect(mocks.setPasswordWithVerificationCode).toHaveBeenCalledWith(
      "org-1",
      "user-1",
      "STALE1",
      "a-new-password",
    );
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("requestAdminPasswordReset: strict authenticated path", () => {
  beforeEach(() => {
    mocks.findUserIdByEmail.mockReset();
    mocks.setPasswordWithVerificationCode.mockReset();
    mocks.requestPasswordResetCode.mockReset();
    mocks.passwordResetUrlTemplate.mockReset();
    mocks.requestPasswordResetEmail.mockReset();
    vi.restoreAllMocks();
  });

  it("issues the code and mails on success, using the same reset flow as Forgot", async () => {
    mocks.findUserIdByEmail.mockResolvedValueOnce("user-1");
    const { identity, issue, send } = harness();

    await expect(
      identity.requestAdminPasswordReset({
        orgId: "org-1",
        email: "known@example.com",
        slug: "yogastore",
      }),
    ).resolves.toBeUndefined();
    expect(issue).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-1", slug: "yogastore" });
    expect(send).toHaveBeenCalledWith({
      flow: "password_reset",
      orgId: "org-1",
      to: "known@example.com",
      slug: "yogastore",
      url: "https://yogastore.example.test/login?userID=user-1&code=CODE123&orgID=org-1",
      userId: "user-1",
    });
    expect(mocks.requestPasswordResetEmail).not.toHaveBeenCalled();
  });

  it("propagates a typed code-request failure and sends no mail (no silent success)", async () => {
    mocks.findUserIdByEmail.mockResolvedValueOnce("user-1");
    const issue = vi.fn<IssueFn>(async () => {
      throw new ServiceUnavailableError(
        "ZITADEL v2 /users/user-1/password_reset → 400: User is not yet initialized",
      );
    });
    const { identity, send } = harness({ issue });

    await expect(
      identity.requestAdminPasswordReset({
        orgId: "org-1",
        email: "known@example.com",
        slug: "yogastore",
      }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: expect.stringMatching(/User is not yet initialized/),
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("turns a mail port that reports queued:false into a typed failure", async () => {
    mocks.findUserIdByEmail.mockResolvedValueOnce("user-1");
    const { identity, issue } = harness({
      send: vi.fn<SendFn>(async () => ({ queued: false })),
    });

    await expect(
      identity.requestAdminPasswordReset({
        orgId: "org-1",
        email: "known@example.com",
        slug: "yogastore",
      }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: expect.stringMatching(/Password reset email could not be queued/),
      details: { orgId: "org-1", queued: false },
    });
    expect(issue).toHaveBeenCalledTimes(1);
  });

  it("wraps a throwing mail port as a typed failure with safe details", async () => {
    mocks.findUserIdByEmail.mockResolvedValueOnce("user-1");
    const { identity } = harness({
      send: vi.fn<SendFn>(async () => {
        throw new Error("queue down");
      }),
    });

    await expect(
      identity.requestAdminPasswordReset({
        orgId: "org-1",
        email: "known@example.com",
        slug: "yogastore",
      }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: expect.stringMatching(/Password reset email could not be queued/),
      details: { orgId: "org-1", reason: "Error" },
    });
  });

  it("reports a vanished/unknown target as NotFound instead of constant success", async () => {
    mocks.findUserIdByEmail.mockResolvedValueOnce(null);
    const { identity, issue, send } = harness();

    await expect(
      identity.requestAdminPasswordReset({
        orgId: "org-1",
        email: "gone@example.com",
        slug: "yogastore",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(issue).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("fails typed when set-password delivery is not configured; never silently succeeds", async () => {
    mocks.findUserIdByEmail.mockResolvedValueOnce("user-1");
    const { identity, issue, send } = harness({ configured: false });

    await expect(
      identity.requestAdminPasswordReset({
        orgId: "org-1",
        email: "known@example.com",
        slug: "yogastore",
      }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: expect.stringMatching(/not configured/),
    });
    expect(issue).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the allowPasswordReset guard in the pre-lock settings preflight", async () => {
    mocks.findUserIdByEmail.mockResolvedValue("user-1");
    const { identity, issue, send } = harness({
      auth: { allowPassword: true, allowPasswordReset: false },
    });

    await expect(identity.prepareAdminPasswordReset("org-1")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(issue).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
