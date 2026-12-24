import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProvisioningInviteMailer, ProvisioningRecord, ProvisioningService } from "../ports";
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

function mailer(): ProvisioningInviteMailer & { sendFirstAdminInvite: ReturnType<typeof vi.fn> } {
  return {
    // The real composition builds `{storeOrigin}/login?redirect=%2Fadmin`; the fake mirrors that shape.
    loginUrl: (slug) => `https://${slug}.example.test/login?redirect=%2Fadmin`,
    sendFirstAdminInvite: vi.fn(async () => ({ queued: true })),
  };
}

function app(
  options: {
    start?: ReturnType<typeof vi.fn>;
    invite?: ReturnType<typeof vi.fn>;
    get?: ReturnType<typeof vi.fn>;
    audit?: ReturnType<typeof vi.fn>;
    inviteMailer?: ProvisioningInviteMailer;
    currentSlug?: (orgId: string) => Promise<string | null>;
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
  const audit = options.audit ?? vi.fn(async () => undefined);
  const provisioning = { start, invite, get } as unknown as ProvisioningService;
  const root = new Hono();
  root.route(
    "/api/platform/tenants",
    createTenantProvisioningRoutes(provisioning, audit, options.inviteMailer, options.currentSlug),
  );
  return { root, start, invite, get, audit };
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

  it("invites the optional first admin, sends the invite email, and reports the result", async () => {
    const inviteMail = mailer();
    const { root, invite, audit } = app({ inviteMailer: inviteMail });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "fr-CA",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "Owner@Example.test",
    });

    expect(response.status).toBe(202);
    expect(invite).toHaveBeenCalledWith("org-1", "Owner@Example.test");
    expect(inviteMail.sendFirstAdminInvite).toHaveBeenCalledWith({
      to: "Owner@Example.test",
      slug: "yogastore",
      loginUrl: "https://yogastore.example.test/login?redirect=%2Fadmin",
    });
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
    inviteMail.sendFirstAdminInvite.mockResolvedValueOnce({ queued: false });
    const { root, start } = app({ inviteMailer: inviteMail });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    expect(start).toHaveBeenCalledTimes(1);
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
    inviteMail.sendFirstAdminInvite.mockRejectedValueOnce(new Error("queue down"));
    const { root, invite } = app({ inviteMailer: inviteMail });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    expect(invite).toHaveBeenCalledTimes(1);
    const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
    expect(payload.data.invite).toEqual({
      email: "owner@example.test",
      status: "invited",
      userId: "owner-1",
      emailQueued: false,
    });
  });

  it("reports emailQueued:false when the invite is attempted with no mail transport wired", async () => {
    const { root, invite, audit } = app();

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(202);
    expect(invite).toHaveBeenCalledTimes(1);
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
    const { root } = app({
      inviteMailer: inviteMail,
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
    expect(inviteMail.sendFirstAdminInvite).toHaveBeenCalledWith({
      to: "owner@example.test",
      slug: "renamed-site",
      loginUrl: "https://renamed-site.example.test/login?redirect=%2Fadmin",
    });
  });

  it("uses the current slug for a per-row invite resend and reports emailQueued:false with no mailer", async () => {
    const inviteMail = mailer();
    const { root } = app({
      inviteMailer: inviteMail,
      currentSlug: vi.fn(async () => "renamed-site"),
    });
    const renamed = await post(
      root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );
    expect(renamed.status).toBe(200);
    expect(inviteMail.sendFirstAdminInvite).toHaveBeenCalledWith({
      to: "owner@example.test",
      slug: "renamed-site",
      loginUrl: "https://renamed-site.example.test/login?redirect=%2Fadmin",
    });

    const noMailer = app();
    const notQueued = await post(
      noMailer.root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );
    expect(notQueued.status).toBe(200);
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
      const { root } = app({
        inviteMailer: inviteMail,
        currentSlug: vi.fn(async () => null),
      });
      const created = await post(root, {
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        inviteeEmail: "owner@example.test",
      });
      expect(created.status).toBe(202);
      expect(inviteMail.sendFirstAdminInvite).toHaveBeenLastCalledWith({
        to: "owner@example.test",
        slug: "yogastore",
        loginUrl: "https://yogastore.example.test/login?redirect=%2Fadmin",
      });

      const resent = await post(
        root,
        { email: "owner@example.test" },
        "/api/platform/tenants/org-1/invite",
      );
      expect(resent.status).toBe(200);
      expect(inviteMail.sendFirstAdminInvite).toHaveBeenCalledTimes(2);
      expect(inviteMail.sendFirstAdminInvite).toHaveBeenLastCalledWith({
        to: "owner@example.test",
        slug: "yogastore",
        loginUrl: "https://yogastore.example.test/login?redirect=%2Fadmin",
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
      const { root } = app({
        inviteMailer: inviteMail,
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
      expect(inviteMail.sendFirstAdminInvite).toHaveBeenLastCalledWith({
        to: "owner@example.test",
        slug: "yogastore",
        loginUrl: "https://yogastore.example.test/login?redirect=%2Fadmin",
      });

      const resent = await post(
        root,
        { email: "owner@example.test" },
        "/api/platform/tenants/org-1/invite",
      );
      expect(resent.status).toBe(200);
      expect(inviteMail.sendFirstAdminInvite).toHaveBeenCalledTimes(2);
      expect(inviteMail.sendFirstAdminInvite).toHaveBeenLastCalledWith({
        to: "owner@example.test",
        slug: "yogastore",
        loginUrl: "https://yogastore.example.test/login?redirect=%2Fadmin",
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
    const { root, start, invite } = app({
      invite: vi.fn(async () => {
        throw new Error("IdP user create failed");
      }),
      inviteMailer: inviteMail,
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
    // No mail is attempted when the account itself could not be ensured.
    expect(inviteMail.sendFirstAdminInvite).not.toHaveBeenCalled();
    const payload = (await response.json()) as { data: { orgId: string; invite: unknown } };
    expect(payload.data.orgId).toBe("org-1");
    expect(payload.data.invite).toEqual({ email: "owner@example.test", status: "failed" });
  });

  it("does not resend the invite mail on an idempotent create replay that already invited the same address", async () => {
    const inviteMail = mailer();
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
    });

    const response = await post(root, {
      slug: "yogastore",
      defaultLocale: "en-US",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });

    expect(response.status).toBe(200);
    expect(invite).not.toHaveBeenCalled();
    expect(inviteMail.sendFirstAdminInvite).not.toHaveBeenCalled();
    const payload = (await response.json()) as { data: { invite: Record<string, unknown> } };
    expect(payload.data.invite).toEqual({
      email: "owner@example.test",
      status: "invited",
      userId: "owner-1",
    });
  });

  it("sends a fresh invite email when the operator explicitly calls the invite route (resend), even if already invited", async () => {
    const inviteMail = mailer();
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
    });

    const response = await post(
      root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );

    expect(response.status).toBe(200);
    expect(invite).toHaveBeenCalledWith("org-1", "owner@example.test");
    expect(inviteMail.sendFirstAdminInvite).toHaveBeenCalledTimes(1);
    expect(inviteMail.sendFirstAdminInvite).toHaveBeenCalledWith({
      to: "owner@example.test",
      slug: "yogastore",
      loginUrl: "https://yogastore.example.test/login?redirect=%2Fadmin",
    });
  });

  it("answers the invite result from the separate invite route and 404s for an unknown tenant", async () => {
    const inviteMail = mailer();
    const { root } = app({ inviteMailer: inviteMail });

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

    const missing = app({ get: vi.fn(async () => null) });
    const notFound = await post(
      missing.root,
      { email: "owner@example.test" },
      "/api/platform/tenants/org-1/invite",
    );
    expect(notFound.status).toBe(404);
  });
});
