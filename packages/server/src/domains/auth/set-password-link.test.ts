import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

/**
 * The auth-owned `SetPasswordLinkIssuer` (RFC D5/D6/D13): one mechanism that requests ZITADEL's `returnCode`
 * and builds the existing `/login` reset URL, with the invite `/admin` redirect and the dev-only link log.
 *
 * Only the ZITADEL HTTP boundary (`v2Request`) is mocked; URL construction, redirect selection, error
 * propagation and the production refusal are the logic under test.
 */
const v2Request = vi.fn();
const v2RequestAllowingNotFound = vi.fn();

vi.mock("../../kernel/auth/zitadel/management", () => ({
  getManagementToken: vi.fn(async () => "token"),
  v2Request: (...args: unknown[]) => v2Request(...args),
  v2RequestAllowingNotFound: (...args: unknown[]) => v2RequestAllowingNotFound(...args),
}));

const { createSetPasswordLinkIssuer, setPasswordLinkLogEnabled } = await import(
  "./set-password-link"
);

const ORIGIN_TEMPLATE = "https://{slug}.example.test";

type LogFn = (event: string, details?: Record<string, unknown>) => void;

function issuer(options: { log?: Mock<LogFn>; env?: NodeJS.ProcessEnv } = {}) {
  return createSetPasswordLinkIssuer({
    originTemplate: ORIGIN_TEMPLATE,
    ...(options.log ? { log: options.log } : {}),
    ...(options.env ? { env: options.env } : { env: {} }),
  });
}

describe("SetPasswordLinkIssuer", () => {
  beforeEach(() => {
    v2Request.mockReset();
    v2RequestAllowingNotFound.mockReset();
  });

  it("requests a returnCode and builds the invite URL with redirect=%2Fadmin", async () => {
    v2Request.mockResolvedValueOnce({ verificationCode: "ABC123" });
    const log = vi.fn<LogFn>();

    const issued = await issuer({ log, env: {} }).issue({
      orgId: "org-1",
      userId: "user-1",
      slug: "yogastore",
      redirect: "/admin",
    });

    expect(issued).toEqual({
      url: "https://yogastore.example.test/login?userID=user-1&code=ABC123&orgID=org-1&redirect=%2Fadmin",
    });
    expect(v2Request).toHaveBeenCalledWith("org-1", "POST", "/users/user-1/password_reset", {
      returnCode: {},
    });
    expect(log).not.toHaveBeenCalled();
  });

  it("builds the ordinary reset URL without a redirect (Forgot password)", async () => {
    v2Request.mockResolvedValueOnce({ verificationCode: "ABC123" });

    const issued = await issuer({ env: {} }).issue({
      orgId: "org-1",
      userId: "user-1",
      slug: "yogastore",
    });

    expect(issued.url).toBe(
      "https://yogastore.example.test/login?userID=user-1&code=ABC123&orgID=org-1",
    );
    expect(issued.url).not.toContain("redirect");
  });

  it("supports an arbitrary same-origin redirect through the generic builder", async () => {
    v2Request.mockResolvedValueOnce({ verificationCode: "ABC123" });

    const issued = await issuer({ env: {} }).issue({
      orgId: "org-1",
      userId: "user-1",
      slug: "yogastore",
      redirect: "/account",
    });

    expect(issued.url).toBe(
      "https://yogastore.example.test/login?userID=user-1&code=ABC123&orgID=org-1&redirect=%2Faccount",
    );
  });

  it("logs the link only with AUTH_SET_PASSWORD_LINK_LOG=1 outside production", async () => {
    expect(setPasswordLinkLogEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(
      setPasswordLinkLogEnabled({ AUTH_SET_PASSWORD_LINK_LOG: "1", NODE_ENV: "development" }),
    ).toBe(true);

    v2Request.mockResolvedValueOnce({ verificationCode: "ABC123" });
    const log = vi.fn<LogFn>();
    const invite = await issuer({
      log,
      env: { AUTH_SET_PASSWORD_LINK_LOG: "1", NODE_ENV: "development" },
    }).issue({ orgId: "org-1", userId: "user-1", slug: "yogastore", redirect: "/admin" });

    expect(log).toHaveBeenCalledWith("set_password_link", {
      slug: "yogastore",
      purpose: "invite",
      url: invite.url,
    });

    v2Request.mockResolvedValueOnce({ verificationCode: "XYZ789" });
    const reset = await issuer({
      log,
      env: { AUTH_SET_PASSWORD_LINK_LOG: "1", NODE_ENV: "test" },
    }).issue({ orgId: "org-1", userId: "user-1", slug: "yogastore" });

    expect(log).toHaveBeenLastCalledWith("set_password_link", {
      slug: "yogastore",
      purpose: "reset",
      url: reset.url,
    });
  });

  it("refuses the dev link log in production even when the flag is set", async () => {
    expect(
      setPasswordLinkLogEnabled({ AUTH_SET_PASSWORD_LINK_LOG: "1", NODE_ENV: "production" }),
    ).toBe(false);

    v2Request.mockResolvedValueOnce({ verificationCode: "ABC123" });
    const log = vi.fn<LogFn>();
    const issued = await issuer({
      log,
      env: { AUTH_SET_PASSWORD_LINK_LOG: "1", NODE_ENV: "production" },
    }).issue({ orgId: "org-1", userId: "user-1", slug: "yogastore", redirect: "/admin" });

    // The link is still returned to the mailer; only the log is refused.
    expect(issued.url).toContain("code=ABC123");
    expect(log).not.toHaveBeenCalled();
  });

  it("propagates a code-request failure (INITIAL user, outage) and logs no link", async () => {
    v2Request.mockRejectedValueOnce(
      new Error("ZITADEL v2 /users/user-1/password_reset → 400: User is not yet initialized"),
    );
    const log = vi.fn<LogFn>();

    await expect(
      issuer({
        log,
        env: { AUTH_SET_PASSWORD_LINK_LOG: "1", NODE_ENV: "development" },
      }).issue({ orgId: "org-1", userId: "user-1", slug: "yogastore", redirect: "/admin" }),
    ).rejects.toThrow(/User is not yet initialized/);
    expect(log).not.toHaveBeenCalled();
  });

  it("handles a trailing slash in the origin template", async () => {
    v2Request.mockResolvedValueOnce({ verificationCode: "ABC123" });
    const trailing = createSetPasswordLinkIssuer({
      originTemplate: "https://{slug}.example.test/",
      env: {},
    });

    const issued = await trailing.issue({
      orgId: "org-1",
      userId: "user-1",
      slug: "yogastore",
    });

    expect(issued.url).toBe(
      "https://yogastore.example.test/login?userID=user-1&code=ABC123&orgID=org-1",
    );
  });
});
