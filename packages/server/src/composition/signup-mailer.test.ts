import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotificationsService } from "../domains/notifications/ports";
import { createSignupMailer, signupOwnerSetPasswordPorts, tenantAdminLoginUrl } from "./signup";

/**
 * The signup mailer shared by verification and the "already have a site" branch.
 *
 * First-admin/signup-owner set-password mail now belongs to the shared auth mail composition
 * (`composition/auth-mail.ts`); this mailer keeps the verification flow and its dev-only link log. The owner
 * port binding pins the `/admin` redirect and the `signup_owner` sender flow at the composition seam.
 */
const ENV_KEYS = ["PLATFORM_ORG_ID", "SIGNUP_VERIFICATION_LINK_LOG", "NODE_ENV"] as const;
const saved = new Map<string, string | undefined>();

function setEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>) {
  for (const [key, value] of Object.entries(values)) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
});

function notifications(skipped = false) {
  const enqueueEmail = vi.fn(async () => (skipped ? { skipped: true } : { id: "mail-1" }));
  return { enqueueEmail } as unknown as NotificationsService & {
    enqueueEmail: ReturnType<typeof vi.fn>;
  };
}

describe("signup mailer", () => {
  it("builds the tenant admin login URL with the admin dashboard redirect", () => {
    expect(tenantAdminLoginUrl("https://{slug}.example.test", "yogastore")).toBe(
      "https://yogastore.example.test/login?redirect=%2Fadmin",
    );
  });

  it("sends the verification mail from the platform org and logs its link only with SIGNUP_VERIFICATION_LINK_LOG=1 outside production", async () => {
    setEnv({
      PLATFORM_ORG_ID: "platform-org",
      SIGNUP_VERIFICATION_LINK_LOG: undefined,
      NODE_ENV: "test",
    });
    const service = notifications();
    const log = vi.fn();
    const mailer = createSignupMailer(service, log);

    const result = await mailer.sendVerification({
      to: "owner@example.test",
      slug: "yogastore",
      url: "https://platform.example.test/signup?token=t-1",
    });

    expect(result).toEqual({ queued: true });
    expect(service.enqueueEmail).toHaveBeenCalledWith(
      "platform-org",
      expect.objectContaining({ to: "owner@example.test" }),
    );
    expect(log).not.toHaveBeenCalledWith("signup.verification_link", expect.anything());

    setEnv({ SIGNUP_VERIFICATION_LINK_LOG: "1", NODE_ENV: "development" });
    const devLog = vi.fn();
    const dev = createSignupMailer(service, devLog);
    await dev.sendVerification({
      to: "owner@example.test",
      slug: "yogastore",
      url: "https://platform.example.test/signup?token=t-2",
    });
    expect(devLog).toHaveBeenCalledWith("signup.verification_link", {
      url: "https://platform.example.test/signup?token=t-2",
    });
  });

  it("never logs the verification link in production, even when the flag is set", async () => {
    setEnv({
      PLATFORM_ORG_ID: "platform-org",
      SIGNUP_VERIFICATION_LINK_LOG: "1",
      NODE_ENV: "production",
    });
    const log = vi.fn();
    const mailer = createSignupMailer(notifications(), log);

    await mailer.sendVerification({
      to: "owner@example.test",
      slug: "yogastore",
      url: "https://platform.example.test/signup?token=t-1",
    });

    expect(log).not.toHaveBeenCalledWith("signup.verification_link", expect.anything());
  });

  it("reports queued:false instead of throwing when the transport is unconfigured or skips", async () => {
    setEnv({ PLATFORM_ORG_ID: undefined, SIGNUP_VERIFICATION_LINK_LOG: undefined });
    const log = vi.fn();
    const unconfigured = createSignupMailer(undefined, log);
    await expect(
      unconfigured.sendVerification({
        to: "owner@example.test",
        slug: "yogastore",
        url: "https://platform.example.test/signup?token=t-1",
      }),
    ).resolves.toEqual({ queued: false });
    expect(log).toHaveBeenCalledWith("signup.mail_unconfigured", expect.anything());

    setEnv({ PLATFORM_ORG_ID: "platform-org" });
    const skipped = createSignupMailer(notifications(true), vi.fn());
    await expect(
      skipped.sendAlreadyRegistered({
        to: "owner@example.test",
        loginUrl: "https://yogastore.example.test/login?redirect=%2Fadmin",
      }),
    ).resolves.toEqual({ queued: false });
  });
});

describe("signupOwnerSetPasswordPorts", () => {
  it("binds the shared issuer to the /admin invite redirect and the shared mailer to the signup_owner flow", async () => {
    const issue = vi.fn(async (input: { orgId: string; userId: string; slug: string }) => ({
      url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}&redirect=%2Fadmin`,
    }));
    const send = vi.fn(async () => ({ queued: true }));
    const ports = signupOwnerSetPasswordPorts({
      issuer: { issue },
      mail: { send },
    });

    const issued = await ports.ownerLink.issue({ orgId: "org-1", userId: "owner-1", slug: "acme" });
    expect(issue).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "owner-1",
      slug: "acme",
      redirect: "/admin",
    });
    expect(issued.url).toContain("redirect=%2Fadmin");

    await expect(
      ports.ownerMail.send({
        orgId: "org-1",
        userId: "owner-1",
        to: "owner@example.test",
        slug: "acme",
        url: issued.url,
      }),
    ).resolves.toEqual({ queued: true });
    expect(send).toHaveBeenCalledWith({
      flow: "signup_owner",
      orgId: "org-1",
      userId: "owner-1",
      to: "owner@example.test",
      slug: "acme",
      url: issued.url,
    });
  });
});
