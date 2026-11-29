import { describe, expect, it } from "vitest";
import { type CounterConnection, createRedisCounter } from "./redis-counter";

/**
 * Sticky-TTL regression (R7). A counter key must never end up without a TTL: for a rate limiter that
 * is a permanent block. The interesting case is a key that already exists with `PTTL === -1` — an
 * older write, a manual one, or a crash between `INCR` and `PEXPIRE` — which the old code skipped
 * because it only set the TTL when `INCR` returned 1.
 */

type FakeOptions = {
  /** Counter value before the increment. 0 means "the key does not exist yet". */
  value?: number;
  /** PTTL before the increment. -2 = missing key, -1 = exists without TTL. */
  pttl?: number;
};

function fakeConnection({ value = 0, pttl = -2 }: FakeOptions = {}) {
  const state = { value, pttl };
  const commands: Array<{ command: string; key: string; ttlMs?: number }> = [];

  const connection: CounterConnection = {
    async incr(key) {
      commands.push({ command: "incr", key });
      state.value += 1;
      // Redis creates a key that exists from now on, but leaves it without a TTL until PEXPIRE.
      if (state.pttl === -2) state.pttl = -1;
      return state.value;
    },
    async pttl(key) {
      commands.push({ command: "pttl", key });
      return state.pttl;
    },
    async pexpire(key, ttlMs) {
      commands.push({ command: "pexpire", key, ttlMs });
      state.pttl = ttlMs;
      return 1;
    },
  };

  return { connection, state, commands };
}

describe("redisCounter.increment", () => {
  it("sets the TTL on the first increment, and does not spend a PTTL round-trip doing it", async () => {
    const { connection, commands, state } = fakeConnection();
    const counter = createRedisCounter(() => connection);

    await expect(counter.increment("comms:admit:org:tx:1", 2_000)).resolves.toBe(1);

    expect(state.pttl).toBe(2_000);
    expect(commands.filter((c) => c.command === "pexpire")).toEqual([
      { command: "pexpire", key: "comms:admit:org:tx:1", ttlMs: 2_000 },
    ]);
    expect(commands.some((c) => c.command === "pttl")).toBe(false);
  });

  it("sets a TTL on an existing key that has none (PTTL -1) — the sticky-TTL bug", async () => {
    const { connection, commands, state } = fakeConnection({ value: 5, pttl: -1 });
    const counter = createRedisCounter(() => connection);

    await expect(counter.increment("comms:admit:org:tx:1", 2_000)).resolves.toBe(6);

    expect(state.pttl).toBe(2_000);
    expect(commands.filter((c) => c.command === "pexpire")).toHaveLength(1);
    expect(commands).toContainEqual({ command: "pttl", key: "comms:admit:org:tx:1" });
  });

  it("does not reset the TTL of a normal increment, so the window stays fixed", async () => {
    const { connection, commands, state } = fakeConnection({ value: 5, pttl: 1_400 });
    const counter = createRedisCounter(() => connection);

    await expect(counter.increment("comms:admit:org:tx:1", 2_000)).resolves.toBe(6);

    expect(state.pttl).toBe(1_400);
    expect(commands.some((c) => c.command === "pexpire")).toBe(false);
    expect(commands.filter((c) => c.command === "pttl")).toHaveLength(1);
  });

  it("leaves recovery to a later call if the key vanishes between INCR and PTTL", async () => {
    // PTTL -2 cannot happen right after INCR, but it must not be treated as "has a TTL" either.
    const { connection, state } = fakeConnection({ value: 5, pttl: -2 });
    const counter = createRedisCounter(() => connection);

    await counter.increment("comms:admit:org:tx:1", 2_000);

    expect(state.pttl).toBe(2_000);
  });

  it("uses the connection from the factory at call time, not at construction", async () => {
    const first = fakeConnection({ value: 5, pttl: 1_000 });
    const second = fakeConnection({ value: 5, pttl: 1_000 });
    let current = first.connection;
    const counter = createRedisCounter(() => current);

    await counter.increment("k", 2_000);
    current = second.connection;
    await counter.increment("k", 2_000);

    expect(second.commands).toHaveLength(2); // incr + pttl
    expect(first.commands).toHaveLength(2);
  });
});
