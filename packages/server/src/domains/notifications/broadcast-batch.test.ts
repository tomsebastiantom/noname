import { agentTaskCompleteEmailSpec } from "@noname/fixtures/notifications";
import { describe, expect, it, vi } from "vitest";
import type { NotificationsStorage } from "./adapters/postgres";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "./preferences";
import { createNotificationsService } from "./service";

const ORG = "org-1";

/**
 * The worker path. This is what `comms-broadcast-worker` calls, and it is where an unbound
 * `this.notify` would silently turn every send into a failure — the batch would report
 * `sent: 0, failed: n` and the broadcast would "finish" having messaged nobody.
 */
function buildService(
  options: { recipients: string[]; templateExists?: boolean; missing?: string[] } = {
    recipients: ["u1", "u2"],
  },
) {
  const add = vi.fn(async () => ({ id: "job-1" }));
  const queue = { add } as unknown as { add: typeof add };

  const record = vi.fn(async () => undefined);
  const broadcastRow = {
    id: "b1",
    orgId: ORG,
    audienceKey: "newsletter",
    trigger: "welcome",
    variables: { tone: "warm" },
    recipients: options.recipients,
    cursor: options.recipients.length,
    status: "running",
    total: options.recipients.length,
    sent: 0,
    skipped: 0,
    failed: 0,
    error: null,
  };

  const content = {
    findById: vi.fn(),
    listEntriesPage: vi.fn(async () => ({
      items:
        options.templateExists === false
          ? []
          : [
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
    findContactByUserId: vi.fn(async (_orgId: string, userId: string) =>
      options.missing?.includes(userId)
        ? null
        : {
            id: `c-${userId}`,
            orgId: ORG,
            userId,
            email: `${userId}@example.com`,
            phone: null,
          },
    ),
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
      userId: "u1",
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
      updatedAt: new Date(),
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
      upsertContact: vi.fn(async () => ({ id: "c-u1" })),
      findContactByUserId: storage.findContactByUserId,
      findContactByAddress: vi.fn(async () => null),
      recordContactEvent: vi.fn(async () => undefined),
    } as never,
    broadcasts: {
      create: vi.fn(),
      get: vi.fn(),
      claim: vi.fn(async () => ({
        recipients: options.recipients,
        done: true,
        orgId: ORG,
        trigger: broadcastRow.trigger,
        variables: broadcastRow.variables,
      })),
      record,
    },
  });

  return { service, add, record };
}

describe("broadcast batch (worker path)", () => {
  it("delivers every recipient in the batch through the bound notify", async () => {
    const { service, add, record } = buildService();

    const progress = await service.runBroadcastBatch("b1", 10);

    expect(progress).toEqual({ done: true, sent: 2, skipped: 0, failed: 0 });
    expect(add).toHaveBeenCalledTimes(2);
    expect(add.mock.calls.map((call) => (call[2] as { jobId?: string }).jobId)).toEqual([
      `comms_${ORG}_broadcast_b1_u1`,
      `comms_${ORG}_broadcast_b1_u2`,
    ]);
    expect(record).toHaveBeenCalledWith("b1", { sent: 2, skipped: 0, failed: 0 }, { done: true });
  });

  it("counts a send failure without abandoning the rest of the batch", async () => {
    const { service, record } = buildService({
      recipients: ["u1", "u2"],
      templateExists: false,
    });

    const progress = await service.runBroadcastBatch("b1", 10);

    // Both fail (no template), and the failure is reported rather than swallowed.
    expect(progress).toEqual({ done: true, sent: 0, skipped: 0, failed: 2 });
    expect(record).toHaveBeenCalledWith("b1", { sent: 0, skipped: 0, failed: 2 }, { done: true });
  });

  it("skips a recipient with no address and still sends the rest", async () => {
    const { service, add } = buildService({ recipients: ["u1", "u2"], missing: ["u2"] });

    const progress = await service.runBroadcastBatch("b1", 10);

    expect(progress).toEqual({ done: true, sent: 1, skipped: 1, failed: 0 });
    expect(add).toHaveBeenCalledTimes(1);
  });
});
