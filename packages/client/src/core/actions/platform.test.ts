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
  // The fresh 202 snapshot: only the first step is known yet.
  state: "pending" as const,
  steps: { directory: { status: "pending" as const } },
  invite: {
    email: "admin@example.com",
    status: "invited" as const,
    userId: "user-1",
    emailQueued: true,
  },
};

/** `GET /api/platform/tenants/:orgId/provisioning` fixture: current steps + confirmed default. */
const PROVISIONING_RECORD = {
  orgId: "org-1",
  slug: "acme",
  idempotencyKey: "onboard-key-123",
  state: "in_progress" as const,
  steps: {
    directory: { status: "done" as const, at: "2026-12-24T10:00:00.000Z" },
    identity: { status: "pending" as const },
    eval_account: { status: "pending" as const },
    layouts: { status: "pending" as const },
    site_locale: { status: "pending" as const },
    invite: { status: "done" as const },
  },
  defaultLocale: "fr-CA",
  requestedBy: "operator-1",
  attempts: 1,
  lastError: null,
  createdAt: "2026-12-24T10:00:00.000Z",
  updatedAt: "2026-12-24T10:00:00.000Z",
  finishedAt: null,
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
        if (url === "/api/platform/tenants/org-1/provisioning") return PROVISIONING_RECORD;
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
      orgId: "org-1",
      state: "in_progress",
      steps: PROVISIONING_RECORD.steps,
      invite: CREATE_RESULT.invite,
      slug: "acme",
      defaultLocale: "fr-CA",
      defaultLocaleConfirmed: true,
      provisioningReadFailed: false,
    });
    expect(result.createdAt).toEqual(expect.any(Number));
    expect(writes.get(ADMIN_STATE.platformOnboarding.loading)).toBe(false);
    expect(writes.get(ADMIN_STATE.platformOnboarding.error)).toBeNull();
    // The list is reloaded so the new tenant appears without a manual refresh.
    expect(apiMocks.apiFetchDataParsed).toHaveBeenCalledWith(
      "/api/platform/tenants",
      expect.anything(),
    );
    expect(apiMocks.apiFetchDataParsed).toHaveBeenCalledWith(
      "/api/platform/tenants/org-1/provisioning",
      expect.anything(),
    );
    expect(writes.get(ADMIN_STATE.platform.tenants)).toEqual([]);
  });

  it("omits inviteeEmail when it is blank", async () => {
    apiMocks.apiFetchDataParsed.mockImplementation(
      async (url: string, _schema: unknown, init?: RequestInit) => {
        if (url === "/api/platform/tenants" && init?.method === "POST") return CREATE_RESULT;
        if (url === "/api/platform/tenants/org-1/provisioning") {
          return { ...PROVISIONING_RECORD, defaultLocale: "en-US" };
        }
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

  it("falls back to the create snapshot + submitted default when the provisioning read fails", async () => {
    apiMocks.apiFetchDataParsed.mockImplementation(
      async (url: string, _schema: unknown, init?: RequestInit) => {
        if (url === "/api/platform/tenants" && init?.method === "POST") return CREATE_RESULT;
        if (url === "/api/platform/tenants/org-1/provisioning") {
          throw new Error("provisioning read failed");
        }
        if (url === "/api/platform/tenants") return { tenants: [] };
        throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
      },
    );
    const { writes, setState } = harness();

    await platformActions.createPlatformTenant(
      { slug: "acme", defaultLocale: "fr-CA", idempotencyKey: "onboard-key-123" },
      setState,
    );

    expect(writes.get(ADMIN_STATE.platformOnboarding.error)).toBeNull();
    expect(writes.get(ADMIN_STATE.platformOnboarding.result)).toMatchObject({
      orgId: "org-1",
      state: "pending",
      steps: { directory: { status: "pending" } },
      slug: "acme",
      defaultLocale: "fr-CA",
      defaultLocaleConfirmed: false,
      provisioningReadFailed: true,
    });
    expect(writes.get(ADMIN_STATE.platformOnboarding.loading)).toBe(false);
  });

  it("marks the submitted default unconfirmed when the provisioning read has no default", async () => {
    apiMocks.apiFetchDataParsed.mockImplementation(
      async (url: string, _schema: unknown, init?: RequestInit) => {
        if (url === "/api/platform/tenants" && init?.method === "POST") return CREATE_RESULT;
        if (url === "/api/platform/tenants/org-1/provisioning") {
          return { ...PROVISIONING_RECORD, defaultLocale: null };
        }
        if (url === "/api/platform/tenants") return { tenants: [] };
        throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
      },
    );
    const { writes, setState } = harness();

    await platformActions.createPlatformTenant(
      { slug: "acme", defaultLocale: "fr-CA", idempotencyKey: "onboard-key-123" },
      setState,
    );

    expect(writes.get(ADMIN_STATE.platformOnboarding.error)).toBeNull();
    expect(writes.get(ADMIN_STATE.platformOnboarding.result)).toMatchObject({
      orgId: "org-1",
      state: PROVISIONING_RECORD.state,
      steps: PROVISIONING_RECORD.steps,
      defaultLocale: "fr-CA",
      defaultLocaleConfirmed: false,
      provisioningReadFailed: false,
    });
  });

  it("refuses an incomplete create without calling the API or reloading the list", async () => {
    const { writes, setState } = harness();

    await platformActions.createPlatformTenant({ slug: "acme" }, setState);
    await platformActions.createPlatformTenant({ defaultLocale: "fr-CA" }, setState);
    // No generated fallback key: an absent/blank key must be refused, never silently invented.
    await platformActions.createPlatformTenant({ slug: "acme", defaultLocale: "fr-CA" }, setState);
    await platformActions.createPlatformTenant(
      { slug: "acme", defaultLocale: "fr-CA", idempotencyKey: "   " },
      setState,
    );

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
        emailQueued: true,
      })
      .mockResolvedValueOnce({ email: "owner@example.com", status: "failed" })
      .mockResolvedValueOnce({
        email: "owner@example.com",
        status: "invited",
        emailQueued: false,
      });
    const { writes, setState } = harness();

    await platformActions.invitePlatformTenant(
      { orgId: "org-1", email: "owner@example.com" },
      setState,
    );
    expect(writes.get(ADMIN_STATE.platform.notice)).toEqual({
      kind: "invited",
      email: "owner@example.com",
      emailQueued: true,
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

    await platformActions.invitePlatformTenant(
      { orgId: "org-1", email: "owner@example.com" },
      setState,
    );
    expect(writes.get(ADMIN_STATE.platform.notice)).toEqual({
      kind: "invited",
      email: "owner@example.com",
      emailQueued: false,
    });
  });

  it("starts the durable notification-template repair, polls its progress and stores its counts", async () => {
    apiMocks.apiFetchDataParsed
      .mockResolvedValueOnce({ runId: "run-1" })
      .mockResolvedValueOnce({
        runId: "run-1",
        state: "completed_with_failures",
        actorId: "operator-1",
        cursor: "tenant-3",
        processed: 5,
        examined: 3,
        ensured: 2,
        failed: 1,
        noRecord: 1,
        skipped: 1,
        lastError: null,
        createdAt: "2026-12-26T12:00:00.000Z",
        startedAt: "2026-12-26T12:00:01.000Z",
        updatedAt: "2026-12-26T12:00:02.000Z",
        finishedAt: "2026-12-26T12:00:02.000Z",
      })
      .mockResolvedValueOnce({ tenants: [] });
    const { writes, setState } = harness();

    await platformActions.repairPlatformNotificationTemplates({}, setState);

    expect(apiMocks.apiFetchDataParsed.mock.calls[0]?.[0]).toBe(
      "/api/platform/tenants/notification-templates/repair-runs",
    );
    expect(apiMocks.apiFetchDataParsed.mock.calls[0]?.[2]).toEqual({ method: "POST" });
    expect(apiMocks.apiFetchDataParsed.mock.calls[1]?.[0]).toBe(
      "/api/platform/tenants/notification-templates/repair-runs/run-1",
    );
    expect(writes.get(ADMIN_STATE.platform.notice)).toEqual({
      kind: "notificationTemplatesRepaired",
      examined: 3,
      skipped: 1,
      ensured: 2,
      failed: 1,
      noRecord: 1,
    });
  });

  it("leaves the progress notice on a bounded poll timeout instead of claiming completion", async () => {
    vi.useFakeTimers();
    try {
      apiMocks.apiFetchDataParsed.mockResolvedValueOnce({ runId: "run-1" }).mockResolvedValue({
        runId: "run-1",
        state: "running",
        actorId: "operator-1",
        cursor: "tenant-25",
        processed: 25,
        examined: 25,
        ensured: 25,
        failed: 0,
        noRecord: 0,
        skipped: 0,
        lastError: null,
        createdAt: "2026-12-26T12:00:00.000Z",
        startedAt: "2026-12-26T12:00:01.000Z",
        updatedAt: "2026-12-26T12:00:02.000Z",
        finishedAt: null,
      });
      const { writes, setState } = harness();

      const pending = platformActions.repairPlatformNotificationTemplates({}, setState);
      await vi.runAllTimersAsync();
      await pending;

      expect(writes.get(ADMIN_STATE.platform.notice)).toEqual({
        kind: "notificationTemplatesProgress",
        examined: 25,
        skipped: 0,
        ensured: 25,
        failed: 0,
        noRecord: 0,
      });
      expect(
        apiMocks.apiFetchDataParsed.mock.calls.some(
          (call) => call[0] === "/api/platform/tenants" && call[2] === undefined,
        ),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes the onboarding result from the provisioning record", async () => {
    apiMocks.apiFetchDataParsed.mockResolvedValue({
      ...PROVISIONING_RECORD,
      state: "ready",
      steps: {
        ...PROVISIONING_RECORD.steps,
        identity: { status: "done" },
        eval_account: { status: "done" },
        layouts: { status: "done" },
        site_locale: { status: "done" },
        invite: { status: "done" },
      },
      defaultLocale: "fr-CA",
    });
    const { writes, setState } = harness();

    await platformActions.refreshPlatformOnboarding({ orgId: "org-1" }, setState);

    expect(apiMocks.apiFetchDataParsed).toHaveBeenCalledWith(
      "/api/platform/tenants/org-1/provisioning",
      expect.anything(),
    );
    expect(writes.get(ADMIN_STATE.platformOnboarding.refreshed)).toMatchObject({
      orgId: "org-1",
      state: "ready",
      defaultLocale: "fr-CA",
    });
    expect(writes.get(ADMIN_STATE.platformOnboarding.refreshing)).toBe(false);
    expect(writes.get(ADMIN_STATE.platformOnboarding.refreshError)).toBeNull();
  });

  it("keeps the existing result on a refresh failure and refuses a blank org id", async () => {
    apiMocks.apiFetchDataParsed.mockRejectedValue(new Error("provisioning read failed"));
    const failed = harness();

    await platformActions.refreshPlatformOnboarding({ orgId: "org-1" }, failed.setState);

    expect(failed.writes.get(ADMIN_STATE.platformOnboarding.refreshError)).toBe(
      "provisioning read failed",
    );
    expect(failed.writes.get(ADMIN_STATE.platformOnboarding.refreshed)).toBeUndefined();
    expect(failed.writes.get(ADMIN_STATE.platformOnboarding.refreshing)).toBe(false);

    apiMocks.apiFetchDataParsed.mockClear();
    const blank = harness();
    await platformActions.refreshPlatformOnboarding({ orgId: "  " }, blank.setState);
    expect(apiMocks.apiFetchDataParsed).not.toHaveBeenCalled();
    expect(blank.writes.get(ADMIN_STATE.platformOnboarding.refreshError)).toBe(
      PLATFORM_ERROR_CODES.refresh,
    );
  });

  it("declares the extended create action in the catalog and keeps its platform-write capability", async () => {
    const { coreActionHandlers } = await import("./index");
    const { ACTION_PERMISSIONS } = await import("@noname/auth");
    expect(coreActionHandlers).toHaveProperty("createPlatformTenant");
    expect(coreActionHandlers).toHaveProperty("refreshPlatformOnboarding");
    expect(
      adminActionSchemas.refreshPlatformOnboarding.params.safeParse({ orgId: "org-1" }).success,
    ).toBe(true);
    expect(
      adminActionSchemas.refreshPlatformOnboarding.params.safeParse({ orgId: "" }).success,
    ).toBe(false);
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
