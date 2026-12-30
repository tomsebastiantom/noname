import { beforeEach, describe, expect, it, vi } from "vitest";

const fanoutState = vi.hoisted(() => ({
  onMessage: null as ((raw: string) => void) | null,
  publish: vi.fn(async (_payload: unknown) => {}),
}));

vi.mock("../../kernel/runtime/redis-fanout", () => ({
  createRedisFanout: (options: { onMessage: (raw: string) => void }) => {
    fanoutState.onMessage = options.onMessage;
    return {
      isActive: () => true,
      publish: fanoutState.publish,
    };
  },
}));

import { initEventBus } from "../../kernel/runtime/event-bus";
import { createInMemoryFlagStorage } from "./adapters/mock";
import { registerFlagCacheInvalidation } from "./cache-invalidation";
import { resetEvaluationThrottle } from "./evaluation";
import { FlagEvents } from "./events";
import { createFlagService } from "./service";

const invalidators = new Set<(orgId: string) => void>();
registerFlagCacheInvalidation((orgId) => {
  for (const invalidate of invalidators) invalidate(orgId);
});

async function settleFanout(): Promise<void> {
  // The fan-out callback dispatches without awaiting; flush the microtasks that deliver/publish.
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

async function seededService() {
  const storage = createInMemoryFlagStorage();
  const flag = await storage.create("org-1", {
    key: "alpha",
    type: "boolean",
    description: "",
    defaultValue: false,
    offValue: false,
    targeting: [],
  });
  const listServing = vi.spyOn(storage, "listServing");
  const service = createFlagService(storage);
  invalidators.add(service.invalidateServingFlags);
  return { storage, flag, listServing, service };
}

beforeEach(() => {
  initEventBus();
  resetEvaluationThrottle();
  invalidators.clear();
  fanoutState.publish.mockClear();
});

describe("flag cache invalidation over the Redis fan-out", () => {
  it("refreshes the cached serving flags when another replica's flag.updated arrives", async () => {
    const { storage, flag, listServing, service } = await seededService();

    const first = await service.evaluate("org-1", {});
    expect(first[0]?.value).toBe(false);
    expect(listServing).toHaveBeenCalledTimes(1);

    // A write on another replica changed storage; this replica still has its cached roster.
    await storage.update("org-1", flag.id, { defaultValue: true });
    expect(listServing).toHaveBeenCalledTimes(1);

    expect(fanoutState.onMessage).toBeTypeOf("function");
    fanoutState.onMessage?.(
      JSON.stringify({
        event: FlagEvents.UPDATED,
        payload: { orgId: "org-1", key: "alpha" },
        origin: "another-replica",
      }),
    );
    await settleFanout();

    const refreshed = await service.evaluate("org-1", {});
    expect(refreshed[0]?.value).toBe(true);
    expect(listServing).toHaveBeenCalledTimes(2);
  });

  it("invalidates once on a local flag update and ignores its own echoed message", async () => {
    const { flag, listServing, service } = await seededService();

    await service.evaluate("org-1", {});
    expect(listServing).toHaveBeenCalledTimes(1);
    // Evaluation publishes its own (unrelated) `flag.evaluated` event; isolate the explicit publish.
    await settleFanout();
    fanoutState.publish.mockClear();

    // A real local write invalidates synchronously and publishes the change to the fan-out.
    await service.update("org-1", flag.id, { defaultValue: true });
    await settleFanout();
    expect(fanoutState.publish).toHaveBeenCalledTimes(1);
    const sent = fanoutState.publish.mock.calls[0]?.[0] as {
      event?: string;
      payload?: unknown;
      origin?: string;
    };
    expect(sent.event).toBe(FlagEvents.UPDATED);
    expect(sent.payload).toEqual({ flagId: flag.id, orgId: "org-1", key: "alpha" });
    expect(typeof sent.origin).toBe("string");
    expect(sent.origin).not.toBe("");

    const updated = await service.evaluate("org-1", {});
    expect(updated[0]?.value).toBe(true);
    expect(listServing).toHaveBeenCalledTimes(2);

    expect(fanoutState.onMessage).toBeTypeOf("function");
    fanoutState.onMessage?.(
      JSON.stringify({
        event: sent.event,
        payload: sent.payload,
        origin: sent.origin,
      }),
    );
    await settleFanout();

    const stillCached = await service.evaluate("org-1", {});
    expect(stillCached[0]?.value).toBe(true);
    expect(listServing).toHaveBeenCalledTimes(2);
  });
});
