import { PERMISSIONS } from "@noname/auth";
import { adminActionSchemas } from "@noname/catalog";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const apiMocks = vi.hoisted(() => ({
  apiFetchDataParsed: vi.fn(),
  apiFetchVoid: vi.fn(),
}));

vi.mock("../../lib/api", () => apiMocks);

import { PLATFORM_ERROR_CODES, type PlatformOnboardingResult, platformActions } from "./platform";

const CREATE_RESULT = {
  orgId: "org-1",
  state: "in_progress" as const,
  steps: {
    directory: { status: "done" as const, at: "2026-12-24T10:00:00.000Z" },
    identity: { status: "pending" as const },
    eval_account: { status: "pending" as const },
    layouts: { status: "pending" as const },
    site_locale: { status: "pending" as const },
    invite: { status: "done" as const },
  },
  invite: {
    email: "admin@example.com",
    status: "invited" as const,
    userId: "user-1",
    emailDelivered: true,
  },
};

function harness() {
  const writes = new Map<string, unknown>();
  return {
    writes,
    setState: (path: string, value: unknown) => {
      writes.set(path, value);
    },
  };
}

beforeEach(() => {
  apiMocks.apiFetchDataParsed.mockReset();
  apiMocks.apiFetchVoid.mockReset();
});

describe("platform onboarding actions", () => {
  it("creates with slug, default locale, idempotency key and invitee, stores the typed result and reloads rows", async () => {
    apiMocks.apiFetchDataParsed.mockImplementation(
      async (url: string, _schema: unknown, init?: RequestInit) => {
        if (url === "/api/platform/tenants" && init?.method === "POST") return CREATE_RESULT;
        if (url === "/api/platform/tenants") return { tenants: [] };
        throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
      },
    );
    const { writes, setState } = harness();

    await platformActions.createPlatformTenant(
      {
        slug: " Acme ",
        defaultLocale: "fr-CA",
        idempotencyKey: "onboard-key-123",
        inviteeEmail: " admin@example.com ",
      },
      setState,
    );

    const createCall = apiMocks.apiFetchDataParsed.mock.calls.find(
      (call) => call[2]?.method === "POST",
    );
    expect(createCall?.[0]).toBe("/api/platform/tenants");
    expect(JSON.parse(String(createCall?.[2]?.body))).toEqual({
      slug: "acme",
      defaultLocale: "fr-CA",
      idempotencyKey: "onboard-key-123",
      inviteeEmail: "admin@example.com",
    });
    const result = writes.get(ADMIN_STATE.platformOnboarding.result) as PlatformOnboardingResult;
    expect(result).toMatchObject({
      ...CREATE_RESULT,
      slug: "acme",
      defaultLocale: "fr-CA",
    });
    expect(result.createdAt).toEqual(expect.any(Number));
    expect(writes.get(ADMIN_STATE.platformOnboarding.loading)).toBe(false);
    expect(writes.get(ADMIN_STATE.platformOnboarding.error)).toBeNull();
    // The list is reloaded so the new tenant appears without a manual refresh.
    expect(apiMocks.apiFetchDataParsed).toHaveBeenCalledWith(
      "/api/platform/tenants",
      expect.anything(),
    );
    expect(writes.get(ADMIN_STATE.platform.tenants)).toEqual([]);
  });

  it("omits inviteeEmail when it is blank", async () => {
    apiMocks.apiFetchDataParsed.mockImplementation(
      async (url: string, _schema: unknown, init?: RequestInit) => {
        if (url === "/api/platform/tenants" && init?.method === "POST") return CREATE_RESULT;
        return { tenants: [] };
      },
    );
    const { setState } = harness();

    await platformActions.createPlatformTenant(
      { slug: "acme", defaultLocale: "en-US", idempotencyKey: "onboard-key-123" },
      setState,
    );

    const createCall = apiMocks.apiFetchDataParsed.mock.calls.find(
      (call) => call[2]?.method === "POST",
    );
    expect(JSON.parse(String(createCall?.[2]?.body))).toEqual({
      slug: "acme",
      defaultLocale: "en-US",
      idempotencyKey: "onboard-key-123",
    });
  });

  it("refuses an incomplete create without calling the API or reloading the list", async () => {
    const { writes, setState } = harness();

    await platformActions.createPlatformTenant({ slug: "acme" }, setState);
    await platformActions.createPlatformTenant({ defaultLocale: "fr-CA" }, setState);

    expect(apiMocks.apiFetchDataParsed).not.toHaveBeenCalled();
    expect(writes.get(ADMIN_STATE.platformOnboarding.error)).toBe(
      PLATFORM_ERROR_CODES.invalidOnboarding,
    );
    expect(writes.get(ADMIN_STATE.platformOnboarding.result)).toBeNull();
    expect(writes.get(ADMIN_STATE.platformOnboarding.loading)).toBe(false);
  });

  it("reports a create failure through state without writing a result", async () => {
    apiMocks.apiFetchDataParsed.mockRejectedValue(new Error("That slug is already taken."));
    const { writes, setState } = harness();

    await platformActions.createPlatformTenant(
      { slug: "acme", defaultLocale: "fr-CA", idempotencyKey: "onboard-key-123" },
      setState,
    );

    expect(writes.get(ADMIN_STATE.platformOnboarding.error)).toBe("That slug is already taken.");
    expect(writes.get(ADMIN_STATE.platformOnboarding.result)).toBeNull();
    expect(writes.get(ADMIN_STATE.platformOnboarding.loading)).toBe(false);
  });

  it("falls back to the stable create-error code when the transport gives no message", async () => {
    apiMocks.apiFetchDataParsed.mockRejectedValue({});
    const { writes, setState } = harness();

    await platformActions.createPlatformTenant(
      { slug: "acme", defaultLocale: "fr-CA", idempotencyKey: "onboard-key-123" },
      setState,
    );

    expect(writes.get(ADMIN_STATE.platformOnboarding.error)).toBe(PLATFORM_ERROR_CODES.create);
  });

  it("surfaces a per-row invite result as invited or failed instead of always claiming success", async () => {
    apiMocks.apiFetchDataParsed
      .mockResolvedValueOnce({
        email: "owner@example.com",
        status: "invited",
        userId: "user-1",
        emailDelivered: true,
      })
      .mockResolvedValueOnce({ email: "owner@example.com", status: "failed" });
    const { writes, setState } = harness();

    await platformActions.invitePlatformTenant(
      { orgId: "org-1", email: "owner@example.com" },
      setState,
    );
    expect(writes.get(ADMIN_STATE.platform.notice)).toEqual({
      kind: "invited",
      email: "owner@example.com",
    });
    expect(apiMocks.apiFetchDataParsed.mock.calls[0]?.[0]).toBe(
      "/api/platform/tenants/org-1/invite",
    );

    await platformActions.invitePlatformTenant(
      { orgId: "org-1", email: "owner@example.com" },
      setState,
    );
    expect(writes.get(ADMIN_STATE.platform.notice)).toEqual({
      kind: "inviteFailed",
      email: "owner@example.com",
    });
  });

  it("declares the extended create action in the catalog and keeps its platform-write capability", async () => {
    const { coreActionHandlers } = await import("./index");
    const { ACTION_PERMISSIONS } = await import("@noname/auth");
    expect(coreActionHandlers).toHaveProperty("createPlatformTenant");
    expect(ACTION_PERMISSIONS.createPlatformTenant).toEqual({
      all: [PERMISSIONS.RELEASES_PLATFORM_WRITE],
    });
    const schema = adminActionSchemas.createPlatformTenant.params;
    expect(schema.safeParse({ slug: "acme" }).success).toBe(false);
    expect(schema.safeParse({ slug: "acme", defaultLocale: "fr-CA" }).success).toBe(false);
    expect(
      schema.safeParse({
        slug: "acme",
        defaultLocale: "fr-CA",
        idempotencyKey: "onboard-key-123",
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        slug: "acme",
        defaultLocale: "fr-CA",
        idempotencyKey: "onboard-key-123",
        inviteeEmail: "admin@example.com",
      }).success,
    ).toBe(true);
  });
});
