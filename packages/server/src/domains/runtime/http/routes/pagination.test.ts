import { PERMISSIONS } from "@noname/auth";
import type { StateMachineDefinition } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { createStateMachineRuntime } from "../../engine";
import { createMemoryStateMachineStorage } from "../../memory-storage";
import type { StateMachineInstanceDTO } from "../../ports";
import { createRuntimeRoutes } from "../api";

const { denyMock } = vi.hoisted(() => ({ denyMock: vi.fn() }));
vi.mock("../../../../kernel/auth/http/deny-unless", () => ({ denyUnless: denyMock }));

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "33".repeat(32) }],
});

function definition(name: string, version = 1): StateMachineDefinition {
  return { name, initial: "ready", states: { ready: { final: true } }, version };
}

function pageBody<T>(body: unknown): { items: T[]; nextCursor: string | null } {
  return (body as { data: { items: T[]; nextCursor: string | null } }).data;
}

async function setup() {
  const clock = { now: Date.parse("2026-04-01T00:00:00.000Z") };
  const storage = createMemoryStateMachineStorage({ now: () => new Date(clock.now) });
  const engine = createStateMachineRuntime(
    storage,
    {},
    {
      computer: {} as never,
      cursorCodec: TEST_CURSOR_CODEC,
    },
  );
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-test-org") ?? "org-1");
    c.set("userId", c.req.header("x-test-user") ?? "");
    await next();
  });
  app.route(
    "/",
    createRuntimeRoutes(
      engine,
      { get: async () => ({ publishableKey: "store-key" }) } as never,
      "cart",
      { cursorCodec: TEST_CURSOR_CODEC },
    ),
  );
  for (const name of ["alpha", "beta", "gamma"]) {
    await storage.saveDefinition("org-1", definition(name));
  }
  await storage.saveDefinition("org-2", definition("delta"));

  const created: Array<{ instance: StateMachineInstanceDTO; createdAt: number }> = [];
  const create = async (
    stateMachine: string,
    currentState: string,
    context: Record<string, unknown>,
    createdAt: number,
  ) => {
    clock.now = createdAt;
    created.push({
      instance: await storage.createInstance("org-1", stateMachine, currentState, context, 1),
      createdAt,
    });
  };
  await create("order", "new", { ownerUserId: "not-a-cart" }, 3000);
  await create("cart", "active", { ownerUserId: "user-1", guest: false }, 2000);
  await create("cart", "active", { ownerUserId: "user-2", guest: false }, 2000);
  await create("cart", "active", { guest: true }, 2000);
  await create("cart", "active", { ownerUserId: "user-1", guest: false }, 1000);
  await create("order", "old", {}, 1000);
  await storage.createInstance("org-2", "order", "other-org", {}, 1);
  return { app, storage, created };
}

async function walkInstances(
  app: Hono,
  user: string,
  limit: number,
): Promise<StateMachineInstanceDTO[]> {
  const items: StateMachineInstanceDTO[] = [];
  let cursor: string | null = null;
  for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set("cursor", cursor);
    const response = await app.request(`/instances?${query}`, {
      headers: { "x-test-user": user },
    });
    expect(response.status).toBe(200);
    const data = pageBody<StateMachineInstanceDTO>(await response.json());
    expect(Object.keys(data).sort()).toEqual(["items", "nextCursor"]);
    items.push(...data.items);
    cursor = data.nextCursor;
    if (!cursor) return items;
  }
  throw new Error("instance walk did not terminate");
}

describe("runtime list cursor pages", () => {
  beforeEach(() => {
    denyMock.mockReset();
    denyMock.mockResolvedValue(null);
  });

  it("walks definitions in name order with the shared page envelope and preserves limit", async () => {
    const { app } = await setup();

    const first = await app.request("/definitions?limit=1");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      data: { items: Array<{ name: string }>; nextCursor: string | null };
    };
    expect(Object.keys(firstBody.data).sort()).toEqual(["items", "nextCursor"]);
    expect(firstBody.data.items.map((item) => item.name)).toEqual(["alpha"]);
    expect(firstBody.data.nextCursor).toEqual(expect.any(String));
    // The cursor is bound to the query, not to the page size.
    const cursor = firstBody.data.nextCursor;
    if (!cursor) throw new Error("expected a continuation");

    const rest = await app.request(`/definitions?limit=2&cursor=${encodeURIComponent(cursor)}`);
    expect(rest.status).toBe(200);
    const restBody = pageBody<{ name: string }>(await rest.json());
    expect(restBody.items.map((item) => item.name)).toEqual(["beta", "gamma"]);
    expect(restBody.nextCursor).toBeNull();

    // Org isolation: org-2's delta is not in org-1's page.
    const other = await app.request("/definitions?limit=10", {
      headers: { "x-test-org": "org-2" },
    });
    expect(pageBody<{ name: string }>(await other.json()).items.map((item) => item.name)).toEqual([
      "delta",
    ]);
  });

  it("filters cart visibility in the store query and pages tied timestamps without gaps", async () => {
    const { app, created } = await setup();

    const expectedFor = (user: string): string[] =>
      created
        .filter(({ instance }) => {
          if (instance.stateMachine !== "cart") return true;
          const owner = instance.context.ownerUserId;
          if (typeof owner === "string" && owner.length > 0) return owner === user;
          return !owner && instance.context.guest === true;
        })
        .sort((left, right) =>
          left.createdAt !== right.createdAt
            ? right.createdAt - left.createdAt
            : left.instance.id < right.instance.id
              ? 1
              : left.instance.id > right.instance.id
                ? -1
                : 0,
        )
        .map(({ instance }) => instance.id);

    const user1Expected = expectedFor("user-1");
    expect(user1Expected.length).toBeGreaterThan(3);
    for (const limit of [1, 2]) {
      const walked = await walkInstances(app, "user-1", limit);
      expect(walked.map((item) => item.id)).toEqual(user1Expected);
      expect(new Set(walked.map((item) => item.id)).size).toBe(walked.length);
    }

    const user1 = await walkInstances(app, "user-1", 10);
    const user2 = await walkInstances(app, "user-2", 10);
    const anonymous = await walkInstances(app, "", 10);
    const user1Ids = new Set(user1.map((item) => item.id));
    const user2Ids = new Set(user2.map((item) => item.id));
    expect(
      user1Ids.has(
        created.find(({ instance }) => instance.context.ownerUserId === "user-2")!.instance.id,
      ),
    ).toBe(false);
    expect(
      user2Ids.has(
        created.find(({ instance }) => instance.context.ownerUserId === "user-1")!.instance.id,
      ),
    ).toBe(false);
    expect(anonymous.every((item) => item.stateMachine !== "cart")).toBe(true);
    // Org isolation.
    expect(user1.some((item) => item.orgId !== "org-1")).toBe(false);
  });

  it("rejects legacy/invalid pagination and wrong-kind cursors with named 400s", async () => {
    const { app } = await setup();

    const definitions = await app.request("/definitions?limit=1");
    const definitionsCursor = pageBody(await definitions.json()).nextCursor;
    if (!definitionsCursor) throw new Error("expected definitions continuation");

    const wrongKind = await app.request(
      `/instances?limit=1&cursor=${encodeURIComponent(definitionsCursor)}`,
      { headers: { "x-test-user": "user-1" } },
    );
    expect(wrongKind.status).toBe(400);
    expect(await wrongKind.json()).toMatchObject({
      code: "INVALID_CURSOR",
      details: { field: "cursor", reason: "wrong_kind" },
    });

    for (const query of ["limit=0", "limit=-1", "limit=1.5", "limit=abc"]) {
      const response = await app.request(`/instances?${query}`, {
        headers: { "x-test-user": "user-1" },
      });
      expect(response.status, query).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_PAGE_LIMIT" });
    }

    const legacyOffset = await app.request("/instances?offset=1", {
      headers: { "x-test-user": "user-1" },
    });
    expect(legacyOffset.status).toBe(400);
    expect(await legacyOffset.json()).toMatchObject({ code: "BAD_REQUEST" });

    for (const [path, query] of [
      ["/instances", "cursor=not-a-token"],
      ["/definitions", "cursor=not-a-token"],
    ] as const) {
      const response = await app.request(`${path}?${query}`, {
        headers: { "x-test-user": "user-1" },
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_CURSOR" });
    }

    const capped = await app.request("/instances?limit=500", {
      headers: { "x-test-user": "user-1" },
    });
    expect(capped.status).toBe(200);
    const cappedBody = pageBody<StateMachineInstanceDTO>(await capped.json());
    expect(cappedBody.items.length).toBeLessThanOrEqual(200);
    expect(cappedBody.nextCursor).toBeNull();
  });

  it("keeps the route permissions: STOREFRONT_VIEW for instances and RUNTIME_READ for definitions", async () => {
    const { app } = await setup();
    denyMock.mockImplementation(async (c, permission) =>
      permission === PERMISSIONS.STOREFRONT_VIEW ? c.json({ error: "Forbidden" }, 403) : null,
    );
    const instancesDenied = await app.request("/instances");
    expect(instancesDenied.status).toBe(403);
    expect(denyMock).toHaveBeenLastCalledWith(expect.anything(), PERMISSIONS.STOREFRONT_VIEW);
    expect((await app.request("/definitions")).status).toBe(200);

    denyMock.mockReset();
    denyMock.mockImplementation(async (c, permission) =>
      permission === PERMISSIONS.RUNTIME_READ ? c.json({ error: "Forbidden" }, 403) : null,
    );
    const definitionsDenied = await app.request("/definitions");
    expect(definitionsDenied.status).toBe(403);
    expect(denyMock).toHaveBeenLastCalledWith(expect.anything(), PERMISSIONS.RUNTIME_READ);
    expect((await app.request("/instances", { headers: { "x-test-user": "user-1" } })).status).toBe(
      200,
    );
  });
});
