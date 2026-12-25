import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError } from "../../../../kernel/errors/domain-error";
import { SET_PASSWORD_INVITE_REDIRECT } from "../../set-password-policy";

/**
 * The set-password link primitives (RFC D5/D8): `returnCode` instead of ZITADEL `sendLink`, the `/login` URL
 * builders with the invite `/admin` redirect, and the Team-invite human creation that no longer requests mail
 * from ZITADEL.
 *
 * The ZITADEL HTTP boundary (`v2Request`), the user lookup and nothing else is mocked; the payload, URL encoding
 * and "no password_reset after creating the invited human" are the logic under test.
 */
const v2Request = vi.fn();
const v2RequestAllowingNotFound = vi.fn();
const findZitadelUserIdByEmail = vi.fn();

vi.mock("../../../../kernel/auth/zitadel/management", () => ({
  getManagementToken: vi.fn(async () => "token"),
  v2Request: (...args: unknown[]) => v2Request(...args),
  v2RequestAllowingNotFound: (...args: unknown[]) => v2RequestAllowingNotFound(...args),
}));

vi.mock("../../../../kernel/auth/zitadel/users", () => ({
  findZitadelUserIdByEmail: (...args: unknown[]) => findZitadelUserIdByEmail(...args),
}));

const { inviteHumanUser, requestPasswordResetCode, setPasswordLinkUrl } = await import("./users");

describe("requestPasswordResetCode (ZITADEL returnCode)", () => {
  beforeEach(() => {
    v2Request.mockReset();
    v2RequestAllowingNotFound.mockReset();
    findZitadelUserIdByEmail.mockReset();
  });

  it("posts { returnCode: {} } to /users/{id}/password_reset and returns the verification code", async () => {
    v2Request.mockResolvedValueOnce({ verificationCode: "ABC123", details: {} });

    await expect(requestPasswordResetCode("org-1", "user-1")).resolves.toBe("ABC123");
    expect(v2Request).toHaveBeenCalledWith("org-1", "POST", "/users/user-1/password_reset", {
      returnCode: {},
    });
    const body = v2Request.mock.calls[0]?.[3] as Record<string, unknown>;
    // The old ZITADEL-sends-the-mail payload must be gone: no sendLink, no notificationType, no urlTemplate.
    expect(body).not.toHaveProperty("sendLink");
    expect(JSON.stringify(body)).not.toContain("sendLink");
    expect(JSON.stringify(body)).not.toContain("urlTemplate");
  });

  it("refuses a response without a code instead of building an empty link", async () => {
    v2Request.mockResolvedValueOnce({});

    await expect(requestPasswordResetCode("org-1", "user-1")).rejects.toThrow(
      /did not return a password-reset code/,
    );
  });

  it("propagates ZITADEL's refusal for an uninitialized/expired user (e.g. User is not yet initialized)", async () => {
    v2Request.mockRejectedValueOnce(
      new Error("ZITADEL v2 /users/user-1/password_reset → 400: User is not yet initialized"),
    );

    await expect(requestPasswordResetCode("org-1", "user-1")).rejects.toThrow(
      /User is not yet initialized/,
    );
  });

  it("encodes the user id in the path", async () => {
    v2Request.mockResolvedValueOnce({ verificationCode: "ABC123" });

    await requestPasswordResetCode("org-1", "user/with space");

    expect(v2Request).toHaveBeenCalledWith(
      "org-1",
      "POST",
      "/users/user%2Fwith%20space/password_reset",
      { returnCode: {} },
    );
  });
});

describe("set-password / reset URL builders", () => {
  const base = {
    origin: "https://yogastore.example.test",
    userId: "u-1",
    code: "ABC123",
    orgId: "org-1",
  };

  it("builds the invite link with redirect=%2Fadmin and the existing /login query keys", () => {
    expect(SET_PASSWORD_INVITE_REDIRECT).toBe("/admin");
    expect(setPasswordLinkUrl({ ...base, redirect: SET_PASSWORD_INVITE_REDIRECT })).toBe(
      "https://yogastore.example.test/login?userID=u-1&code=ABC123&orgID=org-1&redirect=%2Fadmin",
    );
  });

  it("builds the reset link with userID/code/orgID and no redirect", () => {
    const url = setPasswordLinkUrl(base);
    expect(url).toBe("https://yogastore.example.test/login?userID=u-1&code=ABC123&orgID=org-1");
    expect(url).not.toContain("redirect");
  });

  it("keeps the generic builder explicit about redirect, including trailing-slash origins", () => {
    expect(
      setPasswordLinkUrl({
        ...base,
        origin: "https://yogastore.example.test/",
        redirect: "/admin",
      }),
    ).toBe(
      "https://yogastore.example.test/login?userID=u-1&code=ABC123&orgID=org-1&redirect=%2Fadmin",
    );
    expect(setPasswordLinkUrl({ ...base, redirect: null })).toBe(
      "https://yogastore.example.test/login?userID=u-1&code=ABC123&orgID=org-1",
    );
  });

  it("percent-encodes values so a code or id cannot break the query string", () => {
    expect(
      setPasswordLinkUrl({
        origin: "https://yogastore.example.test",
        userId: "u 1",
        code: "A&B=C",
        orgId: "org-1",
      }),
    ).toBe("https://yogastore.example.test/login?userID=u+1&code=A%26B%3DC&orgID=org-1");
  });
});

describe("inviteHumanUser (Team invite human creation)", () => {
  beforeEach(() => {
    v2Request.mockReset();
    v2RequestAllowingNotFound.mockReset();
    findZitadelUserIdByEmail.mockReset();
  });

  it("creates an ACTIVE human with a 32-byte bootstrap password and requests no ZITADEL email", async () => {
    findZitadelUserIdByEmail.mockResolvedValueOnce(null);
    v2Request.mockResolvedValueOnce({ userId: "invited-1" });

    await expect(
      inviteHumanUser("org-1", { email: "New@Example.test", givenName: "Sam", familyName: "Lee" }),
    ).resolves.toEqual({ userId: "invited-1" });

    expect(findZitadelUserIdByEmail).toHaveBeenCalledWith("org-1", "new@example.test");
    expect(v2Request).toHaveBeenCalledTimes(1);
    const [, method, path, body] = v2Request.mock.calls[0] as [
      string,
      string,
      string,
      {
        organization?: unknown;
        email?: Record<string, unknown>;
        profile?: Record<string, unknown>;
        password?: { password?: string; changeRequired?: boolean };
      },
    ];
    expect(method).toBe("POST");
    expect(path).toBe("/users/human");
    expect(body.organization).toEqual({ orgId: "org-1" });
    expect(body.email).toMatchObject({ email: "new@example.test", isVerified: true });
    expect(body.profile).toMatchObject({
      givenName: "Sam",
      familyName: "Lee",
      displayName: "Sam Lee",
    });
    // The in-memory bootstrap password is 32 random bytes; the invitee replaces it via the emailed link.
    expect(typeof body.password?.password).toBe("string");
    expect(Buffer.from(body.password?.password ?? "", "base64url")).toHaveLength(32);
    expect(body.password?.changeRequired).toBe(false);
    // No password_reset/sendLink call: the caller mints the returnCode link only after the role grant.
    expect(v2Request.mock.calls.some(([, , p]) => String(p).includes("password_reset"))).toBe(
      false,
    );
  });

  it("keeps the duplicate-email Conflict and creates nothing", async () => {
    findZitadelUserIdByEmail.mockResolvedValueOnce("existing-user");

    await expect(inviteHumanUser("org-1", { email: "taken@example.test" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(v2Request).not.toHaveBeenCalled();
  });

  it("turns a create conflict after an org-scoped absence into a typed another-organization Conflict", async () => {
    findZitadelUserIdByEmail.mockResolvedValueOnce(null);
    // ZITADEL's instance-wide username rule: the email is not in this org, but the create is refused.
    v2Request.mockRejectedValueOnce(new ConflictError("User already exists"));

    await expect(inviteHumanUser("org-1", { email: "foreign@example.com" })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already exists in another organization/),
      details: { email: "foreign@example.com", scope: "another-organization" },
    });
    expect(v2Request).toHaveBeenCalledTimes(1);
    expect(v2Request.mock.calls.some(([, , path]) => String(path).includes("password_reset"))).toBe(
      false,
    );
  });
});
