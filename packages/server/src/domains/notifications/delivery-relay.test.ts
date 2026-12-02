import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { NotificationsStorage, UnqueuedDelivery } from "./adapters/postgres";
import { createCommsDeliveryRelay } from "./delivery-relay";

/**
 * `SRV-CM-03`: a delivery whose queue add was never confirmed must be replayed, and one that was confirmed must never be.
 *
 * These are the two behaviours the row is about, tested through the relay rather than through SQL: the read is `listUnqueuedDeliveries` (which the adapter
 * implements with `queued_at IS NULL`), delivery goes through the same `enqueueSend` as the inline path, and the marker is written by that function.
 */
function harness(due: UnqueuedDelivery[]) {
  const queued: string[] = [];
  const marked: string[] = [];
  const storage = {
    listUnqueuedDeliveries: vi.fn(async () => due.splice(0, due.length)),
    markDeliveryQueued: vi.fn(async (id: string) => {
      marked.push(id);
    }),
  } as unknown as NotificationsStorage;
  const queue = vi.fn(() => ({
    add: vi.fn(async (_name: string, data: { deliveryId: string }) => {
      queued.push(data.deliveryId);
      return { id: `job-${data.deliveryId}` };
    }),
  }));

  const relay = createCommsDeliveryRelay({
    storage,
    secrets: {
      resolveCommsCredentials: async () => ({ provider: "resend", apiKey: "re_x" }),
    } as never,
    queue: queue as never,
    intervalMs: 1_000,
    settleMs: 10,
    batchSize: 50,
  });

  return { relay, queued, marked, storage };
}

describe("comms delivery relay", () => {
  it("re-enqueues an unmarked delivery and records the marker", async () => {
    const { relay, queued, marked } = harness([{ id: "d-1", orgId: "org-1", purpose: null }]);

    const delivered = await relay.runOnce(new Date());

    expect(delivered).toBe(1);
    expect(queued).toEqual(["d-1"]);
    expect(marked).toContain("d-1");
  });

  it("does nothing when every delivery is marked", async () => {
    const { relay, queued } = harness([]);

    const delivered = await relay.runOnce(new Date());

    expect(delivered).toBe(0);
    expect(queued).toEqual([]);
  });

  it("leaves the delivery unmarked when the add fails, so the next pass retries", async () => {
    const { relay, marked, storage } = harness([{ id: "d-2", orgId: "org-1", purpose: null }]);
    const failingQueue = vi.fn(() => ({
      add: vi.fn(async () => {
        throw new Error("redis down");
      }),
    }));

    const failing = createCommsDeliveryRelay({
      storage,
      secrets: {
        resolveCommsCredentials: async () => ({ provider: "resend", apiKey: "re_x" }),
      } as never,
      queue: failingQueue as never,
      intervalMs: 1_000,
      settleMs: 10,
      batchSize: 50,
    });

    await expect(failing.runOnce(new Date())).rejects.toThrow(/redis down/);
    expect(marked).toEqual([]);
    void relay;
  });

  describe("the adapter query the relay depends on", () => {
    // A fake storage always agrees with the test. These assert the SQL the relay's correctness rests on.
    const adapter = fs.readFileSync(
      "packages/server/src/domains/notifications/adapters/postgres.ts",
      "utf8",
    );
    const listUnqueued = adapter.slice(
      adapter.indexOf("async listUnqueuedDeliveries"),
      adapter.indexOf("async markDeliveryQueued"),
    );

    it("reads only unmarked deliveries older than the settle window, oldest first, bounded", () => {
      // The window is what keeps the relay from racing an inline add that is merely in flight.
      expect(listUnqueued).toMatch(/isNull\(commsDeliveries\.queuedAt\)/);
      expect(listUnqueued).toMatch(/lt\(commsDeliveries\.createdAt, olderThan\)/);
      expect(listUnqueued).toMatch(/orderBy\(commsDeliveries\.createdAt\)/);
      expect(listUnqueued).toMatch(/\.limit\(limit\)/);
    });

    it("marks set-once, and reports whether this call was the one", () => {
      const mark = adapter.slice(
        adapter.indexOf("async markDeliveryQueued"),
        adapter.indexOf("async insertDelivery"),
      );
      expect(mark).toMatch(/isNull\(commsDeliveries\.queuedAt\)/);
      expect(mark).toMatch(/returning\(/);
      expect(mark).toMatch(/length === 1/);
    });
  });
});
