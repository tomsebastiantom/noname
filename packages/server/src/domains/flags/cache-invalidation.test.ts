import { beforeEach, describe, expect, it, vi } from "vitest";
import { eventBus } from "../../kernel/runtime/event-bus";
import { createInMemoryFlagStorage } from "./adapters/mock";
import { registerFlagCacheInvalidation } from "./cache-invalidation";
import { resetEvaluationThrottle } from "./evaluation";
import { FlagEvents } from "./events";
import { createFlagService } from "./service";

beforeEach(() => {
  resetEvaluationThrottle();
});

describe("flag change events invalidate the evaluation cache", () => {
  it("invalidates on flag.created, flag.updated, and flag.archived for the changed tenant", async () => {
    const storage = createInMemoryFlagStorage();
    await storage.create("org-1", {
      key: "alpha",
      type: "boolean",
      description: "",
      defaultValue: false,
      offValue: false,
      targeting: [],
    });
    const listServing = vi.spyOn(storage, "listServing");
    const service = createFlagService(storage);
    registerFlagCacheInvalidation(service.invalidateServingFlags);

    await service.evaluate("org-1", {});
    expect(listServing).toHaveBeenCalledTimes(1);
    for (const event of [FlagEvents.CREATED, FlagEvents.UPDATED, FlagEvents.DELETED]) {
      await eventBus.publish(event, { orgId: "org-1", key: "alpha" });
      await service.evaluate("org-1", {});
    }
    expect(listServing).toHaveBeenCalledTimes(4);
  });
});
