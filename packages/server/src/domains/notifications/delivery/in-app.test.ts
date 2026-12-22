import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "../preferences";
import type { ChannelGate } from "./channel-gate";
import { deliverInApp } from "./in-app";
import type { DeliveryPlan } from "./types";

const { broadcast } = vi.hoisted(() => ({ broadcast: vi.fn() }));

vi.mock("../../../platform/sse-manager", () => ({
  broadcast,
  userTopic: (orgId: string, userId: string) => `inbox:${orgId}:${userId}`,
}));

const gate: ChannelGate = {
  decide: async () => ({ ok: true, to: "", contactId: null, sandbox: false }),
  applyMode: async (_channel, decision) => decision,
};

function plan(): DeliveryPlan {
  return {
    orgId: "org-1",
    input: {
      trigger: "agent-review-requested",
      to: "jane@example.com",
      userId: "user-1",
      idempotencyKey: "agent-review-requested:req-1:user-1:in_app",
    },
    templateId: "agent-review-requested",
    template: {
      templateKey: "agent-review-requested",
      subject: "Review requested",
      spec: { root: "html", elements: {} },
      category: "operational",
      channels: {
        in_app: { title: "Review requested", body: "Hi {{name}}", deepLink: "/admin/settings/agents/review" },
      },
    },
    rendered: { subject: "Review requested", html: "<p>Hi</p>", text: "Hi" },
    vars: { name: "Jane" },
    channels: ["in_app"],
    preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    contact: null,
    purpose: "operational",
    gateMode: "enforce",
  };
}

function inboxRow(input: Record<string, unknown>) {
  return {
    id: "item-1",
    orgId: "org-1",
    userId: "user-1",
    title: "Review requested",
    body: "Hi Jane",
    trigger: "agent-review-requested",
    idempotencyKey: input.idempotencyKey ?? null,
    metadata: {},
    readAt: null,
    createdAt: new Date(),
  };
}

describe("deliverInApp idempotency", () => {
  beforeEach(() => broadcast.mockClear());

  it("passes the idempotency key and broadcasts a new item without exposing the key", async () => {
    const insertInboxItem = vi.fn(async (input: Record<string, unknown>) => ({
      row: inboxRow(input),
      duplicate: false,
    }));

    const result = await deliverInApp(
      { storage: { insertInboxItem } as never },
      gate,
      plan(),
    );

    expect(insertInboxItem).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "agent-review-requested:req-1:user-1:in_app" }),
    );
    expect(broadcast).toHaveBeenCalledTimes(1);
    const payload = broadcast.mock.calls[0]?.[1] as { item: Record<string, unknown> };
    expect(payload.item).not.toHaveProperty("idempotencyKey");
    expect(result).toEqual({ deliveryId: "item-1", jobId: "item-1" });
  });

  it("does not re-broadcast or create a new item when the insert reports a duplicate", async () => {
    const insertInboxItem = vi.fn(async (input: Record<string, unknown>) => ({
      row: inboxRow(input),
      duplicate: true,
    }));

    const result = await deliverInApp(
      { storage: { insertInboxItem } as never },
      gate,
      plan(),
    );

    expect(broadcast).not.toHaveBeenCalled();
    expect(result).toEqual({ deliveryId: "item-1", jobId: "item-1", duplicate: true });
  });
});
