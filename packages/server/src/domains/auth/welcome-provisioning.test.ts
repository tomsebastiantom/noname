import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  notificationEmailContentType,
  welcomeNotificationTemplate,
} from "@noname/notification-defaults";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "../notifications/preferences";
import { createNotificationsService } from "../notifications/service";
import { createNotificationTemplatesEnsurer } from "../tenant-registry/provisioning/notification-templates";
import { createIdentityService } from "./identity-service";

/**
 * D-034 end to end at the service seam: a fresh tenant whose notification templates were provisioned from
 * the shared defaults can queue the Team-invite welcome through the real notifications service, while the
 * branded set-password mail is still sent separately. A tenant without those defaults now gets a typed
 * warning on the invite result instead of a silent catch.
 */
const mocks = vi.hoisted(() => ({
  inviteHumanUser: vi.fn(),
  upsertUserTeamRole: vi.fn(),
}));

vi.mock("../../kernel/auth/zitadel/authorizations", () => ({
  teamRoleAssignments: vi.fn(),
  upsertUserTeamRole: (...args: unknown[]) => mocks.upsertUserTeamRole(...args),
  upsertUserProjectRoles: vi.fn(),
}));

vi.mock("./adapters/zitadel/users", () => ({
  inviteHumanUser: (...args: unknown[]) => mocks.inviteHumanUser(...args),
  listOrgUsers: vi.fn(),
  findUserIdByEmail: vi.fn(),
  registerHumanUser: vi.fn(),
  setPasswordWithVerificationCode: vi.fn(),
  clearUserAvatar: vi.fn(),
  deactivateUser: vi.fn(),
  reactivateUser: vi.fn(),
  removeTotpFactor: vi.fn(),
  updateUserDisplayName: vi.fn(),
  writeUserAvatar: vi.fn(),
  requestPasswordResetCode: vi.fn(),
  passwordResetUrlTemplate: vi.fn(),
  requestPasswordResetEmail: vi.fn(),
}));

vi.mock("../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectId: () => "project-1",
}));

type Row = {
  id: string;
  orgId: string;
  type: string;
  environment: "live" | "preview";
  status: "draft" | "published";
  revision: number;
  data: Record<string, unknown>;
};

function contentStore() {
  const types = new Map<string, unknown>();
  const rows: Row[] = [];
  const contentTypes = {
    get: vi.fn(async (orgId: string, name: string) =>
      types.has(`${orgId}:${name}`)
        ? { id: "ct-1", orgId, name, schema: types.get(`${orgId}:${name}`) }
        : null,
    ),
    create: vi.fn(async (orgId: string, name: string, schema: unknown) => {
      types.set(`${orgId}:${name}`, schema);
      return { id: "ct-1", orgId, name, schema };
    }),
  };
  const content = {
    findById: vi.fn(
      async (orgId: string, id: string) =>
        rows.find((row) => row.orgId === orgId && row.id === id) ?? null,
    ),
    findByType: vi.fn(async (orgId: string, type: string) =>
      rows.filter((row) => row.orgId === orgId && row.type === type),
    ),
    listEntriesPage: vi.fn(
      async (orgId: string, type: string, request: { limit: number; cursor: string | null }) => {
        const live = rows.filter((row) => row.orgId === orgId && row.type === type);
        const start = request.cursor ? Number(request.cursor.replace("cursor-", "")) : 0;
        const items = live.slice(start, start + request.limit);
        const end = start + items.length;
        return { items, nextCursor: end < live.length ? `cursor-${end}` : null };
      },
    ),
    resolve: vi.fn(async (orgId: string, type: string, id: string) => {
      const row = rows.find(
        (candidate) => candidate.orgId === orgId && candidate.type === type && candidate.id === id,
      );
      return row?.status === "published" ? row.data : null;
    }),
    create: vi.fn(async (orgId: string, type: string, data: Record<string, unknown>) => {
      const row: Row = {
        id: `doc-${rows.length + 1}`,
        orgId,
        type,
        environment: "live",
        status: "draft",
        revision: 1,
        data: { ...data },
      };
      rows.push(row);
      return row;
    }),
    publish: vi.fn(async (_orgId: string, _type: string, id: string) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) throw new Error(`missing row ${id}`);
      row.status = "published";
      row.revision += 1;
      return { entry: row, publishedLocales: ["en-US"], sharedPublished: true };
    }),
  };
  return { types, rows, contentTypes, content };
}

type NotificationsHarness = ReturnType<typeof notificationsHarness>;

function notificationsHarness(content: unknown) {
  const deliveries: Array<Record<string, unknown>> = [];
  const add = vi.fn(async () => ({ id: "job-1" }));
  const storage = {
    findDeliveryByIdempotency: vi.fn(async () => null),
    insertDelivery: vi.fn(async (input: Record<string, unknown>) => {
      deliveries.push(input);
      return { ...input, createdAt: new Date() };
    }),
    markDeliveryQueued: vi.fn(async () => undefined),
    getPreferences: vi.fn(async (orgId: string, userId: string) => ({
      orgId,
      userId,
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
      updatedAt: new Date(),
    })),
    insertInboxItem: vi.fn(),
    listDeviceTokens: vi.fn(async () => []),
  };
  const service = createNotificationsService({
    secrets: {
      resolveCommsCredentials: vi.fn(async () => ({
        provider: "resend" as const,
        apiKey: "re_test",
        fromEmail: "noreply@example.com",
      })),
    } as never,
    storage: storage as never,
    queue: (() => ({ add })) as never,
    content: content as never,
  });
  return { service, deliveries, add, storage };
}

const tenantSettings = {
  get: vi.fn(async () => ({
    id: "ts-1",
    orgId: "org-1",
    slug: "yogastore",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: {},
  })),
  upsert: vi.fn(),
  resolveStoreSlug: vi.fn(),
};

function identity(
  notifications: NotificationsHarness,
  overrides: { issue?: ReturnType<typeof vi.fn>; send?: ReturnType<typeof vi.fn> } = {},
) {
  const issue =
    overrides.issue ??
    vi.fn(async (input: { orgId: string; userId: string; slug: string }) => ({
      url: `https://${input.slug}.example.test/login?userID=${input.userId}&code=CODE123&orgID=${input.orgId}&redirect=%2Fadmin`,
    }));
  const send = overrides.send ?? vi.fn(async () => ({ queued: true }));
  const service = createIdentityService({
    tenantSettings: tenantSettings as never,
    assets: {} as never,
    content: { findByType: vi.fn() },
    avatarPointers: {} as never,
    avatarStorage: {} as never,
    notifications: notifications.service,
    contacts: { upsertContact: vi.fn(async () => ({ id: "contact-1" })) } as never,
    setPasswordLinks: { issuer: { issue }, mail: { send } } as never,
  });
  return { service, issue, send };
}

describe("provisioned welcome template in the Team-invite flow", () => {
  beforeEach(() => {
    mocks.inviteHumanUser.mockReset();
    mocks.upsertUserTeamRole.mockReset();
    mocks.inviteHumanUser.mockResolvedValue({ userId: "user-new-1" });
    mocks.upsertUserTeamRole.mockResolvedValue(undefined);
  });

  it("queues both the welcome notification and the set-password mail for a provisioned tenant", async () => {
    const store = contentStore();
    const ensure = createNotificationTemplatesEnsurer(async (_orgId, work) =>
      work({ contentTypes: store.contentTypes as never, content: store.content as never }),
    );
    const report = await ensure("org-1");
    expect(report).toMatchObject({ contentType: "created", welcome: "created" });
    expect(store.types.get(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`)).toEqual(
      notificationEmailContentType,
    );
    expect(store.rows[0]).toMatchObject({
      status: "published",
      data: welcomeNotificationTemplate,
    });

    const notifications = notificationsHarness(store.content);
    const auth = identity(notifications);

    const result = await auth.service.inviteTeamUser("org-1", {
      email: "new@example.com",
      givenName: "Sam",
      familyName: "Lee",
      role: "editor",
    });

    expect(result).toEqual({ userId: "user-new-1" });
    expect(notifications.deliveries).toHaveLength(1);
    expect(notifications.deliveries[0]).toMatchObject({
      orgId: "org-1",
      userId: "user-new-1",
      channel: "email",
      toAddress: "new@example.com",
      subject: "Welcome",
      trigger: "welcome",
      templateId: "welcome",
      idempotencyKey: "welcome:user-new-1",
    });
    expect(notifications.add).toHaveBeenCalledTimes(1);
    expect(notifications.add).toHaveBeenCalledWith(
      "send",
      expect.objectContaining({ orgId: "org-1" }),
      expect.objectContaining({ jobId: "comms_org-1_welcome_user-new-1" }),
    );
    expect(auth.send).toHaveBeenCalledWith({
      flow: "team_invite",
      orgId: "org-1",
      to: "new@example.com",
      slug: "yogastore",
      url: "https://yogastore.example.test/login?userID=user-new-1&code=CODE123&orgID=org-1&redirect=%2Fadmin",
      userId: "user-new-1",
    });
  });

  it("reports a typed warning and queues no welcome when the tenant has no template", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = contentStore();
    const notifications = notificationsHarness(store.content);
    const auth = identity(notifications);

    const result = await auth.service.inviteTeamUser("org-1", {
      email: "new@example.com",
      role: "editor",
    });

    expect(result).toEqual({
      userId: "user-new-1",
      warnings: [
        {
          code: "WELCOME_TEMPLATE_MISSING",
          message: expect.stringContaining("no published welcome notification template"),
        },
      ],
    });
    expect(notifications.deliveries).toHaveLength(0);
    expect(notifications.add).not.toHaveBeenCalled();
    // The essential set-password mail is unaffected by the welcome warning.
    expect(auth.send).toHaveBeenCalledTimes(1);
  });
});
