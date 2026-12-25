import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { NotificationsService } from "../domains/notifications/ports";
import {
  composeSetPasswordEmail,
  createAuthMailComposition,
  createBootAuthMail,
} from "./auth-mail";

/**
 * The branded Noname set-password/reset mail (RFC D5–D8/D13): one composer for both link kinds, sender org by
 * flow (platform for onboarding + signup owner, tenant for Team invite + Forgot password), `queued` as transport
 * enqueue acceptance only, and the dev link log refused in production.
 *
 * Only the notifications boundary (`enqueueEmail`) and the ZITADEL HTTP boundary (`v2Request`, for the shared
 * issuer) are mocked; the copy, sender selection, enqueue semantics and log flags are the logic under test.
 */
const v2Request = vi.fn();
const v2RequestAllowingNotFound = vi.fn();

vi.mock("../kernel/auth/zitadel/management", () => ({
  getManagementToken: vi.fn(async () => "token"),
  v2Request: (...args: unknown[]) => v2Request(...args),
  v2RequestAllowingNotFound: (...args: unknown[]) => v2RequestAllowingNotFound(...args),
}));

const ORIGIN_TEMPLATE = "https://{slug}.example.test";
const INVITE_URL =
  "https://yogastore.example.test/login?userID=user-1&code=ABC123&orgID=org-1&redirect=%2Fadmin";
const RESET_URL = "https://yogastore.example.test/login?userID=user-1&code=ABC123&orgID=org-1";

function notifications(result: unknown = { deliveryId: "d-1", jobId: "j-1" }) {
  const enqueueEmail = vi.fn(async () => result);
  return { enqueueEmail } as unknown as Pick<NotificationsService, "enqueueEmail"> & {
    enqueueEmail: ReturnType<typeof vi.fn>;
  };
}

type LogFn = (event: string, details?: Record<string, unknown>) => void;

function composition(
  options: {
    notifications?: Pick<NotificationsService, "enqueueEmail">;
    platformOrgId?: string;
    log?: Mock<LogFn>;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const log = options.log ?? vi.fn<LogFn>();
  const links = createAuthMailComposition({
    ...(options.notifications ? { notifications: options.notifications } : {}),
    ...(options.platformOrgId !== undefined ? { platformOrgId: options.platformOrgId } : {}),
    originTemplate: ORIGIN_TEMPLATE,
    log,
    env: options.env ?? {},
  });
  return { ...links, log };
}

describe("branded set-password / reset email copy", () => {
  it("invite copy states purpose, expiry and one-time use, and carries the link with redirect=%2Fadmin", () => {
    const email = composeSetPasswordEmail({
      kind: "invite",
      storeName: "yogastore",
      url: INVITE_URL,
    });

    expect(email.subject).toBe("Set your password for yogastore");
    expect(email.html).toContain("Set your password</a>");
    expect(email.html).toContain("redirect=%2Fadmin");
    // The link is HTML-escaped for the attribute; the text body carries it raw.
    expect(email.html).toContain("&amp;code=ABC123&amp;orgID=org-1&amp;redirect=%2Fadmin");
    expect(email.text).toContain(INVITE_URL);
    expect(email.html).toMatch(/can be used once/);
    expect(email.html).toMatch(/expires in 1 hour/);
    expect(email.text).toContain("can be used once");
    expect(email.text).toContain("expires in 1 hour");
    // The Forgot-password fallback stays valid (the account is ACTIVE) and is stated in the mail.
    expect(email.html).toContain("Forgot password");
    expect(email.text).toContain("Forgot password");
  });

  it("reset copy states purpose (reset), expiry, one-time use and the ignore-if-unrequested guidance, with no admin redirect", () => {
    const email = composeSetPasswordEmail({
      kind: "reset",
      storeName: "yogastore",
      url: RESET_URL,
    });

    expect(email.subject).toBe("Reset your password for yogastore");
    expect(email.html).toContain("Choose a new password</a>");
    expect(email.html).not.toContain("redirect=");
    expect(email.text).not.toContain("redirect=");
    expect(email.html).toMatch(/can be used once/);
    expect(email.html).toMatch(/expires in 1 hour/);
    expect(email.text).toContain("expires in 1 hour");
    expect(email.html).toContain("did not request");
    expect(email.text).toContain("did not request");
  });

  it("escapes the store name so markup cannot be injected", () => {
    const email = composeSetPasswordEmail({
      kind: "invite",
      storeName: "Acme <script>alert(1)</script>",
      url: INVITE_URL,
    });

    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
  });
});

describe("createAuthMailComposition", () => {
  beforeEach(() => {
    v2Request.mockReset();
    v2RequestAllowingNotFound.mockReset();
  });

  it("sends the invite from the platform org and reports transport acceptance", async () => {
    const service = notifications();
    const { mail } = composition({ notifications: service, platformOrgId: "platform-org" });

    const queued = await mail.send({
      flow: "first_admin_invite",
      orgId: "tenant-1",
      to: "owner@example.test",
      slug: "yogastore",
      url: INVITE_URL,
      userId: "user-1",
    });

    expect(queued).toEqual({ queued: true });
    expect(service.enqueueEmail).toHaveBeenCalledWith(
      "platform-org",
      expect.objectContaining({
        to: "owner@example.test",
        userId: "user-1",
        subject: "Set your password for yogastore",
      }),
    );
    const [, message] = service.enqueueEmail.mock.calls[0] as [
      string,
      { subject: string; html: string; text: string; userId?: string },
    ];
    expect(message.html).toContain("redirect=%2Fadmin");
    expect(message.text).toContain(INVITE_URL);
    expect(message.subject).toBe("Set your password for yogastore");
  });

  it("selects the sender org per flow: platform for onboarding/signup owner, tenant for Team invite/Forgot password", async () => {
    const service = notifications();
    const { mail } = composition({ notifications: service, platformOrgId: "platform-org" });

    const flows = [
      ["first_admin_invite", "platform-org"],
      ["signup_owner", "platform-org"],
      ["team_invite", "tenant-1"],
      ["password_reset", "tenant-1"],
    ] as const;
    for (const [flow] of flows) {
      await mail.send({
        flow,
        orgId: "tenant-1",
        to: "person@example.test",
        slug: "yogastore",
        url: flow === "password_reset" ? RESET_URL : INVITE_URL,
      });
    }

    expect(service.enqueueEmail.mock.calls.map(([orgId]) => orgId)).toEqual(
      flows.map(([, sender]) => sender),
    );
    // The reset flow's copy is the reset kind; the three invite flows use the invite kind.
    const sends = service.enqueueEmail.mock.calls.map(
      ([, message]) => (message as { subject: string }).subject,
    );
    expect(sends[3]).toBe("Reset your password for yogastore");
    expect(sends[0]).toBe("Set your password for yogastore");
    expect(sends[1]).toBe("Set your password for yogastore");
    expect(sends[2]).toBe("Set your password for yogastore");
  });

  it("returns queued:false on a skipped enqueue or an enqueue throw, and never throws", async () => {
    const log = vi.fn<LogFn>();
    const skipped = notifications({ skipped: true, reason: "preference", channel: "email" });
    const skippedLinks = composition({
      notifications: skipped,
      platformOrgId: "platform-org",
      log,
    });
    await expect(
      skippedLinks.mail.send({
        flow: "team_invite",
        orgId: "tenant-1",
        to: "person@example.test",
        slug: "yogastore",
        url: INVITE_URL,
      }),
    ).resolves.toEqual({ queued: false });
    expect(log).toHaveBeenCalledWith("set_password_mail", { flow: "team_invite", queued: false });

    const enqueueEmail = vi.fn(async () => {
      throw new Error("queue down");
    });
    const throwing = { enqueueEmail } as unknown as Pick<NotificationsService, "enqueueEmail">;
    const throwingLinks = composition({
      notifications: throwing,
      platformOrgId: "platform-org",
      log,
    });
    await expect(
      throwingLinks.mail.send({
        flow: "team_invite",
        orgId: "tenant-1",
        to: "person@example.test",
        slug: "yogastore",
        url: INVITE_URL,
      }),
    ).resolves.toEqual({ queued: false });
    expect(log).toHaveBeenCalledWith("set_password_mail_failed", {
      flow: "team_invite",
      error: "Error",
    });
  });

  it("reports queued:false and logs when no transport or platform sender is configured; tenant mail still works", async () => {
    const log = vi.fn<LogFn>();
    const withoutTransport = composition({ platformOrgId: "platform-org", log });
    await expect(
      withoutTransport.mail.send({
        flow: "first_admin_invite",
        orgId: "tenant-1",
        to: "owner@example.test",
        slug: "yogastore",
        url: INVITE_URL,
      }),
    ).resolves.toEqual({ queued: false });
    expect(log).toHaveBeenCalledWith("set_password_mail_unconfigured", {
      flow: "first_admin_invite",
      hasTransport: false,
      hasPlatformOrg: true,
    });

    const service = notifications();
    const withoutPlatformOrg = composition({ notifications: service, platformOrgId: "", log });
    await expect(
      withoutPlatformOrg.mail.send({
        flow: "signup_owner",
        orgId: "tenant-1",
        to: "owner@example.test",
        slug: "yogastore",
        url: INVITE_URL,
      }),
    ).resolves.toEqual({ queued: false });
    expect(service.enqueueEmail).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("set_password_mail_unconfigured", {
      flow: "signup_owner",
      hasTransport: true,
      hasPlatformOrg: false,
    });

    // A tenant-org flow needs only the transport: no platform org involved.
    await expect(
      withoutPlatformOrg.mail.send({
        flow: "password_reset",
        orgId: "tenant-1",
        to: "customer@example.test",
        slug: "yogastore",
        url: RESET_URL,
      }),
    ).resolves.toEqual({ queued: true });
    expect(service.enqueueEmail).toHaveBeenCalledWith(
      "tenant-1",
      expect.objectContaining({ to: "customer@example.test" }),
    );
  });

  it("builds the shared issuer from the origin template; refuses the link log in production and logs it in dev", async () => {
    v2Request.mockResolvedValue({ verificationCode: "ABC123" });
    const service = notifications();
    const prodLog = vi.fn<LogFn>();
    const prod = composition({
      notifications: service,
      platformOrgId: "platform-org",
      log: prodLog,
      env: { AUTH_SET_PASSWORD_LINK_LOG: "1", NODE_ENV: "production" },
    });

    await expect(
      prod.issuer.issue({
        orgId: "org-1",
        userId: "user-1",
        slug: "yogastore",
        redirect: "/admin",
      }),
    ).resolves.toEqual({ url: INVITE_URL });
    // Boot warning names the refusal; the link/URL is never logged in production.
    expect(prodLog).toHaveBeenCalledWith("set_password_link_log_refused", {
      reason: "NODE_ENV=production",
    });
    expect(prodLog).not.toHaveBeenCalledWith("set_password_link", expect.anything());

    const devLog = vi.fn<LogFn>();
    const dev = composition({
      notifications: service,
      platformOrgId: "platform-org",
      log: devLog,
      env: { AUTH_SET_PASSWORD_LINK_LOG: "1", NODE_ENV: "development" },
    });
    await expect(
      dev.issuer.issue({ orgId: "org-1", userId: "user-1", slug: "yogastore", redirect: "/admin" }),
    ).resolves.toEqual({ url: INVITE_URL });
    expect(devLog).toHaveBeenCalledWith("set_password_link", {
      slug: "yogastore",
      purpose: "invite",
      url: INVITE_URL,
    });
  });

  it("createBootAuthMail resolves the tenant origin from the deployment template and the platform org from env", async () => {
    const previousOrigin = process.env.STORE_ORIGIN_TEMPLATE;
    const previousPlatform = process.env.PLATFORM_ORG_ID;
    process.env.STORE_ORIGIN_TEMPLATE = "https://{slug}.portal.test";
    process.env.PLATFORM_ORG_ID = "platform-org";
    try {
      v2Request.mockResolvedValueOnce({ verificationCode: "ABC123" });
      const service = notifications();
      const boot = createBootAuthMail(service);
      const issued = await boot.issuer.issue({
        orgId: "org-1",
        userId: "user-1",
        slug: "yogastore",
        redirect: "/admin",
      });
      expect(issued.url).toBe(
        "https://yogastore.portal.test/login?userID=user-1&code=ABC123&orgID=org-1&redirect=%2Fadmin",
      );
      await boot.mail.send({
        flow: "first_admin_invite",
        orgId: "tenant-1",
        to: "owner@example.test",
        slug: "yogastore",
        url: issued.url,
      });
      expect(service.enqueueEmail).toHaveBeenCalledWith(
        "platform-org",
        expect.objectContaining({ to: "owner@example.test" }),
      );
    } finally {
      if (previousOrigin === undefined) delete process.env.STORE_ORIGIN_TEMPLATE;
      else process.env.STORE_ORIGIN_TEMPLATE = previousOrigin;
      if (previousPlatform === undefined) delete process.env.PLATFORM_ORG_ID;
      else process.env.PLATFORM_ORG_ID = previousPlatform;
    }
  });
});
