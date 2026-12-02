import { afterEach, describe, expect, it, vi } from "vitest";
import { eventBus } from "../../platform/event-bus";
import type { OutboxRow, OutboxStore } from "./ports";
import { createOutboxRelay } from "./relay";

function fakeStore(rows: OutboxRow[]) {
  const marked: string[] = [];
  const store: OutboxStore = {
    enqueue: vi.fn(),
    claimDue: vi.fn(async () => rows),
    markPublished: vi.fn(async (id: string) => {
      marked.push(id);
      return true;
    }),
  };
  return { store, marked };
}

const row = (id: string): OutboxRow => ({
  id,
  orgId: "org-1",
  topic: "documents.snapshot_published",
  payload: { snapshotId: "s-1" },
  createdAt: new Date(Date.now() - 60_000),
});

describe("outbox relay", () => {
  afterEach(() => vi.restoreAllMocks());

  it("publishes each owed event and marks it only afterwards", async () => {
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);
    const order: string[] = [];
    publish.mockImplementation(async () => {
      order.push("publish");
    });
    const { store } = fakeStore([row("a")]);
    (store.markPublished as unknown as (id: string) => Promise<boolean>) = async () => {
      order.push("mark");
      return true;
    };

    await createOutboxRelay(store).runOnce();

    expect(publish).toHaveBeenCalledWith("documents.snapshot_published", { snapshotId: "s-1" });
    // Marking before publishing would lose the event on a crash between the two.
    expect(order).toEqual(["publish", "mark"]);
  });

  it("leaves the row owed when publishing fails", async () => {
    vi.spyOn(eventBus, "publish").mockRejectedValue(new Error("bus down"));
    const { store } = fakeStore([row("b")]);

    // A manual pass surfaces the failure (a started loop logs and retries on the next tick); either way the row must stay unmarked, which is what makes it recoverable.
    await expect(createOutboxRelay(store).runOnce()).rejects.toThrow("bus down");
    expect(store.markPublished).not.toHaveBeenCalled();
  });
});
