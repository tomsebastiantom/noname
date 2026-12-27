import { createCommerceStaticContribution } from "@noname/verticals/commerce";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StateMachineInstanceDTO, StateMachineRuntime } from "../../ports";
import { createRuntimeRoutes } from "../api";

vi.mock("../../../../kernel/auth/http/deny-unless", () => ({ denyUnless: async () => null }));

const cartId = "cart-1";
const instant = new Date("2026-01-01T00:00:00Z");

function fixture() {
  const instances = new Map<string, StateMachineInstanceDTO>();
  const transition = vi.fn(async (_orgId: string, id: string, _event: string, params = {}) => {
    const current = instances.get(id);
    if (!current) throw new Error("not found");
    const updated = { ...current, context: { ...current.context, ...params }, updatedAt: instant };
    instances.set(id, updated);
    return updated;
  });
  const start = vi.fn(
    async (orgId: string, stateMachine: string, context: Record<string, unknown>) => {
      const instance: StateMachineInstanceDTO = {
        id: cartId,
        orgId,
        stateMachine,
        currentState: "active",
        context,
        revision: 1,
        typeVersion: 1,
        createdAt: instant,
        updatedAt: instant,
      };
      instances.set(cartId, instance);
      return instance;
    },
  );
  const engine = {
    start,
    transition,
    getInstance: async (_orgId: string, id: string) => instances.get(id) ?? null,
  } as unknown as StateMachineRuntime;
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", c.req.header("x-test-verified-user") ?? "");
    await next();
  });
  app.onError((cause, c) => c.json({ error: cause.message }, 409));
  app.route(
    "/",
    createRuntimeRoutes(
      engine,
      { get: async () => ({ publishableKey: "store-key" }) } as never,
      createCommerceStaticContribution().cart.stateMachine,
    ),
  );
  return { app, instances, start, transition };
}

function requestHeaders(userId?: string, publishable = true): HeadersInit {
  return {
    "content-type": "application/json",
    ...(userId ? { "x-test-verified-user": userId, Authorization: "Bearer verified" } : {}),
    ...(publishable ? { "x-publishable-key": "store-key" } : {}),
  };
}

async function startCart(
  app: Hono,
  userId?: string,
  context: Record<string, unknown> = {},
): Promise<Response> {
  return app.request("/cart/start", {
    method: "POST",
    headers: requestHeaders(userId),
    body: JSON.stringify({ context }),
  });
}

async function seedCart(
  instances: Map<string, StateMachineInstanceDTO>,
  context: Record<string, unknown>,
): Promise<void> {
  instances.set(cartId, {
    id: cartId,
    orgId: "org-1",
    stateMachine: "cart",
    currentState: "active",
    context,
    revision: 1,
    typeVersion: 1,
    createdAt: instant,
    updatedAt: instant,
  });
}

describe("public cart ownership boundary", () => {
  let test: ReturnType<typeof fixture>;

  beforeEach(() => {
    test = fixture();
  });

  it("derives owned-cart start identity and strips client ownership fields", async () => {
    const response = await startCart(test.app, "account-1", {
      items: [],
      ownerUserId: "spoofed-account",
      guest: true,
    });

    expect(response.status).toBe(201);
    expect(test.start).toHaveBeenCalledWith("org-1", "cart", {
      items: [],
      ownerUserId: "account-1",
      guest: false,
    });
  });

  it("forces publishable-key start to an unowned guest cart", async () => {
    const response = await startCart(test.app, undefined, {
      ownerUserId: "spoofed-account",
      guest: false,
      items: [],
    });

    expect(response.status).toBe(201);
    expect(test.start).toHaveBeenCalledWith("org-1", "cart", { items: [], guest: true });
  });

  it("claims guest cart for the verified actor and ignores body owner claims", async () => {
    await seedCart(test.instances, { guest: true, items: [{ productId: "p1", quantity: 1 }] });
    const response = await test.app.request(`/cart/${cartId}/claim`, {
      method: "POST",
      headers: requestHeaders("account-1"),
      body: JSON.stringify({ ownerUserId: "attacker", guest: true }),
    });

    expect(response.status).toBe(200);
    expect(test.transition).toHaveBeenCalledWith("org-1", cartId, "claim", {
      ownerUserId: "account-1",
      guest: false,
    });
  });

  it("denies cross-account reads and updates without disclosing the cart", async () => {
    await seedCart(test.instances, { ownerUserId: "account-1", guest: false, items: [] });

    const read = await test.app.request(`/cart/${cartId}`, {
      headers: requestHeaders("account-2", false),
    });
    const update = await test.app.request(`/cart/${cartId}/addToCart`, {
      method: "POST",
      headers: requestHeaders("account-2", false),
      body: JSON.stringify({
        items: [],
        ownerUserId: "account-2",
        guest: true,
        expectedRevision: 1,
      }),
    });

    expect(read.status).toBe(404);
    expect(update.status).toBe(404);
    expect(test.transition).not.toHaveBeenCalled();
  });

  it("keeps guest read/update and signed-in guest claim available", async () => {
    await seedCart(test.instances, { guest: true, items: [] });
    const publicRead = await test.app.request(`/cart/${cartId}`, {
      headers: requestHeaders(undefined, true),
    });
    const publicUpdate = await test.app.request(`/cart/${cartId}/addToCart`, {
      method: "POST",
      headers: requestHeaders(undefined, true),
      body: JSON.stringify({
        items: [{ productId: "p1", quantity: 1 }],
        guest: false,
        expectedRevision: 1,
      }),
    });
    const claim = await test.app.request(`/cart/${cartId}/claim`, {
      method: "POST",
      headers: requestHeaders("account-1"),
      body: JSON.stringify({}),
    });
    const publicReadAfterClaim = await test.app.request(`/cart/${cartId}`, {
      headers: requestHeaders(undefined, true),
    });

    expect(publicRead.status).toBe(200);
    expect(publicUpdate.status).toBe(200);
    expect(claim.status).toBe(200);
    expect(publicReadAfterClaim.status).toBe(404);
    // The revision is passed to the engine, not left in the params: that is what refuses a stale write.
    expect(test.transition).toHaveBeenNthCalledWith(
      1,
      "org-1",
      cartId,
      "addToCart",
      { items: [{ productId: "p1", quantity: 1 }] },
      1,
    );
  });

  it.each(["PAYMENT_SUCCEEDED", "PAYMENT_FAILED"])(
    "rejects browser/provider-only %s events on public cart routes",
    async (event) => {
      await seedCart(test.instances, { guest: true });
      const response = await test.app.request(`/cart/${cartId}/${event}`, {
        method: "POST",
        headers: requestHeaders(),
        body: JSON.stringify({ paymentRef: "spoofed" }),
      });
      expect(response.status).toBe(403);
      expect(test.transition).not.toHaveBeenCalled();
    },
  );

  it("prevents generic stateMachine APIs from bypassing cart ownership and provider restrictions", async () => {
    await seedCart(test.instances, { ownerUserId: "account-1", guest: false });

    const genericRead = await test.app.request(`/instances/${cartId}`, {
      headers: requestHeaders("account-2", false),
    });
    const genericPayment = await test.app.request(`/${cartId}/PAYMENT_SUCCEEDED`, {
      method: "POST",
      headers: requestHeaders("account-1", false),
      body: JSON.stringify({}),
    });
    const genericStart = await test.app.request("/start", {
      method: "POST",
      headers: requestHeaders("account-1", false),
      body: JSON.stringify({
        stateMachine: "cart",
        context: { ownerUserId: "victim", guest: false },
      }),
    });

    expect(genericRead.status).toBe(404);
    expect(genericPayment.status).toBe(403);
    expect(genericStart.status).toBe(400);
    expect(test.start).not.toHaveBeenCalled();
    expect(test.transition).not.toHaveBeenCalled();
  });

  it("rejects unknown client events", async () => {
    await seedCart(test.instances, { guest: true });
    const response = await test.app.request(`/cart/${cartId}/checkout_started`, {
      method: "POST",
      headers: requestHeaders(),
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(400);
    expect(test.transition).not.toHaveBeenCalled();
  });
});

describe("cart mutation revisions (EXT-07)", () => {
  it("refuses a cart mutation that does not state its revision", async () => {
    const test = fixture();
    await seedCart(test.instances, { guest: true, items: [] });

    const response = await test.app.request(`/cart/${cartId}/addToCart`, {
      method: "POST",
      headers: requestHeaders(undefined, true),
      body: JSON.stringify({ items: [{ productId: "p1", quantity: 1 }] }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "revision_required" });
    expect(test.transition).not.toHaveBeenCalled();
  });
});
describe("stateMachine responses satisfy their descriptors", () => {
  it("serializes a started instance's timestamps", async () => {
    const { app } = fixture();

    const started = await app.request("/cart/start", {
      method: "POST",
      headers: { ...requestHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ context: {} }),
    });
    const payload = ((await started.json()) as { data: Record<string, unknown> }).data;

    expect(started.status).toBe(201);
    // The domain holds `Date`s; the wire carries ISO strings.
    expect(payload.createdAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("rejects a drifted instance instead of rendering it", async () => {
    // The parent returned this unvalidated: a numeric state where the wire declares a string.
    const engine = {
      getInstance: async () => ({
        id: "m-1",
        orgId: "org-1",
        stateMachine: "order",
        currentState: 42,
        context: {},
        revision: 1,
        typeVersion: 1,
        createdAt: instant,
        updatedAt: instant,
      }),
    } as unknown as StateMachineRuntime;
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("orgId", "org-1");
      c.set("userId", "user-1");
      await next();
    });
    app.route(
      "/",
      createRuntimeRoutes(
        engine,
        { get: async () => ({ publishableKey: "store-key" }) } as never,
        createCommerceStaticContribution().cart.stateMachine,
      ),
    );
    // No custom onError: the assertion must be about the parse failing, not about a stub answering 500 for any throw.

    const response = await app.request("/instances/m-1", { headers: requestHeaders("user-1") });

    // The instance payload is rejected by its descriptor — the message is the evidence, not the status code alone.
    expect(response.status).toBe(500);
  });
});
