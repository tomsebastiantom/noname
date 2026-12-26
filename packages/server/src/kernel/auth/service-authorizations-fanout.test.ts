import { beforeEach, describe, expect, it, vi } from "vitest";

const fanoutState = vi.hoisted(() => ({
  onMessage: null as ((raw: string) => void) | null,
  publish: vi.fn(async (_payload: unknown) => {}),
}));

vi.mock("../runtime/redis-fanout", () => ({
  createRedisFanout: (options: { onMessage: (raw: string) => void }) => {
    fanoutState.onMessage = options.onMessage;
    return {
      isActive: () => true,
      publish: fanoutState.publish,
    };
  },
}));

import { eventBus, initEventBus } from "../runtime/event-bus";
import {
  cachedProjectRoles,
  clearProjectRolesCache,
  PROJECT_ROLES_CHANGED_EVENT,
} from "./service-authorizations";

const rows = [{ user: { id: "sa-1" }, roles: [{ key: "editor" }] }];
const target = { orgId: "org-1", projectId: "proj-1", userId: "sa-1" };

beforeEach(() => {
  initEventBus();
  clearProjectRolesCache();
  fanoutState.publish.mockClear();
});

describe("project-role cache invalidation over the Redis fan-out", () => {
  it("publishes the role-change hint to the fan-out transport", async () => {
    await eventBus.publish(PROJECT_ROLES_CHANGED_EVENT, target);

    expect(fanoutState.publish).toHaveBeenCalledTimes(1);
    const sent = fanoutState.publish.mock.calls[0]?.[0] as {
      event?: string;
      payload?: unknown;
      origin?: string;
    };
    expect(sent.event).toBe(PROJECT_ROLES_CHANGED_EVENT);
    expect(sent.payload).toEqual(target);
    expect(typeof sent.origin).toBe("string");
    expect(sent.origin).not.toBe("");
  });

  it("evicts when the Redis fan-out delivers another replica's role-change message", async () => {
    const list = vi.fn(async () => rows);
    await cachedProjectRoles(list, target.orgId, target.projectId, target.userId, () => 1_000);

    expect(fanoutState.onMessage).toBeTypeOf("function");
    fanoutState.onMessage?.(
      JSON.stringify({
        event: PROJECT_ROLES_CHANGED_EVENT,
        payload: target,
        origin: "another-replica",
      }),
    );
    // The fan-out callback dispatches locally without awaiting; let its microtask settle.
    await Promise.resolve();

    await cachedProjectRoles(list, target.orgId, target.projectId, target.userId, () => 1_000);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("ignores its own fan-out echo, because the local dispatch already handled it", async () => {
    const list = vi.fn(async () => rows);
    await cachedProjectRoles(list, target.orgId, target.projectId, target.userId, () => 1_000);

    // Publish for an unrelated key to learn this instance's origin without evicting the target.
    await eventBus.publish(PROJECT_ROLES_CHANGED_EVENT, {
      orgId: "org-other",
      projectId: "proj-other",
      userId: "user-other",
    });
    const sent = fanoutState.publish.mock.calls.at(-1)?.[0] as { origin?: string };
    expect(typeof sent.origin).toBe("string");

    fanoutState.onMessage?.(
      JSON.stringify({
        event: PROJECT_ROLES_CHANGED_EVENT,
        payload: target,
        origin: sent.origin,
      }),
    );
    await Promise.resolve();

    await cachedProjectRoles(list, target.orgId, target.projectId, target.userId, () => 1_000);
    expect(list).toHaveBeenCalledTimes(1);
  });
});
