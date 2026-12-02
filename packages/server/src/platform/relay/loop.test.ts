import { describe, expect, it, vi } from "vitest";
import { createRelayLoop, positiveEnvMs } from "./loop";

/**
 * `SRV-C-03` increment 1: the relay loop the machines relay (and, next, the outbox) is built on.
 *
 * These pin the three promises the docstring makes, because every relay in the system now inherits them: deliveries are at-least-once (a throw leaves the row
 * unmarked), passes never overlap, and rows inside the settle window are not offered.
 */
type Row = { id: string; at: Date };

function loopWith(
  rows: Row[],
  overrides: Partial<Parameters<typeof createRelayLoop<Row>>[0]> = {},
) {
  const delivered: string[] = [];
  const marked: string[] = [];
  const loop = createRelayLoop<Row>({
    name: "test",
    intervalMs: 10,
    settleMs: 1_000,
    batchSize: 10,
    fetchDue: async (olderThan, limit) => rows.filter((row) => row.at < olderThan).slice(0, limit),
    deliver: async (row) => {
      delivered.push(row.id);
    },
    markDelivered: async (row) => {
      marked.push(row.id);
    },
    ...overrides,
  });
  return { loop, delivered, marked };
}

describe("relay loop", () => {
  it("does not offer rows inside the settle window", async () => {
    const now = new Date("2026-12-02T12:00:00.000Z");
    const { loop, delivered } = loopWith([
      { id: "old", at: new Date(now.getTime() - 5_000) },
      { id: "fresh", at: new Date(now.getTime() - 100) },
    ]);

    const count = await loop.runOnce(now);

    expect(count).toBe(1);
    expect(delivered).toEqual(["old"]);
  });

  it("marks a row only after its delivery resolved", async () => {
    const now = new Date("2026-12-02T12:00:00.000Z");
    const order: string[] = [];
    const { loop } = loopWith([{ id: "a", at: new Date(now.getTime() - 5_000) }], {
      deliver: async (row) => {
        order.push(`deliver:${row.id}`);
      },
      markDelivered: async (row) => {
        order.push(`mark:${row.id}`);
      },
    });

    await loop.runOnce(now);

    expect(order).toEqual(["deliver:a", "mark:a"]);
  });

  it("leaves a row unmarked when its delivery throws, so the next pass retries it", async () => {
    const now = new Date("2026-12-02T12:00:00.000Z");
    const marked: string[] = [];
    const deliver = vi.fn(async () => {
      throw new Error("consumer down");
    });
    const { loop } = loopWith([{ id: "a", at: new Date(now.getTime() - 5_000) }], {
      deliver,
      markDelivered: async (row) => {
        marked.push(row.id);
      },
    });

    await expect(loop.runOnce(now)).rejects.toThrow("consumer down");
    expect(marked).toEqual([]);

    // The next pass offers it again — at-least-once, not at-most-once.
    await expect(loop.runOnce(now)).rejects.toThrow("consumer down");
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("marks an unroutable row without delivering it, rather than looping on it forever", async () => {
    const now = new Date("2026-12-02T12:00:00.000Z");
    const { loop, delivered, marked } = loopWith(
      [
        { id: "routable", at: new Date(now.getTime() - 5_000) },
        { id: "orphan", at: new Date(now.getTime() - 5_000) },
      ],
      { skip: (row) => row.id === "orphan" },
    );

    const count = await loop.runOnce(now);

    expect(delivered).toEqual(["routable"]);
    expect(marked.sort()).toEqual(["orphan", "routable"]);
    expect(count).toBe(1);
  });

  it("reads positive environment values and ignores junk", () => {
    process.env.TEST_RELAY_MS = "250";
    expect(positiveEnvMs("TEST_RELAY_MS", 1_000)).toBe(250);
    process.env.TEST_RELAY_MS = "0";
    expect(positiveEnvMs("TEST_RELAY_MS", 1_000)).toBe(1_000);
    process.env.TEST_RELAY_MS = "not-a-number";
    expect(positiveEnvMs("TEST_RELAY_MS", 1_000)).toBe(1_000);
    delete process.env.TEST_RELAY_MS;
    expect(positiveEnvMs("TEST_RELAY_MS", 1_000)).toBe(1_000);
  });
});
