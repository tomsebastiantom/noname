import { describe, expect, it, vi } from "vitest";
import type { CommsContact, DeviceTokenRow } from "../contacts";
import type { Deliverability, GateInput } from "../gate";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "../preferences";
import { createDeliveryModule } from "./fan-out";
import type { DeliveryDeps, DeliveryPlan } from "./types";

const ORG = "org-1";
const USER = "user-1";

const contact: CommsContact = {
  id: "contact-1",
  orgId: ORG,
  userId: USER,
  email: "jane@example.com",
  phone: "+14165550123",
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

function request(overrides: Partial<DeliveryPlan> = {}): DeliveryPlan {
  return {
    orgId: ORG,
    input: { trigger: "welcome", to: "jane@example.com", userId: USER },
    templateId: "welcome",
    template: {
      templateKey: "welcome",
      subject: "Hello",
      // The fan-out delivers an already-rendered message, so the spec never has to be a real one.
      spec: { root: "html", elements: {} },
      category: "transactional",
      channels: {
        sms: { body: "Hello {{name}}" },
        in_app: { title: "Hello", body: "Hello {{name}}" },
        push: { title: "Hello", body: "Hello {{name}}" },
      },
    },
    rendered: { subject: "Hello", html: "<p>Hello</p>", text: "Hello" },
    vars: { name: "Jane" },
    channels: ["email"],
    preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    contact,
    purpose: "transactional",
    gateMode: "enforce",
    ...overrides,
  };
}

function buildDeps(overrides: Partial<DeliveryDeps> = {}) {
  const order: string[] = [];
  const enqueueTemplatedEmail = vi.fn(async () => {
    order.push("email");
    return { deliveryId: "email-1", jobId: "job-email" };
  });
  const insertInboxItem = vi.fn(async (input: Record<string, unknown>) => {
    order.push("in_app");
    return {
      row: {
        ...input,
        idempotencyKey: input.idempotencyKey ?? null,
        readAt: null,
        createdAt: new Date(),
      },
      duplicate: false,
    };
  });
  const enqueueSms = vi.fn(async () => {
    order.push("sms");
    return { deliveryId: "sms-1", jobId: "job-sms" };
  });
  const enqueuePush = vi.fn(async (_orgId: string, _input: { token: string }) => {
    order.push("push");
    return { deliveryId: "push-1", jobId: "job-push" };
  });
  const listDeviceTokens = vi.fn(async (): Promise<DeviceTokenRow[]> => []);
  const recordContactEvent = vi.fn(async () => undefined);

  return {
    order,
    enqueueTemplatedEmail,
    enqueueSms,
    enqueuePush,
    insertInboxItem,
    listDeviceTokens,
    recordContactEvent,
    deps: {
      storage: { insertInboxItem, listDeviceTokens } as unknown as DeliveryDeps["storage"],
      contacts: { recordContactEvent },
      enqueueTemplatedEmail,
      enqueueSms,
      enqueuePush,
      ...overrides,
    } satisfies DeliveryDeps,
  };
}

/** A gate that blocks the named channels and allows the rest, so the fan-out's ordering is visible. */
function gateBlocking(blocked: Partial<Record<GateInput["channel"], Deliverability>>) {
  return vi.fn(async (_orgId: string, input: GateInput): Promise<Deliverability> => {
    return (
      blocked[input.channel] ?? {
        ok: true,
        to: input.address ?? "",
        contactId: input.contactId ?? null,
        sandbox: false,
      }
    );
  });
}

function device(platform: "ios" | "android" | "web", token: string): DeviceTokenRow {
  return {
    id: `device-${token}`,
    orgId: ORG,
    userId: USER,
    platform,
    token,
    lastSeenAt: new Date(),
    createdAt: new Date(),
  };
}

describe("delivery fan-out", () => {
  it("sends in channel order and answers for the last channel that sent", async () => {
    const { deps, order } = buildDeps();

    // The order of the trigger's channel list is not the send order; email, in-app, SMS, push is.
    const result = await createDeliveryModule(deps).deliver(
      request({ channels: ["sms", "in_app", "email"] }),
    );

    expect(order).toEqual(["email", "in_app", "sms"]);
    expect(result).toEqual({ deliveryId: "sms-1", jobId: "job-sms" });
  });

  it("asks the gate about every channel, including ones the trigger did not select", async () => {
    const gate = gateBlocking({
      sms: { ok: false, reason: "no_consent", contactId: contact.id },
    });
    const { deps, enqueueSms, recordContactEvent } = buildDeps({ gate });

    const result = await createDeliveryModule(deps).deliver(request({ channels: ["email"] }));

    expect(gate.mock.calls.map(([, input]) => input.channel)).toEqual(["email", "in_app", "sms"]);
    expect(recordContactEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "skipped", reason: "sms:no_consent" }),
    );
    expect(enqueueSms).not.toHaveBeenCalled();
    expect(result.deliveryId).toBe("email-1");
  });

  it("passes the notification idempotency key to the in-app insert", async () => {
    const { deps, insertInboxItem } = buildDeps();

    const result = await createDeliveryModule(deps).deliver(
      request({
        channels: ["in_app"],
        input: {
          trigger: "welcome",
          to: "jane@example.com",
          userId: USER,
          idempotencyKey: "event-1:user-1:in_app",
        },
      }),
    );

    expect(insertInboxItem).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "event-1:user-1:in_app" }),
    );
    expect(result.duplicate).toBeUndefined();
  });

  it("returns duplicate=true when the inbox already holds the idempotency key", async () => {
    const { deps, insertInboxItem } = buildDeps();
    insertInboxItem.mockImplementationOnce(async (input: Record<string, unknown>) => ({
      row: {
        ...input,
        idempotencyKey: input.idempotencyKey ?? null,
        readAt: null,
        createdAt: new Date(),
      },
      duplicate: true,
    }));

    const result = await createDeliveryModule(deps).deliver(
      request({
        channels: ["in_app"],
        input: {
          trigger: "welcome",
          to: "jane@example.com",
          userId: USER,
          idempotencyKey: "event-1:user-1:in_app",
        },
      }),
    );

    expect(result.duplicate).toBe(true);
  });

  it("records would_skip and still sends when the gate mode is observe", async () => {
    const gate = gateBlocking({
      sms: { ok: false, reason: "suppressed", contactId: contact.id },
    });
    const { deps, enqueueSms, recordContactEvent } = buildDeps({ gate });

    const result = await createDeliveryModule(deps).deliver(
      request({ channels: ["sms"], gateMode: "observe" }),
    );

    expect(recordContactEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "would_skip", reason: "sms:suppressed" }),
    );
    // The contact's own address is the fallback the observe decision sends to.
    expect(enqueueSms).toHaveBeenCalledWith(ORG, expect.objectContaining({ to: contact.phone }));
    expect(result.deliveryId).toBe("sms-1");
  });

  it("delivers push once per device and answers for the last device", async () => {
    const { deps, enqueuePush, listDeviceTokens } = buildDeps();
    listDeviceTokens.mockResolvedValue([
      device("ios", "tok-ios"),
      device("android", "tok-android"),
    ]);
    enqueuePush
      .mockResolvedValueOnce({ deliveryId: "push-1", jobId: "job-1" })
      .mockResolvedValueOnce({ deliveryId: "push-2", jobId: "job-2" });

    const result = await createDeliveryModule(deps).deliver(request({ channels: ["push"] }));

    expect(enqueuePush).toHaveBeenCalledTimes(2);
    expect(enqueuePush.mock.calls.map(([, input]) => input.token)).toEqual([
      "tok-ios",
      "tok-android",
    ]);
    expect(result.deliveryId).toBe("push-2");
  });

  it("answers skipped when no selected channel can send", async () => {
    const { deps, enqueueTemplatedEmail, enqueueSms, insertInboxItem, listDeviceTokens } =
      buildDeps();

    const result = await createDeliveryModule(deps).deliver(request({ channels: [] }));

    // No channel was selected at all, so the answer says so (`no_channel`) rather than "skipped, reason unknown".
    expect(result).toEqual({
      deliveryId: "",
      jobId: "",
      skipped: true,
      reason: "no_channel",
    });
    expect(enqueueTemplatedEmail).not.toHaveBeenCalled();
    expect(insertInboxItem).not.toHaveBeenCalled();
    expect(enqueueSms).not.toHaveBeenCalled();
    expect(listDeviceTokens).not.toHaveBeenCalled();
  });
});
