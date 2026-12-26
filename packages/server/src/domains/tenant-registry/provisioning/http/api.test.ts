import { Hono } from "hono";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { SetPasswordLinkIssuer } from "../../../auth";
import type { NotificationTemplateRepairRunStatus } from "../notification-template-repair";
import type { NotificationTemplateRepairSummary } from "../notification-templates";
import {
  invitedUserId,
  type ProvisioningInviteMailer,
  type ProvisioningRecord,
  type ProvisioningService,
} from "../ports";
import { createTenantProvisioningRoutes } from "./api";

/**
 * Creation must not accept a slug the settings write will refuse, and it must not accept a tenant
 * without an explicit site default.
 *
 * The old local regex here was a second spelling of the shape rule (it allowed `a--b`), and it never
 * checked the reserved vocabulary at all — so `admin` could be provisioned and then fail to save. The
 * route now applies the shared shape rule and the shared reservation check, and requires a supported
 * `defaultLocale`; both are validated before `start` ever runs (so no IdP org is created on a bad
 * request).
 */
const { requirePlatformOperatorMock } = vi.hoisted(() => ({
  requirePlatformOperatorMock: vi.fn(),
}));

vi.mock("../../../auth/http/middleware", async () => {
  const actual = await vi.importActual<typeof import("../../../auth/http/middleware")>(
    "../../../auth/http/middleware",
  );
  return { ...actual, requirePlatformOperator: requirePlatformOperatorMock };
});

function record(overrides: Partial<ProvisioningRecord> = {}): ProvisioningRecord {
  return {
    orgId: "org-1",
    slug: "yogastore",
    defaultLocale: "en-US",
    idempotencyKey: "idem-12345678",
    state: "pending",
    steps: { directory: { status: "pending" } },
    requestedBy: "operator-1",
    attempts: 0,
    lastError: null,
    createdAt: new Date("2026-12-24T00:00:00Z"),
    updatedAt: new Date("2026-12-24T00:00:00Z"),
    finishedAt: null,
    ...overrides,
  };
}

function mailer(): ProvisioningInviteMailer & {
  sendFirstAdminSetPassword: ReturnType<typeof vi.fn>;
} {
  return {
    sendFirstAdminSetPassword: vi.fn(async () => ({ queued: true })),
  };
}

function issuer(): SetPasswordLinkIssuer & { issue: ReturnType<typeof vi.fn> } {
  return {
    issue: vi.fn(async (input: { orgId: string; userId: string; slug: string }) => ({
      url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}&redirect=%2Fadmin`,
    })),
  };
}

type InviteAuditFn = (input: {
  action: string;
  actorId: string;
  subjectId?: string;
  metadata?: Record<string, unknown>;
}) => Promise<void>;

function app(
  options: {
    start?: ReturnType<typeof vi.fn>;
    invite?: ReturnType<typeof vi.fn>;
    get?: ReturnType<typeof vi.fn>;
    audit?: Mock<InviteAuditFn>;
    inviteMailer?: ReturnType<typeof mailer>;
    /** Omit the mail transport entirely (the "no mailer wired" case). */
    noMailer?: boolean;
    setPasswordLink?: SetPasswordLinkIssuer & { issue: ReturnType<typeof vi.fn> };
    currentSlug?: (orgId: string) => Promise<string | null>;
    repairNotificationTemplates?: () => Promise<NotificationTemplateRepairSummary>;
    startNotificationTemplateRepair?: (input: {
      actorId: string;
    }) => Promise<{ runId: string; created: boolean }>;
    getNotificationTemplateRepairRun?: (
      runId: string,
    ) => Promise<NotificationTemplateRepairRunStatus | null>;
  } = {},
) {
  const start = options.start ?? vi.fn(async () => ({ record: record(), created: true }));
  const invite =
    options.invite ??
    vi.fn(async (orgId: string, email: string) =>
      record({
        orgId,
        steps: {
          directory: { status: "done" },
          invite: { status: "done", detail: { userId: "owner-1", email } },
        },
      }),
    );
  const get = options.get ?? vi.fn(async () => record());
  const audit = options.audit ?? vi.fn<InviteAuditFn>(async () => undefined);
  const inviteMail = options.inviteMailer ?? mailer();
  const setPasswordLink = options.setPasswordLink ?? issuer();
  const provisioning = { start, invite, get } as unknown as ProvisioningService;
  const root = new Hono();
  root.route(
    "/api/platform/tenants",
    createTenantProvisioningRoutes({
      provisioning,
      audit,
      ...(options.noMailer ? {} : { inviteMailer: inviteMail }),
      setPasswordLink,
      ...(options.currentSlug ? { resolveCurrentSlug: options.currentSlug } : {}),
      ...(options.repairNotificationTemplates
        ? { repairNotificationTemplates: options.repairNotificationTemplates }
        : {}),
      ...(options.startNotificationTemplateRepair
        ? { startNotificationTemplateRepair: options.startNotificationTemplateRepair }
        : {}),
      ...(options.getNotificationTemplateRepairRun
        ? { getNotificationTemplateRepairRun: options.getNotificationTemplateRepairRun }
        : {}),
    }),
  );
  return { root, start, invite, get, audit, inviteMail, setPasswordLink };
}

function post(root: Hono, body: unknown, path = "/api/platform/tenants") {
  return root.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("tenant provisioning slug rules", () => {
  beforeEach(() => {
    requirePlatformOperatorMock.mockReset();
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_write"],
    });
  });

  it.each([
    ["admin", "a reserved infrastructure label"],
    ["www", "a reserved infrastructure label"],
    ["a--b", "not the shared shape rule"],
    ["platform", "the operator console"],
    ["Platform", "the operator console after normalization"],
    [" platform ", "the operator console after normalization"],
    ["  admin  ", "a reserved label after normalization"],
  ])("refuses %s (%s) instead of creating a tenant that cannot save", async (slug) => {
    const { root, start } = app();

    const response = await post(root, {
      slug,
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
    });

    expect(response.status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });

  it("normalizes a mixed-case/whitespace slug once before start, record, directory and invite link", async () => {
    const { root, start } = app();

    const response = await post(root, {
      slug: "  YogaStore  ",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
    });

    expect(response.status).toBe(202);
    expect(start).toHaveBeenCalledWith({
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      requestedBy: "operator-1",
    });
  });

  it("requires a supported site default before creating anything", async () => {
    const { root, start } = app();
    for (const body of [
      { slug: "yogastore", idempotencyKey: "idem-12345678" },
      { slug: "yogastore", defaultLocale: "sv-SE", idempotencyKey: "idem-12345678" },
      { slug: "yogastore", defaultLocale: "en", idempotencyKey: "idem-12345678" },
      // The dead `seed` flag was removed; strict parsing refuses it instead of silently ignoring it.
      { slug: "yogastore", defaultLocale: "en-US", idempotencyKey: "idem-12345678", seed: true },
      {
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        inviteeEmail: "not-an-email",
      },
    ]) {
      const response = await post(root, body);
      expect(response.status).toBe(400);
    }
    expect(start).not.toHaveBeenCalled();
  });

  it("still creates an ordinary tenant with the explicit default and a typed 202 result", async () => {
    const { root, start } = app();

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "fr-ca",
      idempotencyKey: "idem-12345678",
    });

    expect(response.status).toBe(202);
    const payload = (await response.json()) as { data: Record<string, unknown> };
    expect(payload.data).toMatchObject({
      orgId: "org-1",
      state: "pending",
      steps: { directory: { status: "pending" } },
    });
    expect(payload.data).not.toHaveProperty("invite");
    expect(start).toHaveBeenCalledWith({
      slug: "yogastore",
      defaultLocale: "fr-CA",
      idempotencyKey: "idem-12345678",
      requestedBy: "operator-1",
    });
  });

  it("answers 200 on an idempotent replay", async () => {
    const { root } = app({
      start: vi.fn(async () => ({ record: record({ state: "ready" }), created: false })),
    });
    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: { state: string } }).data.state).toBe("ready");
  });
});

describe("platform onboarding invitee", () => {
  beforeEach(() => {
    requirePlatformOperatorMock.mockReset();
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_write"],
    });
  });

  it("invites the optional first admin, issues a returnCode link (redirect /admin), sends the branded invite email, and reports the result", async () => {
    const inviteMail = mailer();
    const setPasswordLink = issuer();
    const { root, invite, audit } = app({ inviteMailer: inviteMail, setPasswordLink });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "fr-CA",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "Owner@Example.test",
    });

    expect(response.status).toBe(202);
    expect(invite).toHaveBeenCalledWith("org-1", "Owner@Example.test");
    // Grant → human → ORG_OWNER → roles (provisioning.invite) completed before the code was requested.
    expect(setPasswordLink.issue).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "owner-1",
      slug: "yogastore",
      redirect: "/admin",
    });
    const issued = await setPasswordLink.issue.mock.results[0]?.value;
    expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenCalledWith({
      orgId: "org-1",
      to: "Owner@Example.test",
      slug: "yogastore",
      url: issued.url,
      userId: "owner-1",
    });
    expect(issued.url).toContain("userID=owner-1");
    expect(issued.url).toContain("redirect=%2Fadmin");
    const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
    expect(payload.data.invite).toEqual({
      email: "Owner@Example.test",
      status: "invited",
      userId: "owner-1",
      emailQueued: true,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "platform.tenant.invited",
        actorId: "operator-1",
        subjectId: "org-1",
      }),
    );
  });

  it("reports emailQueued:false when the transport cannot enqueue, without losing the tenant", async () => {
    const inviteMail = mailer();
    inviteMail.sendFirstAdminSetPassword.mockResolvedValueOnce({ queued: false });
    const { root, start, setPasswordLink } = app({ inviteMailer: inviteMail });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    expect(start).toHaveBeenCalledTimes(1);
    // The link was still issued; only the transport refused to accept the message.
    expect(setPasswordLink.issue).toHaveBeenCalledTimes(1);
    const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
    expect(payload.data.invite).toEqual({
      email: "owner@example.test",
      status: "invited",
      userId: "owner-1",
      emailQueued: false,
    });
  });

  it("reports emailQueued:false when the enqueue throws, instead of failing the invite", async () => {
    const inviteMail = mailer();
    inviteMail.sendFirstAdminSetPassword.mockRejectedValueOnce(new Error("queue down"));
    const { root, invite, setPasswordLink } = app({ inviteMailer: inviteMail });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    expect(invite).toHaveBeenCalledTimes(1);
    expect(setPasswordLink.issue).toHaveBeenCalledTimes(1);
    const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
    expect(payload.data.invite).toEqual({
      email: "owner@example.test",
      status: "invited",
      userId: "owner-1",
      emailQueued: false,
    });
  });

  it("reports emailQueued:false when the invite is attempted with no mail transport wired", async () => {
    const { root, invite, audit, inviteMail, setPasswordLink } = app({ noMailer: true });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    expect(invite).toHaveBeenCalledTimes(1);
    // The link is still issued (a dev stack can log it); no transport accepted a message.
    expect(setPasswordLink.issue).toHaveBeenCalledTimes(1);
    expect(inviteMail.sendFirstAdminSetPassword).not.toHaveBeenCalled();
    const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
    expect(payload.data.invite).toEqual({
      email: "owner@example.test",
      status: "invited",
      userId: "owner-1",
      emailQueued: false,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ emailQueued: false }),
      }),
    );
  });

  it("uses the tenant's current slug for the invite link after a rename (record slug is stale)", async () => {
    const inviteMail = mailer();
    const setPasswordLink = issuer();
    const { root } = app({
      inviteMailer: inviteMail,
      setPasswordLink,
      // A site-domain rename updated tenant_settings/directory but not the provisioning record.
      currentSlug: vi.fn(async () => "renamed-site"),
    });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    expect(setPasswordLink.issue).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "owner-1",
      slug: "renamed-site",
      redirect: "/admin",
    });
    const issued = await setPasswordLink.issue.mock.results[0]?.value;
    expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenCalledWith({
      orgId: "org-1",
      to: "owner@example.test",
      slug: "renamed-site",
      url: issued.url,
      userId: "owner-1",
    });
    expect(issued.url).toContain("https://renamed-site.example.test/login?");
  });

  it("uses the current slug for a per-row invite resend and reports emailQueued:false with no mailer", async () => {
    const inviteMail = mailer();
    const setPasswordLink = issuer();
    const { root } = app({
      inviteMailer: inviteMail,
      setPasswordLink,
      currentSlug: vi.fn(async () => "renamed-site"),
    });
    const renamed = await post(
      root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );
    expect(renamed.status).toBe(200);
    expect(setPasswordLink.issue).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "owner-1",
      slug: "renamed-site",
      redirect: "/admin",
    });
    const issued = await setPasswordLink.issue.mock.results[0]?.value;
    expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenCalledWith({
      orgId: "org-1",
      to: "owner@example.test",
      slug: "renamed-site",
      url: issued.url,
      userId: "owner-1",
    });

    const noMailer = app({ noMailer: true });
    const notQueued = await post(
      noMailer.root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );
    expect(notQueued.status).toBe(200);
    expect(noMailer.setPasswordLink.issue).toHaveBeenCalledTimes(1);
    expect(await notQueued.json()).toMatchObject({
      data: {
        email: "owner@example.test",
        status: "invited",
        userId: "owner-1",
        emailQueued: false,
      },
    });
  });

  it("falls back to the record slug and logs when resolveCurrentSlug returns null (create and resend)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const inviteMail = mailer();
      const setPasswordLink = issuer();
      const { root } = app({
        inviteMailer: inviteMail,
        setPasswordLink,
        currentSlug: vi.fn(async () => null),
      });
      const created = await post(root, {
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        inviteeEmail: "owner@example.test",
      });
      expect(created.status).toBe(202);
      expect(setPasswordLink.issue).toHaveBeenLastCalledWith({
        orgId: "org-1",
        userId: "owner-1",
        slug: "yogastore",
        redirect: "/admin",
      });
      const firstIssued = await setPasswordLink.issue.mock.results[0]?.value;
      expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenLastCalledWith({
        orgId: "org-1",
        to: "owner@example.test",
        slug: "yogastore",
        url: firstIssued.url,
        userId: "owner-1",
      });

      const resent = await post(
        root,
        { email: "owner@example.test" },
        "/api/platform/tenants/org-1/invite",
      );
      expect(resent.status).toBe(200);
      expect(setPasswordLink.issue).toHaveBeenCalledTimes(2);
      const secondIssued = await setPasswordLink.issue.mock.results[1]?.value;
      expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenCalledTimes(2);
      expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenLastCalledWith({
        orgId: "org-1",
        to: "owner@example.test",
        slug: "yogastore",
        url: secondIssued.url,
        userId: "owner-1",
      });
      expect(warn).toHaveBeenCalledWith(
        "[onboarding] current slug lookup returned none; using the provisioning record slug",
        { orgId: "org-1" },
      );
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("falls back to the record slug and logs when resolveCurrentSlug rejects (create and resend)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const inviteMail = mailer();
      const setPasswordLink = issuer();
      const { root } = app({
        inviteMailer: inviteMail,
        setPasswordLink,
        currentSlug: vi.fn(async () => {
          throw new Error("settings store unavailable");
        }),
      });
      const created = await post(root, {
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        inviteeEmail: "owner@example.test",
      });
      expect(created.status).toBe(202);
      expect(setPasswordLink.issue).toHaveBeenLastCalledWith({
        orgId: "org-1",
        userId: "owner-1",
        slug: "yogastore",
        redirect: "/admin",
      });
      const firstIssued = await setPasswordLink.issue.mock.results[0]?.value;
      expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenLastCalledWith({
        orgId: "org-1",
        to: "owner@example.test",
        slug: "yogastore",
        url: firstIssued.url,
        userId: "owner-1",
      });

      const resent = await post(
        root,
        { email: "owner@example.test" },
        "/api/platform/tenants/org-1/invite",
      );
      expect(resent.status).toBe(200);
      expect(setPasswordLink.issue).toHaveBeenCalledTimes(2);
      const secondIssued = await setPasswordLink.issue.mock.results[1]?.value;
      expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenCalledTimes(2);
      expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenLastCalledWith({
        orgId: "org-1",
        to: "owner@example.test",
        slug: "yogastore",
        url: secondIssued.url,
        userId: "owner-1",
      });
      expect(warn).toHaveBeenCalledWith(
        "[onboarding] current slug lookup failed; using the provisioning record slug",
        { orgId: "org-1", error: "Error" },
      );
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses an invitee that is the operator's own email when the operator email is resolvable", async () => {
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_write"],
      email: "Operator@Example.test",
    });
    const { root, start, invite } = app({ inviteMailer: mailer() });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      // Case/whitespace-insensitive match against the normalized operator email.
      inviteeEmail: "  operator@example.test ",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ details: { field: "inviteeEmail" } });
    expect(start).not.toHaveBeenCalled();
    expect(invite).not.toHaveBeenCalled();
  });

  it("allows an invitee that differs from the operator email, and treats an unresolvable operator email as advisory", async () => {
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_write"],
      email: "operator@example.test",
    });
    const resolved = app({ inviteMailer: mailer() });
    const different = await post(resolved.root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });
    expect(different.status).toBe(202);
    expect(resolved.invite).toHaveBeenCalledWith("org-1", "owner@example.test");

    // Operator email not resolvable (no claim, IDP lookup unavailable): advisory only — create still works.
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_write"],
      email: null,
    });
    const advisory = app({ inviteMailer: mailer() });
    const unresolvable = await post(advisory.root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "operator@example.test",
    });
    expect(unresolvable.status).toBe(202);
    expect(advisory.invite).toHaveBeenCalledWith("org-1", "operator@example.test");
  });

  it("reports a failed invite without losing the tenant", async () => {
    const inviteMail = mailer();
    const setPasswordLink = issuer();
    const { root, start, invite } = app({
      invite: vi.fn(async () => {
        throw new Error("IdP user create failed");
      }),
      inviteMailer: inviteMail,
      setPasswordLink,
    });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    expect(start).toHaveBeenCalledTimes(1);
    expect(invite).toHaveBeenCalledTimes(1);
    // No code and no mail are requested when the account itself could not be ensured.
    expect(setPasswordLink.issue).not.toHaveBeenCalled();
    expect(inviteMail.sendFirstAdminSetPassword).not.toHaveBeenCalled();
    const payload = (await response.json()) as { data: { orgId: string; invite: unknown } };
    expect(payload.data.orgId).toBe("org-1");
    expect(payload.data.invite).toEqual({ email: "owner@example.test", status: "failed" });
  });

  it("does not resend the invite mail on an idempotent create replay that already invited the same address", async () => {
    const inviteMail = mailer();
    const setPasswordLink = issuer();
    const { root, invite } = app({
      start: vi.fn(async () => ({
        record: record({
          state: "ready",
          steps: {
            directory: { status: "done" },
            invite: { status: "done", detail: { userId: "owner-1", email: "owner@example.test" } },
          },
        }),
        created: false,
      })),
      inviteMailer: inviteMail,
      setPasswordLink,
    });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(200);
    expect(invite).not.toHaveBeenCalled();
    // Prior result returned: no second code, no second mail.
    expect(setPasswordLink.issue).not.toHaveBeenCalled();
    expect(inviteMail.sendFirstAdminSetPassword).not.toHaveBeenCalled();
    const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
    expect(payload.data.invite).toEqual({
      email: "owner@example.test",
      status: "invited",
      userId: "owner-1",
    });
  });

  it("sends a fresh invite email when the operator explicitly calls the invite route (resend), even if already invited", async () => {
    const inviteMail = mailer();
    const setPasswordLink = issuer();
    const { root, invite } = app({
      get: vi.fn(async () =>
        record({
          state: "ready",
          steps: {
            invite: { status: "done", detail: { userId: "owner-1", email: "owner@example.test" } },
          },
        }),
      ),
      inviteMailer: inviteMail,
      setPasswordLink,
    });

    const response = await post(
      root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );

    expect(response.status).toBe(200);
    expect(invite).toHaveBeenCalledWith("org-1", "owner@example.test");
    expect(setPasswordLink.issue).toHaveBeenCalledTimes(1);
    expect(setPasswordLink.issue).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "owner-1",
      slug: "yogastore",
      redirect: "/admin",
    });
    const issued = await setPasswordLink.issue.mock.results[0]?.value;
    expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenCalledTimes(1);
    expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenCalledWith({
      orgId: "org-1",
      to: "owner@example.test",
      slug: "yogastore",
      url: issued.url,
      userId: "owner-1",
    });
  });

  it("answers the invite result from the separate invite route and 404s for an unknown tenant", async () => {
    const inviteMail = mailer();
    const setPasswordLink = issuer();
    const { root } = app({ inviteMailer: inviteMail, setPasswordLink });

    const invited = await post(
      root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );
    expect(invited.status).toBe(200);
    expect(await invited.json()).toMatchObject({
      data: {
        email: "owner@example.test",
        status: "invited",
        userId: "owner-1",
        emailQueued: true,
      },
    });
    expect(setPasswordLink.issue).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "owner-1",
      slug: "yogastore",
      redirect: "/admin",
    });
    expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenCalledTimes(1);

    const missing = app({ get: vi.fn(async () => null) });
    const notFound = await post(
      missing.root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );
    expect(notFound.status).toBe(404);
  });

  it("orders invite before code, then mail at the HTTP layer (grant→human→ORG_OWNER→roles run inside provisioning.invite, covered by L89)", async () => {
    const order: string[] = [];
    const inviteMail = mailer();
    inviteMail.sendFirstAdminSetPassword.mockImplementationOnce(async () => {
      order.push("mail");
      return { queued: true };
    });
    const setPasswordLink = issuer();
    setPasswordLink.issue.mockImplementationOnce(
      async (input: { orgId: string; userId: string; slug: string }) => {
        order.push("code");
        return {
          url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}&redirect=%2Fadmin`,
        };
      },
    );
    const { root } = app({
      invite: vi.fn(async (orgId: string, email: string) => {
        order.push("invite");
        return record({
          orgId,
          steps: {
            directory: { status: "done" },
            invite: { status: "done", detail: { userId: "owner-1", email } },
          },
        });
      }),
      inviteMailer: inviteMail,
      setPasswordLink,
    });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    // This layer observes `provisioning.invite` → issuer → mailer. The grant→human→ORG_OWNER→roles ordering
    // inside `provisioning.invite` is L89's (`provisioning/service.ts` tests), not observable from the mocked port.
    expect(order).toEqual(["invite", "code", "mail"]);
    expect(setPasswordLink.issue).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "owner-1",
      slug: "yogastore",
      redirect: "/admin",
    });
  });

  it("reports an existing INITIAL user failure as status failed with no code and no mail", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const inviteMail = mailer();
      const setPasswordLink = issuer();
      const { root, invite, audit } = app({
        invite: vi.fn(async () => {
          throw new Error(
            "user owner@example.test is INITIAL; run `pnpm platform:repair-first-admins` to convert it",
          );
        }),
        inviteMailer: inviteMail,
        setPasswordLink,
      });

      const response = await post(root, {
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        inviteeEmail: "owner@example.test",
      });

      expect(response.status).toBe(202);
      expect(invite).toHaveBeenCalledTimes(1);
      expect(setPasswordLink.issue).not.toHaveBeenCalled();
      expect(inviteMail.sendFirstAdminSetPassword).not.toHaveBeenCalled();
      const payload = (await response.json()) as { data: { invite: unknown } };
      expect(payload.data.invite).toEqual({ email: "owner@example.test", status: "failed" });
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: { orgId: "org-1", email: "owner@example.test", status: "failed" },
        }),
      );
      expect(warn).toHaveBeenCalledWith("[onboarding] first-admin invite failed", {
        orgId: "org-1",
        error: "Error",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("reports status invited + emailQueued:false and sends no mail when the code request fails after roles exist", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const inviteMail = mailer();
      const setPasswordLink = issuer();
      setPasswordLink.issue.mockRejectedValueOnce(
        new Error("ZITADEL v2 /users/owner-1/password_reset → 503: unavailable"),
      );
      const { root, invite, audit } = app({
        inviteMailer: inviteMail,
        setPasswordLink,
      });

      const response = await post(root, {
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        inviteeEmail: "owner@example.test",
      });

      expect(response.status).toBe(202);
      expect(invite).toHaveBeenCalledTimes(1);
      expect(setPasswordLink.issue).toHaveBeenCalledTimes(1);
      expect(inviteMail.sendFirstAdminSetPassword).not.toHaveBeenCalled();
      const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
      expect(payload.data.invite).toEqual({
        email: "owner@example.test",
        status: "invited",
        userId: "owner-1",
        emailQueued: false,
      });
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ status: "invited", emailQueued: false }),
        }),
      );
      expect(warn).toHaveBeenCalledWith(
        "[onboarding] set-password link issue failed; account and roles kept",
        { orgId: "org-1", error: "Error" },
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("never guesses a user id: an invite step with no userId gets no code/mail and reports emailQueued:false", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const inviteMail = mailer();
      const setPasswordLink = issuer();
      const { root } = app({
        invite: vi.fn(async (orgId: string, email: string) =>
          record({
            orgId,
            steps: {
              directory: { status: "done" },
              invite: { status: "done", detail: { email } },
            },
          }),
        ),
        inviteMailer: inviteMail,
        setPasswordLink,
      });

      const response = await post(root, {
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        inviteeEmail: "owner@example.test",
      });

      expect(response.status).toBe(202);
      expect(setPasswordLink.issue).not.toHaveBeenCalled();
      expect(inviteMail.sendFirstAdminSetPassword).not.toHaveBeenCalled();
      const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
      expect(payload.data.invite).toEqual({
        email: "owner@example.test",
        status: "invited",
        emailQueued: false,
      });
      expect(warn).toHaveBeenCalledWith(
        "[onboarding] invite step completed without a user id; no set-password link issued",
        { orgId: "org-1" },
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("requests a new code on each explicit resend (invalidating the previous link) and mails the new one", async () => {
    const firstUrl =
      "https://yogastore.example.test/login?userID=owner-1&code=OLD111&orgID=org-1&redirect=%2Fadmin";
    const secondUrl =
      "https://yogastore.example.test/login?userID=owner-1&code=NEW222&orgID=org-1&redirect=%2Fadmin";
    const inviteMail = mailer();
    const setPasswordLink = issuer();
    setPasswordLink.issue
      .mockResolvedValueOnce({ url: firstUrl })
      .mockResolvedValueOnce({ url: secondUrl });
    const { root, invite } = app({
      get: vi.fn(async () =>
        record({
          state: "ready",
          steps: {
            invite: { status: "done", detail: { userId: "owner-1", email: "owner@example.test" } },
          },
        }),
      ),
      inviteMailer: inviteMail,
      setPasswordLink,
    });

    const first = await post(
      root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );
    const second = await post(
      root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    // Two fresh calls: invite + a new code each time; a new returnCode invalidates the previous link.
    expect(invite).toHaveBeenCalledTimes(2);
    expect(setPasswordLink.issue).toHaveBeenCalledTimes(2);
    expect(setPasswordLink.issue).toHaveBeenNthCalledWith(1, {
      orgId: "org-1",
      userId: "owner-1",
      slug: "yogastore",
      redirect: "/admin",
    });
    expect(setPasswordLink.issue).toHaveBeenNthCalledWith(2, {
      orgId: "org-1",
      userId: "owner-1",
      slug: "yogastore",
      redirect: "/admin",
    });
    expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenNthCalledWith(1, {
      orgId: "org-1",
      to: "owner@example.test",
      slug: "yogastore",
      url: firstUrl,
      userId: "owner-1",
    });
    expect(inviteMail.sendFirstAdminSetPassword).toHaveBeenNthCalledWith(2, {
      orgId: "org-1",
      to: "owner@example.test",
      slug: "yogastore",
      url: secondUrl,
      userId: "owner-1",
    });
    expect(firstUrl).not.toBe(secondUrl);
  });
});

describe("notification template repair route (D-034)", () => {
  beforeEach(() => {
    requirePlatformOperatorMock.mockReset();
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_write"],
    });
  });

  it("runs the idempotent existing-tenant repair and audits its counts", async () => {
    const audit = vi.fn<InviteAuditFn>(async () => undefined);
    const repair = vi.fn(async () => ({
      examined: 2,
      skipped: 0,
      ensured: 2,
      failed: 0,
      noRecord: 0,
      results: [
        {
          orgId: "org-1",
          slug: "yogastore",
          ok: true,
          stepRecorded: true,
          report: {
            contentType: "created" as const,
            welcome: "created" as const,
            missing: [],
            conflicts: [],
          },
        },
      ],
    }));
    const { root } = app({ audit, repairNotificationTemplates: repair });

    const response = await post(root, {}, "/api/platform/tenants/notification-templates/repair");

    expect(response.status).toBe(200);
    expect(repair).toHaveBeenCalledTimes(1);
    const payload = (await response.json()) as {
      data: { examined: number; ensured: number; failed: number };
    };
    expect(payload.data).toMatchObject({ examined: 2, ensured: 2, failed: 0 });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "platform.tenants.notification_templates_repaired",
        actorId: "operator-1",
        metadata: {
          examined: 2,
          skipped: 0,
          ensured: 2,
          failed: 0,
          noRecord: 0,
        },
      }),
    );
    const audited = audit.mock.calls[0]?.[0] as { metadata?: Record<string, unknown> };
    expect(audited.metadata).not.toHaveProperty("results");
  });

  it("answers 403 when the operator lacks platform write, without running the repair", async () => {
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: [],
    });
    const repair = vi.fn(async () => ({
      examined: 0,
      skipped: 0,
      ensured: 0,
      failed: 0,
      noRecord: 0,
      results: [],
    }));
    const { root } = app({ repairNotificationTemplates: repair });

    const response = await post(root, {}, "/api/platform/tenants/notification-templates/repair");

    expect(response.status).toBe(403);
    expect(repair).not.toHaveBeenCalled();
  });

  it("answers 503 instead of pretending to repair when the ensurer is not configured", async () => {
    const { root } = app();

    const response = await post(root, {}, "/api/platform/tenants/notification-templates/repair");

    expect(response.status).toBe(503);
  });
});

const REPAIR_RUN_ID = "00000000-0000-4000-8000-000000000001";

function repairRunStatus(
  overrides: Partial<NotificationTemplateRepairRunStatus> = {},
): NotificationTemplateRepairRunStatus {
  return {
    runId: REPAIR_RUN_ID,
    state: "running",
    actorId: "operator-1",
    cursor: "tenant-050",
    processed: 75,
    examined: 75,
    ensured: 74,
    failed: 1,
    noRecord: 0,
    skipped: 0,
    lastError: null,
    createdAt: "2026-12-26T12:00:00.000Z",
    startedAt: "2026-12-26T12:00:01.000Z",
    updatedAt: "2026-12-26T12:00:02.000Z",
    finishedAt: null,
    ...overrides,
  };
}

describe("durable notification template repair run routes (D-034 residual b)", () => {
  beforeEach(() => {
    requirePlatformOperatorMock.mockReset();
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_write"],
    });
  });

  it("answers 202 with the run id and audits only the bounded run summary", async () => {
    const audit = vi.fn<InviteAuditFn>(async () => undefined);
    const start = vi.fn(async () => ({ runId: REPAIR_RUN_ID, created: true }));
    const { root } = app({ audit, startNotificationTemplateRepair: start });

    const response = await post(
      root,
      {},
      "/api/platform/tenants/notification-templates/repair-runs",
    );

    expect(response.status).toBe(202);
    expect(start).toHaveBeenCalledWith({ actorId: "operator-1" });
    expect(await response.json()).toEqual({ data: { runId: REPAIR_RUN_ID } });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "platform.tenants.notification_templates_repair_started",
        actorId: "operator-1",
        metadata: { runId: REPAIR_RUN_ID, reused: false },
      }),
    );
    expect(audit.mock.calls[0]?.[0]).not.toHaveProperty("subjectId");
  });

  it("returns the active run on a double click instead of starting a second estate walk", async () => {
    const audit = vi.fn<InviteAuditFn>(async () => undefined);
    const start = vi
      .fn()
      .mockResolvedValueOnce({ runId: REPAIR_RUN_ID, created: true })
      .mockResolvedValueOnce({ runId: REPAIR_RUN_ID, created: false });
    const { root } = app({ audit, startNotificationTemplateRepair: start });

    const first = await post(root, {}, "/api/platform/tenants/notification-templates/repair-runs");
    const second = await post(root, {}, "/api/platform/tenants/notification-templates/repair-runs");

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(await first.json()).toEqual({ data: { runId: REPAIR_RUN_ID } });
    expect(await second.json()).toEqual({ data: { runId: REPAIR_RUN_ID } });
    expect(audit.mock.calls[1]?.[0]).toMatchObject({
      metadata: { runId: REPAIR_RUN_ID, reused: true },
    });
  });

  it("answers 403 without platform write for start, and 403 for a non-operator status read", async () => {
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: [],
    });
    const start = vi.fn(async () => ({ runId: REPAIR_RUN_ID, created: true }));
    const get = vi.fn(async () => repairRunStatus());
    const { root } = app({
      startNotificationTemplateRepair: start,
      getNotificationTemplateRepairRun: get,
    });
    const forbiddenStart = await post(
      root,
      {},
      "/api/platform/tenants/notification-templates/repair-runs",
    );
    expect(forbiddenStart.status).toBe(403);
    expect(start).not.toHaveBeenCalled();

    requirePlatformOperatorMock.mockResolvedValue(new Response("Forbidden", { status: 403 }));
    const forbiddenGet = await root.request(
      `/api/platform/tenants/notification-templates/repair-runs/${REPAIR_RUN_ID}`,
    );
    expect(forbiddenGet.status).toBe(403);
    expect(get).not.toHaveBeenCalled();
  });

  it("answers 503 when the durable repair composition is not configured", async () => {
    const { root } = app();
    const start = await post(root, {}, "/api/platform/tenants/notification-templates/repair-runs");
    const status = await root.request(
      `/api/platform/tenants/notification-templates/repair-runs/${REPAIR_RUN_ID}`,
    );
    expect(start.status).toBe(503);
    expect(status.status).toBe(503);
  });

  it("returns the durable run progress contract and 404s an unknown or malformed run id", async () => {
    const get = vi.fn(async (runId: string) =>
      runId === REPAIR_RUN_ID ? repairRunStatus() : null,
    );
    const { root } = app({ getNotificationTemplateRepairRun: get });

    const response = await root.request(
      `/api/platform/tenants/notification-templates/repair-runs/${REPAIR_RUN_ID}`,
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { data: NotificationTemplateRepairRunStatus };
    expect(payload.data).toEqual(repairRunStatus());
    expect(payload.data).toMatchObject({
      runId: REPAIR_RUN_ID,
      state: "running",
      cursor: "tenant-050",
      processed: 75,
      examined: 75,
      ensured: 74,
      failed: 1,
    });

    const unknown = await root.request(
      "/api/platform/tenants/notification-templates/repair-runs/00000000-0000-4000-8000-000000000999",
    );
    expect(unknown.status).toBe(404);
    const malformed = await root.request(
      "/api/platform/tenants/notification-templates/repair-runs/not-a-uuid",
    );
    expect(malformed.status).toBe(404);
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe("invitedUserId", () => {
  it("reads the string user id from the invite step detail and refuses non-string/absent detail", () => {
    expect(
      invitedUserId(record({ steps: { invite: { status: "done", detail: { userId: "u-1" } } } })),
    ).toBe("u-1");
    expect(
      invitedUserId(record({ steps: { invite: { status: "done", detail: { userId: 42 } } } })),
    ).toBeUndefined();
    expect(invitedUserId(record({ steps: { invite: { status: "failed" } } }))).toBeUndefined();
    expect(invitedUserId(record())).toBeUndefined();
  });
});
