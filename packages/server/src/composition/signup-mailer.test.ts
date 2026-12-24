import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotificationsService } from "../domains/notifications/ports";
import { createSignupMailer, tenantAdminLoginUrl } from "./signup";

/**
 * The platform mailer shared by signup and the optional first-admin invite.
 *
 * The invite email is best-effort (a down transport must not lose a tenant), carries the tenant admin
 * login URL (`/login?redirect=%2Fadmin`) with "Forgot password" set-password guidance, and its link is
 * only logged when the explicit development flag is on — never in production. The result reports
 * `queued` (transport accepted), not delivery: the relay can still fail afterwards.
 */
const ENV_KEYS = [
  "PLATFORM_ORG_ID",
  "ONBOARDING_INVITE_LINK_LOG",
  "SIGNUP_VERIFICATION_LINK_LOG",
  "NODE_ENV",
] as const;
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

describe("createSignupMailer", () => {
  it("builds the first-admin login URL with the admin dashboard redirect", () => {
    expect(tenantAdminLoginUrl("https://{slug}.example.test", "yogastore")).toBe(
      "https://yogastore.example.test/login?redirect=%2Fadmin",
    );
  });

  it("sends the first-admin invite from the platform org with login URL and set-password guidance", async () => {
    setEnv({ PLATFORM_ORG_ID: "platform-org", ONBOARDING_INVITE_LINK_LOG: undefined });
    const service = notifications();
    const log = vi.fn();
    const mailer = createSignupMailer(service, log);

    const result = await mailer.sendFirstAdminInvite({
      to: "owner@example.test",
      slug: "yogastore",
      loginUrl: tenantAdminLoginUrl("https://{slug}.example.test", "yogastore"),
    });

    expect(result).toEqual({ queued: true });
    expect(service.enqueueEmail).toHaveBeenCalledWith(
      "platform-org",
      expect.objectContaining({ to: "owner@example.test" }),
    );
    const [, message] = service.enqueueEmail.mock.calls[0] as [
      string,
      { subject: string; html: string; text: string },
    ];
    expect(message.subject).toContain("yogastore");
    expect(message.html).toContain("https://yogastore.example.test/login?redirect=%2Fadmin");
    expect(message.text).toContain("https://yogastore.example.test/login?redirect=%2Fadmin");
    expect(message.html).toMatch(/Forgot password/);
    expect(message.text).toContain("Forgot password");
    // The link is not logged unless the explicit dev flag is on.
    expect(log).not.toHaveBeenCalledWith("onboarding.invite_link", expect.anything());
  });

  it("logs the invite link only with ONBOARDING_INVITE_LINK_LOG=1 outside production", async () => {
    setEnv({
      PLATFORM_ORG_ID: "platform-org",
      ONBOARDING_INVITE_LINK_LOG: "1",
      NODE_ENV: "test",
    });
    const log = vi.fn();
    const mailer = createSignupMailer(notifications(), log);

    await mailer.sendFirstAdminInvite({
      to: "owner@example.test",
      slug: "yogastore",
      loginUrl: tenantAdminLoginUrl("https://{slug}.example.test", "yogastore"),
    });

    expect(log).toHaveBeenCalledWith("onboarding.invite_link", {
      slug: "yogastore",
      url: "https://yogastore.example.test/login?redirect=%2Fadmin",
    });
  });

  it("never logs the invite link in production, even when the flag is set", async () => {
    setEnv({
      PLATFORM_ORG_ID: "platform-org",
      ONBOARDING_INVITE_LINK_LOG: "1",
      NODE_ENV: "production",
    });
    const log = vi.fn();
    const mailer = createSignupMailer(notifications(), log);

    await mailer.sendFirstAdminInvite({
      to: "owner@example.test",
      slug: "yogastore",
      loginUrl: tenantAdminLoginUrl("https://{slug}.example.test", "yogastore"),
    });

    expect(log).not.toHaveBeenCalledWith("onboarding.invite_link", expect.anything());
  });

  it("reports queued:false instead of throwing when the transport is unconfigured or skips", async () => {
    setEnv({ PLATFORM_ORG_ID: undefined, ONBOARDING_INVITE_LINK_LOG: undefined });
    const log = vi.fn();
    const unconfigured = createSignupMailer(undefined, log);
    await expect(
      unconfigured.sendFirstAdminInvite({
        to: "owner@example.test",
        slug: "yogastore",
        loginUrl: tenantAdminLoginUrl("https://{slug}.example.test", "yogastore"),
      }),
    ).resolves.toEqual({ queued: false });
    expect(log).toHaveBeenCalledWith("signup.mail_unconfigured", expect.anything());

    setEnv({ PLATFORM_ORG_ID: "platform-org" });
    const skipped = createSignupMailer(notifications(true), vi.fn());
    await expect(
      skipped.sendFirstAdminInvite({
        to: "owner@example.test",
        slug: "yogastore",
        loginUrl: tenantAdminLoginUrl("https://{slug}.example.test", "yogastore"),
      }),
    ).resolves.toEqual({ queued: false });
  });
});
