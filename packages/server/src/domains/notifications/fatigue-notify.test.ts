import { agentTaskCompleteEmailSpec } from "@noname/fixtures/notifications";
import { describe, expect, it, vi } from "vitest";
import type { NotificationsStorage } from "./adapters/postgres";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "./preferences";
import { createNotificationsService } from "./service";

const ORG = "org-1";
const USER = "user-1";

function buildService(options: {
  category: "marketing" | "transactional";
  allowed: boolean;
  gateMode?: "observe" | "enforce";
}) {
  const add = vi.fn(async () => ({ id: "job-1" }));
  const queue = { add } as unknown as { add: typeof add };
  const contact = { id: "contact-1", email: "jane@example.com", phone: null, timezone: null };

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
      category: options.category,
    })),
  };

  const recordContactEvent = vi.fn(async () => undefined);
  const storage = {
    // A fake of NotificationsStorage implements the whole port; the marker is what the relay reconciles (SRV-CM-03).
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
      userId: USER,
      preferences: {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        categories: { marketing: true, operational: true },
      },
      updatedAt: new Date(),
    })),
    listDeviceTokens: vi.fn(async () => []),
  };

  const fatigue = vi.fn(async () => ({ allowed: options.allowed, count: 4, limit: 3 }));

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
    tenantSettings: options.gateMode
      ? ({
          get: vi.fn(async () => ({
            slug: "yogastore",
            integrations: { comms: { gateMode: options.gateMode } },
          })),
        } as never)
      : undefined,
    contacts: {
      upsertContact: vi.fn(async () => contact),
      findContactByUserId: vi.fn(async () => contact),
      findContactByAddress: vi.fn(async () => contact),
      recordContactEvent,
    } as never,
    fatigue,
  });

  return { service, add, fatigue, recordContactEvent };
}

const input = {
  trigger: "welcome",
  to: "jane@example.com",
  userId: USER,
};

describe("per-recipient frequency cap", () => {
  it("skips marketing past the daily cap and records why", async () => {
    const { service, add, recordContactEvent } = buildService({
      category: "marketing",
      allowed: false,
    });

    const result = await service.notify(ORG, input);

    expect(result.skipped).toBe(true);
    expect(add).not.toHaveBeenCalled();
    expect(recordContactEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "skipped", reason: "marketing:fatigued:4/3" }),
    );
  });

  it("sends marketing while under the cap", async () => {
    const { service, add } = buildService({ category: "marketing", allowed: true });
    const result = await service.notify(ORG, input);
    expect(result.skipped).toBeUndefined();
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("never applies the cap to transactional mail", async () => {
    const { service, add, fatigue } = buildService({
      category: "transactional",
      allowed: false,
    });

    await service.notify(ORG, input);

    expect(fatigue).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("in observe mode records would_skip but still sends", async () => {
    const { service, add, recordContactEvent } = buildService({
      category: "marketing",
      allowed: false,
      gateMode: "observe",
    });

    await service.notify(ORG, input);

    expect(add).toHaveBeenCalledTimes(1);
    expect(recordContactEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "would_skip", reason: "marketing:fatigued:4/3" }),
    );
  });
});
