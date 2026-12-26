import { agentTaskCompleteEmailSpec } from "@noname/fixtures/notifications";
import { describe, expect, it, vi } from "vitest";
import type { NotificationsStorage } from "./adapters/postgres";
import type { CommsChannel } from "./contacts";
import { createDeliveryModule } from "./delivery/fan-out";
import type { DeliveryDeps, DeliveryPlan } from "./delivery/types";
import type { Deliverability, GateInput, GateReason } from "./gate";
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from "./preferences";
import type { ScheduleInput } from "./scheduled";
import { createNotificationsService } from "./service";
import { contactEventReason, skipKind } from "./skip-reasons";

/**
 * A1's producer half: `notify()` must **say why** it refused.
 *
 * Before this, `deliver*` answered `null` for both "this channel was not selected" and "the gate blocked it", so the only
 * record of a skip was a `comms_contact_events` row and `notify()` returned `{ skipped: true }` with nothing else —
 * a workflow run could not record a reason (COMMS-005 §5.3, §5.6).
 */
const ORG = "org-1";
const USER = "user-1";

function contact(): NonNullable<DeliveryPlan["contact"]> {
  return {
    id: "contact-1",
    orgId: ORG,
    userId: USER,
    email: "jane@example.com",
    phone: null,
    displayName: null,
    locale: "en-US",
    timezone: null,
    source: "test",
    externalRef: null,
    verifiedAt: null,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function request(overrides: Partial<DeliveryPlan> = {}): DeliveryPlan {
  return {
    orgId: ORG,
    input: { trigger: "welcome", to: "jane@example.com", userId: USER },
    templateId: "welcome",
    template: {
      templateKey: "welcome",
      subject: "Hello",
      spec: { root: "html", elements: {} },
      category: "transactional",
      channels: {},
    },
    rendered: { subject: "Hello", html: "<p>Hello</p>", text: "Hello" },
    vars: {},
    channels: ["email"],
    preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    contact: contact(),
    purpose: "transactional",
    gateMode: "enforce",
    ...overrides,
  };
}

/** A gate that refuses the named channels with `reason` and allows the rest. */
function gateBlockingChannels(reason: GateReason, blocked: readonly CommsChannel[]) {
  return async (_orgId: string, input: GateInput): Promise<Deliverability> =>
    blocked.includes(input.channel)
      ? { ok: false, reason, contactId: input.contactId ?? null }
      : { ok: true, to: input.address ?? "", contactId: input.contactId ?? null, sandbox: false };
}

function deps(gate?: DeliveryDeps["gate"]): DeliveryDeps {
  return {
    storage: {
      insertInboxItem: vi.fn(),
      listDeviceTokens: vi.fn(async () => []),
    } as unknown as DeliveryDeps["storage"],
    contacts: { recordContactEvent: vi.fn(async () => undefined) },
    ...(gate ? { gate } : {}),
    enqueueTemplatedEmail: vi.fn(async () => ({ deliveryId: "email-1", jobId: "job-1" })),
    enqueueSms: vi.fn(async () => ({ deliveryId: "sms-1", jobId: "job-1" })),
    enqueuePush: vi.fn(async () => ({ deliveryId: "push-1", jobId: "job-1" })),
  };
}

describe("the fan-out answers with the decision, not a bare skip", () => {
  it("carries the gate's reason and the channel that refused", async () => {
    const outcome = await createDeliveryModule(
      deps(gateBlockingChannels("no_consent", ["email"])),
    ).deliver(request({ channels: ["email"] }));

    expect(outcome).toEqual({
      deliveryId: "",
      jobId: "",
      skipped: true,
      reason: "no_consent",
      channel: "email",
    });
  });

  it("reports the first refusal in channel order, so the answer is deterministic", async () => {
    const outcome = await createDeliveryModule(
      deps(gateBlockingChannels("suppressed", ["email", "sms"])),
    ).deliver(request({ channels: ["email", "sms"] }));

    expect(outcome).toMatchObject({ skipped: true, reason: "suppressed", channel: "email" });
  });

  it("names a preference opt-out, which used to be indistinguishable from 'not selected'", async () => {
    const preferences: NotificationPreferences = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      categories: { marketing: false, operational: true },
    };
    const outcome = await createDeliveryModule(deps()).deliver(
      request({
        channels: ["email"],
        preferences,
        template: {
          templateKey: "welcome",
          subject: "Sale",
          spec: { root: "html", elements: {} },
          category: "marketing",
          channels: {},
        },
      }),
    );

    expect(outcome).toMatchObject({ skipped: true, reason: "preference", channel: "email" });
  });

  it("never lets a skip outrank a delivery that happened", async () => {
    // SMS is blocked, email is not: the answer is email's delivery, not the refusal.
    const outcome = await createDeliveryModule(
      deps(gateBlockingChannels("no_consent", ["sms"])),
    ).deliver(request({ channels: ["email", "sms"] }));

    expect(outcome).toEqual({ deliveryId: "email-1", jobId: "job-1" });
  });

  it("names a missing in-app recipient instead of returning nothing", async () => {
    // Selected but no userId: the old `null` made this indistinguishable from "not selected", so a run recorded
    // `not_reported` for a real transport fact.
    const outcome = await createDeliveryModule(deps()).deliver(
      request({ channels: ["in_app"], input: { trigger: "welcome", to: "jane@example.com" } }),
    );

    expect(outcome).toEqual({
      deliveryId: "",
      jobId: "",
      skipped: true,
      reason: "no_recipient",
      channel: "in_app",
    });
  });
});

describe("skip kinds separate a customer's decision from a broken address", () => {
  it("classifies the shared vocabulary", () => {
    expect(skipKind("no_consent")).toBe("policy");
    expect(skipKind("preference")).toBe("policy");
    expect(skipKind("quiet_hours")).toBe("policy");
    expect(skipKind("marketing:fatigued:3/2")).toBe("policy");
    expect(skipKind("no_address")).toBe("transport");
    expect(skipKind("no_device")).toBe("transport");
    expect(skipKind("no_recipient")).toBe("transport");
    expect(skipKind("no_provider")).toBe("transport");
    // The platform detail survives in the typed reason: the contact log says which device had no transport.
    expect(skipKind("no_provider:ios")).toBe("transport");
    expect(contactEventReason("push", "no_provider:ios")).toBe("push:no_provider:ios");
    expect(skipKind("no_channel")).toBe("configuration");
    expect(skipKind("test_mode_blocked")).toBe("configuration");
  });
});

/** A notify() harness: the notification_email template is resolved from content, as in production. */
function notifyHarness(options: {
  preferences: NotificationPreferences;
  category: string;
  now?: () => Date;
  timezone?: string | null;
  schedule?: { schedule: (input: ScheduleInput) => Promise<{ id: string; deliverAt: Date }> };
}) {
  const content = {
    findById: vi.fn(async () => null),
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
      subject: "Welcome",
      spec: agentTaskCompleteEmailSpec,
      category: options.category,
    })),
  };
  const storage = {
    findDeliveryByIdempotency: vi.fn(async () => null),
    getPreferences: vi.fn(async () => ({
      orgId: ORG,
      userId: USER,
      preferences: options.preferences,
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
    insertDeliveryEvent: vi.fn(async (input: Record<string, unknown>) => ({
      row: { ...input, createdAt: new Date() },
      duplicate: false,
    })),
    markDeliveryQueued: vi.fn(async () => undefined),
    insertDelivery: vi.fn(async (input: Record<string, unknown>) => ({
      ...input,
      createdAt: new Date(),
      sentAt: null,
      providerMessageId: null,
      error: null,
      attemptCount: 0,
      bodyHtml: input.bodyHtml ?? null,
      bodyText: input.bodyText ?? null,
    })),
  } as unknown as NotificationsStorage;
  const contacts = {
    upsertContact: vi.fn(async (input: Record<string, unknown>) => ({
      id: "contact-1",
      ...input,
      displayName: null,
      locale: "en-US",
      timezone: options.timezone ?? null,
      externalRef: null,
      verifiedAt: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    findContactByUserId: vi.fn(async () => ({
      id: "contact-1",
      orgId: ORG,
      userId: USER,
      email: "jane@example.com",
      phone: null,
      displayName: null,
      locale: "en-US",
      timezone: options.timezone ?? null,
      source: "test",
      externalRef: null,
      verifiedAt: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    recordContactEvent: vi.fn(async () => undefined),
  };
  const queue = { add: vi.fn(async () => ({ id: "job-1" })) };
  const service = createNotificationsService({
    secrets: {
      resolveCommsCredentials: vi.fn(async () => ({
        provider: "resend" as const,
        apiKey: "re_test",
        fromEmail: "noreply@example.com",
      })),
    },
    storage,
    queue: (() => queue) as never,
    content,
    contacts: contacts as never,
    ...(options.now ? { now: options.now } : {}),
    ...(options.schedule ? { schedule: options.schedule } : {}),
  });
  return { service, storage, queue, contacts };
}

describe("a provider delivery callback is announced on the event bus", () => {
  it("publishes the normalized outcome once, with the delivery id a workflow correlates on", async () => {
    const { applyCommsWebhookEvent } = await import("./adapters/webhooks/apply-event");
    const { eventBus } = await import("../../kernel/runtime/event-bus");
    const { CommsEvents } = await import("./events");

    const seen: unknown[] = [];
    eventBus.subscribe(CommsEvents.DELIVERY_OUTCOME, async (payload) => {
      seen.push(payload);
    });
    const storage = {
      findDeliveryByProviderMessageId: vi.fn(async () => ({
        id: "delivery-1",
        orgId: ORG,
        channel: "email",
        toAddress: "jane@example.com",
        status: "sent",
        sandbox: false,
      })),
      insertDeliveryEvent: vi.fn(async (input: Record<string, unknown>) => ({
        row: { ...input, createdAt: new Date() },
        duplicate: false,
      })),
      transitionDeliveryStatus: vi.fn(async () => true),
      addSuppression: vi.fn(async () => undefined),
    } as unknown as NotificationsStorage;

    await applyCommsWebhookEvent(storage, {
      provider: "resend",
      providerEventId: "evt-1",
      providerMessageId: "msg-1",
      eventType: "delivered",
      occurredAt: new Date("2026-12-05T12:00:00.000Z"),
      rawPayload: {},
    });

    expect(seen).toEqual([
      {
        orgId: ORG,
        deliveryId: "delivery-1",
        event: "delivered",
        provider: "resend",
        occurredAt: "2026-12-05T12:00:00.000Z",
      },
    ]);
  });
});

describe("notify() returns the gate's reason to its caller", () => {
  it("answers with a preference skip instead of a silent one", async () => {
    const { service } = notifyHarness({
      preferences: {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        categories: { marketing: false, operational: true },
      },
      category: "marketing",
    });

    const result = await service.notify(ORG, {
      trigger: "welcome",
      to: "jane@example.com",
      userId: USER,
    });

    expect(result).toMatchObject({ skipped: true, reason: "preference", channel: "email" });
  });

  it("honours an explicit channel on the request (COMMS-005 §3 send.channel)", async () => {
    const { service, storage, queue } = notifyHarness({
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
      category: "transactional",
    });

    const result = await service.notify(ORG, {
      trigger: "welcome",
      to: "jane@example.com",
      userId: USER,
      channel: "in_app",
    });

    // The trigger routes email by default; the explicit channel wins, and the in-app row is what was written.
    expect(result.skipped).not.toBe(true);
    expect(storage.insertInboxItem).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: ORG, userId: USER }),
    );
    expect(queue.add).not.toHaveBeenCalled();
  });
});

/**
 * COMMS-005 §5.4 / RFC-COMMS-003 §6: quiet hours apply to the `send` step, not to the `wait` step — and a workflow `send`
 * is an immediate send, so it must be deferred like any other non-transactional message rather than bypassing the window.
 */
describe("quiet hours apply to an immediate non-transactional send", () => {
  const AT_3AM = new Date("2026-12-05T03:00:00.000Z");

  it("defers the send to the next window instead of delivering at 03:00", async () => {
    const schedule = vi.fn(async (input: ScheduleInput) => ({
      id: "sched-1",
      deliverAt: input.deliverAt,
    }));
    const { service, queue } = notifyHarness({
      preferences: {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        categories: { marketing: true, operational: true },
      },
      category: "marketing",
      timezone: "UTC",
      now: () => AT_3AM,
      schedule: { schedule },
    });

    const result = await service.notify(ORG, {
      trigger: "welcome",
      to: "jane@example.com",
      userId: USER,
    });

    // 03:00 UTC is outside 08:00–20:00, so the message is a `comms_scheduled` row until 08:00 — a queue id, never a
    // delivery id: no provider callback can exist for it until it leaves.
    expect(schedule).toHaveBeenCalledWith(
      expect.objectContaining({ deliverAt: new Date("2026-12-05T08:00:00.000Z") }),
    );
    expect(result).toEqual({ jobId: "sched-1", scheduled: true });
    expect(result).not.toHaveProperty("deliveryId");
    // Nothing was queued for immediate delivery.
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("leaves a transactional send alone (a receipt at 03:00 is expected)", async () => {
    const schedule = vi.fn(async (input: ScheduleInput) => ({
      id: "sched-1",
      deliverAt: input.deliverAt,
    }));
    const { service } = notifyHarness({
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
      category: "transactional",
      timezone: "UTC",
      now: () => AT_3AM,
      schedule: { schedule },
    });

    const result = await service.notify(ORG, {
      trigger: "welcome",
      to: "jane@example.com",
      userId: USER,
    });

    expect(schedule).not.toHaveBeenCalled();
    expect(result.skipped).not.toBe(true);
    expect(result.scheduled).toBeUndefined();
  });

  it("refuses with `quiet_hours` when the deployment cannot defer", async () => {
    // No scheduling seam: sending anyway would break the promise quiet hours make, and dropping silently would be the
    // failure this lane exists to remove.
    const { service } = notifyHarness({
      preferences: {
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        categories: { marketing: true, operational: true },
      },
      category: "marketing",
      timezone: "UTC",
      now: () => AT_3AM,
    });

    const result = await service.notify(ORG, {
      trigger: "welcome",
      to: "jane@example.com",
      userId: USER,
    });

    expect(result).toMatchObject({ skipped: true, reason: "quiet_hours", channel: "email" });
  });
});
