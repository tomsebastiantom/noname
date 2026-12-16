import { createCommerceCapabilities } from "@noname/verticals/commerce";
import { describe, expect, it } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";
import { createStateMachineRuntime } from "./engine";
import { createMemoryStateMachineStorage } from "./memory-storage";
import {
  RUNTIME_INSTANCE_SEARCH_CURSOR_KIND,
  runtimeInstanceSearchFingerprint,
} from "./pagination";
import type { StateMachineInstanceSearchFilter, StateMachineStorage } from "./ports";

const ORG = "org-search";
const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "44".repeat(32) }],
});

async function seed() {
  let now = Date.parse("2026-02-01T00:00:00.000Z");
  const storage = createMemoryStateMachineStorage({ now: () => new Date(now) });
  const create = async (
    context: Record<string, unknown>,
    createdAt: number,
    stateMachine = "cart",
    currentState = "paid",
  ) => {
    now = createdAt;
    return storage.createInstance(ORG, stateMachine, currentState, context, 1);
  };
  const a = await create(
    { orderRef: "order-a", paymentRef: "pi-a", paidAt: "2026-03-01T12:00:00.123456Z" },
    Date.parse("2026-01-01T00:00:00.000Z"),
  );
  const b = await create(
    { orderRef: "order-b", paymentRef: "pi-b", paidAt: "2026-03-01T12:00:00.123456Z" },
    Date.parse("2026-01-02T00:00:00.000Z"),
  );
  const c = await create(
    { orderRef: "order-c", paymentRef: "pi-c", paidAt: "2026-03-01T15:00:00+02:00" },
    Date.parse("2026-01-03T00:00:00.000Z"),
  );
  const d = await create(
    { orderRef: "order-d", paymentRef: "pi-d" },
    Date.parse("2026-03-04T00:00:00.000Z"),
  );
  const e = await create(
    { orderRef: "order-e", paymentRef: "pi-e", paidAt: "not-a-date" },
    Date.parse("2026-02-01T00:00:00.000Z"),
  );
  const active = await create(
    { orderRef: "order-active", paymentRef: "pi-active", paidAt: "2026-03-05T00:00:00.000Z" },
    Date.parse("2026-03-05T00:00:00.000Z"),
    "cart",
    "active",
  );
  const other = await create(
    { orderRef: "order-other", paymentRef: "pi-other", paidAt: "2026-03-05T00:00:00.000Z" },
    Date.parse("2026-03-05T00:00:00.000Z"),
    "booking",
    "paid",
  );
  return { storage, a, b, c, d, e, active, other };
}

function engineFor(storage: StateMachineStorage) {
  return createStateMachineRuntime(
    storage,
    {},
    {
      computer: {} as never,
      cursorCodec: TEST_CURSOR_CODEC,
    },
  );
}

const baseFilter: StateMachineInstanceSearchFilter = {
  stateMachine: "cart",
  states: ["paid"],
  searchContextFields: ["orderRef"],
  contextDateField: "paidAt",
};

async function walk(engine: ReturnType<typeof engineFor>, limit: number): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
    const result = await engine.searchInstances(ORG, { ...baseFilter, limit, cursor });
    ids.push(...result.items.map((item) => item.id));
    if (!result.nextCursor) return ids;
    cursor = result.nextCursor;
  }
  throw new Error("search walk did not terminate");
}

describe("runtime instance search cursor pages", () => {
  it("walks context-date order with ties, timezone offsets, microseconds and createdAt fallback", async () => {
    const { storage, a, b, c, d, e, active, other } = await seed();
    const engine = engineFor(storage);
    const tie = [a.id, b.id].sort((left, right) => (left < right ? 1 : left > right ? -1 : 0));
    const expected = [d.id, c.id, ...tie, e.id];
    expect(await walk(engine, 1)).toEqual(expected);
    expect(await walk(engine, 2)).toEqual(expected);
    const all = await engine.searchInstances(ORG, { ...baseFilter, limit: 20 });
    expect(all.items.map((item) => item.id)).not.toContain(active.id);
    expect(all.items.map((item) => item.id)).not.toContain(other.id);
    expect(all.items.every((item) => !("cursorSortAt" in item))).toBe(true);
    expect(all.nextCursor).toBeNull();
  });

  it("keeps a self-contained position that still continues after the boundary row is deleted", async () => {
    const { storage, a, b, c, d, e } = await seed();
    const removed = { id: null as string | null };
    const wrapped: StateMachineStorage = {
      ...storage,
      async searchInstances(orgId, query, request) {
        return (await storage.searchInstances(orgId, query, request)).filter(
          (row) => row.id !== removed.id,
        );
      },
    };
    const engine = engineFor(wrapped);
    const filter = { ...baseFilter };
    const first = await engine.searchInstances(ORG, { ...filter, limit: 1 });
    expect(first.items.map((item) => item.id)).toEqual([d.id]);
    if (!first.nextCursor) throw new Error("expected a continuation");

    const decoded = TEST_CURSOR_CODEC.decode(first.nextCursor, {
      kind: RUNTIME_INSTANCE_SEARCH_CURSOR_KIND,
      fingerprint: runtimeInstanceSearchFingerprint(filter),
    });
    expect(decoded).toEqual([
      (BigInt(Date.parse("2026-03-04T00:00:00.000Z")) * 1000n).toString(),
      d.id,
    ]);

    // The boundary row is gone before the next request: an id-only cursor that re-read the row
    // would return an empty page; this position is [fallback createdAt micros, id].
    removed.id = d.id;
    const second = await engine.searchInstances(ORG, {
      ...filter,
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.items.map((item) => item.id)).toEqual([c.id]);
    expect(second.nextCursor).toEqual(expect.any(String));
    expect([a.id, b.id, c.id, d.id, e.id]).toContain(second.items[0]?.id);
  });

  it("refuses a cursor reused with another filter and allows changing only the limit", async () => {
    const { storage, c, d } = await seed();
    const engine = engineFor(storage);
    const first = await engine.searchInstances(ORG, { ...baseFilter, limit: 1 });
    if (!first.nextCursor) throw new Error("expected a continuation");

    // limit is deliberately outside the query binding.
    const next = await engine.searchInstances(ORG, {
      ...baseFilter,
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(next.items.map((item) => item.id)[0]).toBe(c.id);
    expect(next.items).toHaveLength(2);
    expect(next.items.map((item) => item.id)).not.toContain(d.id);

    for (const changed of [
      { ...baseFilter, search: "order-a" },
      { ...baseFilter, states: ["active"] },
      { ...baseFilter, contextDateField: undefined },
    ]) {
      await expect(
        engine.searchInstances(ORG, {
          ...changed,
          limit: 1,
          cursor: first.nextCursor,
        }),
      ).rejects.toMatchObject({
        name: "InvalidCursorError",
        code: "INVALID_CURSOR",
        httpStatus: 400,
        reason: "wrong_query",
      });
    }
  });

  it("rejects malformed/tampered cursors instead of falling back to page one", async () => {
    const { storage } = await seed();
    const engine = engineFor(storage);
    for (const cursor of ["not-a-token", "pc1.test.aGVsbG8"]) {
      const error = await engine
        .searchInstances(ORG, { ...baseFilter, limit: 1, cursor })
        .catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(InvalidCursorError);
      expect(error).toMatchObject({ code: "INVALID_CURSOR", httpStatus: 400 });
    }
  });

  it("carries the shared opaque position through commerce.orders.search and binds its filters", async () => {
    const { storage, c, d } = await seed();
    const engine = engineFor(storage);
    const capabilities = createCommerceCapabilities({
      runtime: {
        getInstance: (orgId, id) => engine.getInstance(orgId, id),
        transition: (orgId, id, event, params, expectedRevision) =>
          engine.transition(orgId, id, event, params, expectedRevision),
        searchInstances: (orgId, query) => engine.searchInstances(orgId, query),
      },
      integrations: { call: async <T>() => ({}) as T },
      checkoutProviders: {},
    });
    const context = { orgId: ORG, requestId: "req-1", idempotencyKey: "req-1" };

    const first = await capabilities["commerce.orders.search"]({ limit: 1 }, context);
    expect((first as { items: Array<{ id: string }> }).items.map((item) => item.id)).toEqual([
      d.id,
    ]);
    const cursor = (first as { nextCursor: string | null }).nextCursor;
    expect(cursor).toEqual(expect.any(String));
    if (!cursor) throw new Error("expected an order continuation");

    const second = await capabilities["commerce.orders.search"]({ limit: 1, cursor }, context);
    expect((second as { items: Array<{ id: string }> }).items.map((item) => item.id)).toEqual([
      c.id,
    ]);

    await expect(
      capabilities["commerce.orders.search"]({ limit: 1, cursor, status: "cancelled" }, context),
    ).rejects.toMatchObject({ code: "INVALID_CURSOR", httpStatus: 400, reason: "wrong_query" });
  });
});
