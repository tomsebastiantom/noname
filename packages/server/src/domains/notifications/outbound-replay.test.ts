import { beforeEach, describe, expect, it, vi } from "vitest";
import { eventBus } from "../../kernel/runtime/event-bus";
import type { NotificationsStorage } from "./adapters/postgres";
import { queueRenderedEmail } from "./outbound";

/**
 * `SRV-C-03`: the marker is set once, and the event is announced only by the call that set it.
 *
 * This is the outbox guarantee reached through the delivery row instead of a second table: the durable state decides whether the event goes out, so a crash between
 * the insert and the queue add — then a relay replay — produces one delivery and one `ENQUEUED`, not two events for one email.
 */
describe("comms ENQUEUED on replay", () => {
  const publish = vi.spyOn(eventBus, "publish");

  beforeEach(() => {
    publish.mockClear();
  });

  function storage(confirmations: boolean[]): NotificationsStorage {
    let call = 0;
    return {
      // The real implementation is a set-once UPDATE, so only the first caller can report true.
      markDeliveryQueued: vi.fn(async () => confirmations[call++] ?? false),
      insertDelivery: vi.fn(async (input: Record<string, unknown>) => ({
        ...input,
        createdAt: new Date(),
      })),
      findDeliveryByIdempotency: vi.fn(async () => null),
      getPreferences: vi.fn(async () => ({ preferences: {} })),
      recordContactEvent: vi.fn(async () => undefined),
    } as unknown as NotificationsStorage;
  }

  const deps = (store: NotificationsStorage) => ({
    storage: store,
    secrets: {
      resolveCommsCredentials: async () => ({ provider: "resend", apiKey: "re_x" }),
    } as never,
    queue: (() => ({
      add: vi.fn(async (_name: string, data: { deliveryId: string }) => ({
        id: `job-${data.deliveryId}`,
      })),
    })) as never,
  });

  const input = {
    to: "someone@example.com",
    subject: "Receipt",
    html: "<p>Thanks</p>",
    text: "Thanks",
  };

  it("publishes once for the call that confirmed the add and not for a replay", async () => {
    const store = storage([true, false]);
    const d = deps(store);

    await queueRenderedEmail(d, "org-1", input);
    const afterFirst = publish.mock.calls.filter(([event]) =>
      String(event).includes("enqueued"),
    ).length;

    // The relay's replay: same delivery id, marker already set.
    const first = (await store.insertDelivery) as unknown as {
      mock: { results: { value: { id: string } }[] };
    };
    void first;
    await queueRenderedEmail(d, "org-1", input);
    const afterReplay = publish.mock.calls.filter(([event]) =>
      String(event).includes("enqueued"),
    ).length;

    expect(afterFirst).toBe(1);
    expect(afterReplay).toBe(1);
  });
});
