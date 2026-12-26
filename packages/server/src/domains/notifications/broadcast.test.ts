import { agentTaskCompleteEmailSpec } from "@noname/fixtures/notifications";
import { describe, expect, it, vi } from "vitest";
import type { NotificationsStorage } from "./adapters/postgres";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "./preferences";
import { createNotificationsService } from "./service";

const ORG = "org-1";

function buildService(overrides: {
  members: string[];
  contacts: Record<string, { email: string | null; phone: string | null }>;
  notify?: ReturnType<typeof vi.fn>;
}) {
  const add = vi.fn(async () => ({ id: "job-1" }));
  const queue = { add } as unknown as { add: typeof add };

  const content = {
    findById: vi.fn(),
    listEntriesPage: vi.fn(async () => ({
      items: [
        {
          id: "tpl-1",
          orgId: ORG,
          type: "notification_email",
          environment: "live",
          key: "tpl-1",
          status: "published",
          data: { template_key: "welcome" },
        },
      ],
      nextCursor: null,
    })),
    resolve: vi.fn(async () => ({
      template_key: "welcome",
      subject: "Hello",
      spec: agentTaskCompleteEmailSpec,
      category: "transactional",
    })),
  };

  const storage = {
    findContactByUserId: vi.fn(async (_orgId: string, userId: string) => {
      const contact = overrides.contacts[userId];
      return contact ? { id: `c-${userId}`, email: contact.email, phone: contact.phone } : null;
    }),
    // A fake of NotificationsStorage must implement the whole port; this is the marker the outbox relay reconciles (SRV-CM-03).
    markDeliveryQueued: vi.fn(async () => undefined),
    insertDelivery: vi.fn(async (input: Record<string, unknown>) => ({
      ...input,
      createdAt: new Date(),
      sentAt: null,
      providerMessageId: null,
      error: null,
      attemptCount: 0,
    })),
    findDeliveryByIdempotency: vi.fn(async () => null),
    getPreferences: vi.fn(async () => ({
      orgId: ORG,
      userId: "user-1",
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
      updatedAt: new Date(),
    })),
    insertInboxItem: vi.fn(async (input: Record<string, unknown>) => ({
      row: {
        ...input,
        idempotencyKey: input.idempotencyKey ?? null,
        readAt: null,
        createdAt: new Date(),
      },
      duplicate: false,
    })),
    listDeviceTokens: vi.fn(async () => []),
  };

  const service = createNotificationsService({
    secrets: {
      resolveCommsCredentials: vi.fn(async () => ({
        provider: "resend" as const,
        apiKey: "re_test",
        fromEmail: "noreply@example.com",
      })),
    },
    storage: storage as unknown as NotificationsStorage,
    queue: (() => queue) as never,
    content,
    contacts: {
      findContactByUserId: storage.findContactByUserId,
      upsertContact: vi.fn(async () => ({ id: "c-1" })),
      recordContactEvent: vi.fn(async () => undefined),
    } as never,
    listAudienceMembers: async () => overrides.members,
  });

  return { service, add };
}

describe("broadcast to an audience", () => {
  it("messages every reachable member and reports the counts", async () => {
    const { service, add } = buildService({
      members: ["u1", "u2"],
      contacts: {
        u1: { email: "one@example.com", phone: null },
        u2: { email: "two@example.com", phone: null },
      },
    });

    const result = await service.broadcast(ORG, {
      audienceKey: "newsletter",
      trigger: "welcome",
    });

    expect(result).toMatchObject({ recipients: 2, sent: 2, skipped: 0, failed: 0 });
    expect(result.broadcastId).toBeTruthy();
    expect(add).toHaveBeenCalledTimes(2);
  });

  it("skips a member with no address instead of failing the broadcast", async () => {
    const { service } = buildService({
      members: ["u1", "u2"],
      contacts: {
        u1: { email: "one@example.com", phone: null },
        u2: { email: null, phone: null },
      },
    });

    const result = await service.broadcast(ORG, {
      audienceKey: "newsletter",
      trigger: "welcome",
    });

    expect(result).toMatchObject({ recipients: 2, sent: 1, skipped: 1, failed: 0 });
  });

  it("uses one idempotency key per recipient so a retried broadcast cannot double-send", async () => {
    const { service, add } = buildService({
      members: ["u1", "u2"],
      contacts: {
        u1: { email: "one@example.com", phone: null },
        u2: { email: "two@example.com", phone: null },
      },
    });

    const result = await service.broadcast(ORG, { audienceKey: "a", trigger: "welcome" });
    const jobIds = add.mock.calls.map((call) => (call[2] as { jobId?: string } | undefined)?.jobId);
    expect(jobIds).toEqual([
      `comms_${ORG}_broadcast_${result.broadcastId}_u1`,
      `comms_${ORG}_broadcast_${result.broadcastId}_u2`,
    ]);
  });

  it("refuses to broadcast when audiences are not wired", async () => {
    const service = createNotificationsService({
      secrets: { resolveCommsCredentials: vi.fn() },
      storage: {} as never,
      queue: (() => ({ add: vi.fn() })) as never,
      content: { findById: vi.fn(), listEntriesPage: vi.fn(), resolve: vi.fn() },
    });

    const err = await service
      .broadcast(ORG, { audienceKey: "a", trigger: "welcome" })
      .catch((error: unknown) => error);
    expect((err as Error)?.constructor?.name).toBe("ServiceUnavailableError");
  });
});
