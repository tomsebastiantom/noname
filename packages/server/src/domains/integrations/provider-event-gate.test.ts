import { describe, expect, it, vi } from "vitest";
import { eventBus } from "../../kernel/runtime/event-bus";
import { processProviderEventJob } from "./provider-event-worker";
import type { ProviderForwardedEvent } from "./provider-events";

/**
 * `SRV-C-03` (integrations): one webhook, one announcement.
 *
 * The receipt row is the durable marker. A BullMQ retry of a job whose work already completed finds the receipt `completed` and returns before publishing, so the
 * downstream effects are not applied twice.
 */
const event: ProviderForwardedEvent = {
  integrationId: "stripe",
  connectionId: "conn-1",
  orgId: "org-1",
  eventType: "checkout.session.completed",
  providerEventId: "evt_1",
  deliveryId: null,
  payload: { id: "cs_1" },
} as unknown as ProviderForwardedEvent;

describe("provider event worker gate", () => {
  it("publishes nothing when the receipt is already completed", async () => {
    const publish = vi.spyOn(eventBus, "publish");
    const transition = vi.fn();

    await processProviderEventJob(event, {
      receipts: {
        status: async () => "completed",
        claim: async () => "duplicate",
        complete: vi.fn(),
        fail: vi.fn(),
        deleteOlderThan: vi.fn(),
      },
      machines: { transition, getInstance: vi.fn(), replayPersistedTransition: vi.fn() } as never,
    });

    expect(publish).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
    publish.mockRestore();
  });

  it("publishes when the receipt is not completed", async () => {
    const publish = vi.spyOn(eventBus, "publish");

    await processProviderEventJob(event, {
      receipts: {
        status: async () => "processing",
        claim: async () => "claimed",
        complete: vi.fn(),
        fail: vi.fn(),
        deleteOlderThan: vi.fn(),
      },
    });

    expect(publish).toHaveBeenCalled();
    publish.mockRestore();
  });
});
