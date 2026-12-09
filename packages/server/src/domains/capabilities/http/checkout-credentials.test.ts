import { registerVerticalManifest, zitadelProjectRolesClaimKey } from "@noname/auth";
import { commerceManifest, createCommerceContribution } from "@noname/verticals/commerce";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import type { CapabilityIdempotencyStore } from "../idempotency";
import type { OrgMembership } from "../invoke";
import { capabilityEntries, createCapabilityRegistry } from "../registry";
import { registerCapabilityRoutes } from "./routes";

/**
 * E-06 — who may start a `commerce.checkout`.
 *
 * The decided contract (docs/2026-12-08/E-06-CHECKOUT-CREDENTIAL-CONTRACT.md): **both** credentials, each for its own
 * kind of cart, because that is what the descriptor (`publicAccess: "publishable-key"` plus an `authorize` gate) and
 * the handler already implement twice over:
 *
 * | Caller | Carts it may reserve | Everything else |
 * |---|---|---|
 * | publishable key, no token | an **unowned guest** cart (`guest: true`, no `ownerUserId`) | 401 without a key, 403 for an owned cart |
 * | signed-in token | a cart **it owns** (`ownerUserId === actor`) | 403 for another actor's cart or another tenant |
 *
 * These are endpoint tests of the real vertical contribution (`createCommerceContribution`) registered through the
 * real HTTP transport, so the policy that is pinned here is the one the browser walks: the guest lane that E-06
 * reported as a 403, and the signed-in lane whose credential the edge now forwards.
 */
vi.mock("../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: () => "proj-123",
}));

installTestJwks();
registerVerticalManifest(commerceManifest);

const ORG = "org-1";
const PUBLISHABLE_KEY = "pk_test_store";
const CART_ID = "11111111-1111-4111-8111-111111111111";

type StoredCart = {
  id: string;
  machineName: string;
  currentState: string;
  context: Record<string, unknown>;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};

function guestCart(): StoredCart {
  return {
    id: CART_ID,
    machineName: "cart",
    currentState: "active",
    context: { guest: true, currency: "CAD", items: [{ productId: "p1", quantity: 1 }] },
    revision: 2,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

function ownedCart(ownerUserId: string): StoredCart {
  return {
    ...guestCart(),
    context: {
      ownerUserId,
      guest: false,
      currency: "CAD",
      items: [{ productId: "p1", quantity: 1 }],
    },
  };
}

/**
 * A cart that behaves like the machine's: a transition merges its params into the context and advances the revision,
 * so the checkout handler's reserve-confirm sequence is exercised instead of stubbed out.
 */
function cartStore(initial: StoredCart) {
  let cart = initial;
  const transitions: string[] = [];
  return {
    transitions,
    machines: {
      getInstance: async () => cart,
      transition: async (
        _orgId: string,
        _id: string,
        event: string,
        params: Record<string, unknown>,
      ) => {
        transitions.push(event);
        cart = {
          ...cart,
          currentState: event === "checkout_reserving" ? "checkout_pending" : "awaiting_payment",
          context: { ...cart.context, ...params },
          revision: cart.revision + 1,
        };
        return cart;
      },
      searchInstances: async () => ({ items: [], nextCursor: null }),
    },
  };
}

function fakeIdempotency(): CapabilityIdempotencyStore {
  const records = new Map<string, { hash: string; claimToken: string; result?: unknown }>();
  let attempts = 0;
  return {
    async claim(orgId, capability, key, hash) {
      const id = `${orgId}:${capability}:${key}`;
      const existing = records.get(id);
      if (!existing) {
        const claimToken = `attempt-${++attempts}`;
        records.set(id, { hash, claimToken });
        return { kind: "claimed", claimToken };
      }
      if (existing.hash !== hash) return { kind: "conflict" };
      if (existing.result !== undefined) return { kind: "replay", result: existing.result };
      return { kind: "in_progress" };
    },
    async complete(orgId, capability, key, claimToken, result) {
      const id = `${orgId}:${capability}:${key}`;
      const existing = records.get(id);
      if (existing?.claimToken === claimToken) existing.result = result;
    },
    async fail(orgId, capability, key, claimToken) {
      const id = `${orgId}:${capability}:${key}`;
      if (records.get(id)?.claimToken === claimToken) records.delete(id);
    },
    async deleteExpiredBefore() {
      return 0;
    },
  };
}

type HarnessOptions = {
  cart: StoredCart;
  /** Is the token's actor a member of the resolved org? Wrong-tenant callers are not. */
  membership?: OrgMembership;
  /** The tenant has the commerce extension installed (what the live 403 in E-06 could also have been). */
  installed?: boolean;
};

function harness(options: HarnessOptions) {
  const store = cartStore(options.cart);
  const integrations = {
    call: vi.fn(async () => ({ id: "cs_test_1", url: "https://pay.test/x" })),
  };
  const contribution = createCommerceContribution({
    machines: store.machines as never,
    integrations: integrations as never,
    catalog: {
      findByType: async () => [
        { data: { productId: "p1", title: "Yoga mat", price: 10, currency: "CAD" } },
      ],
    },
    clock: { now: () => new Date(0) },
  });
  const app = new Hono();
  app.onError((_error, c) => c.json({ error: "failed" }, 500));
  // The origin boundary: org and user come from the edge-signed headers (orgMiddleware), never from the body.
  app.use("*", async (c, next) => {
    c.set("orgId", c.req.header("x-org-id") ?? ORG);
    c.set("userId", c.req.header("x-user-id") ?? "");
    await next();
  });
  registerCapabilityRoutes(
    app,
    createCapabilityRegistry(capabilityEntries(contribution.capabilities)),
    { get: async () => ({ publishableKey: PUBLISHABLE_KEY }) } as never,
    fakeIdempotency(),
    {
      isExtensionInstalled: async () => options.installed ?? true,
      membership: options.membership ?? (async () => true),
    },
  );
  return { app, transitions: store.transitions, integrations };
}

function tokenFor(userId: string, roles: readonly string[] = ["customer"]): string {
  return signTestToken({
    sub: userId,
    [zitadelProjectRolesClaimKey("proj-123")]: Object.fromEntries(roles.map((role) => [role, {}])),
  });
}

async function call(
  app: Hono,
  options: { path?: string; headers?: Record<string, string>; input?: unknown },
): Promise<Response> {
  return app.request(options.path ?? "/commerce.checkout", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Idempotency-Key": "checkout-1",
      ...options.headers,
    },
    body: JSON.stringify({
      input: options.input ?? { instanceId: CART_ID, integrationId: "stripe" },
    }),
  });
}

describe("commerce.checkout credentials (E-06)", () => {
  it("admits a publishable-key storefront caller with an unowned guest cart", async () => {
    const { app, transitions, integrations } = harness({ cart: guestCart() });

    const response = await call(app, { headers: { "x-publishable-key": PUBLISHABLE_KEY } });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { provider: "stripe", redirectUrl: "https://pay.test/x" },
    });
    // The real handler ran: it reserved the cart and asked the provider for a session with the trusted amount.
    expect(transitions).toEqual(["checkout_reserving", "checkout_started"]);
    expect(integrations.call).toHaveBeenCalledWith(
      ORG,
      "checkout.create",
      expect.objectContaining({ amountMinor: 1000, currency: "cad" }),
    );
  });

  it("admits a signed-in owner whose token the edge forwarded", async () => {
    const { app, integrations } = harness({ cart: ownedCart("account-1") });

    // Exactly what the edge now sends on this lane: the signed identity headers plus the caller's own credential.
    const response = await call(app, {
      headers: {
        Authorization: `Bearer ${tokenFor("account-1")}`,
        "x-user-id": "account-1",
        "x-org-id": ORG,
      },
    });

    expect(response.status).toBe(200);
    expect(integrations.call).toHaveBeenCalledOnce();
  });

  it("refuses a guest key on a cart the guest does not own", async () => {
    const { app, transitions, integrations } = harness({ cart: ownedCart("account-1") });

    const response = await call(app, { headers: { "x-publishable-key": PUBLISHABLE_KEY } });

    // A key is not an identity: it may only reserve a cart nobody owns yet (a guest's own cart).
    expect(response.status).toBe(403);
    expect(transitions).toEqual([]);
    expect(integrations.call).not.toHaveBeenCalled();
  });

  it("refuses a signed-in caller on another actor's cart", async () => {
    const { app, integrations } = harness({ cart: ownedCart("someone-else") });

    const response = await call(app, {
      headers: { Authorization: `Bearer ${tokenFor("account-1")}`, "x-user-id": "account-1" },
    });

    expect(response.status).toBe(403);
    expect(integrations.call).not.toHaveBeenCalled();
  });

  it("refuses a call with no credential at all", async () => {
    const { app, transitions } = harness({ cart: guestCart() });

    const response = await call(app, {});

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "Authentication required" });
    expect(transitions).toEqual([]);
  });

  it("refuses a publishable key that is not this tenant's", async () => {
    const { app, transitions } = harness({ cart: guestCart() });

    const response = await call(app, { headers: { "x-publishable-key": "pk_test_other_store" } });

    expect(response.status).toBe(401);
    expect(transitions).toEqual([]);
  });

  it("refuses an unverifiable token presented instead of a credential", async () => {
    const { app, transitions } = harness({ cart: ownedCart("account-1") });

    const response = await call(app, {
      headers: { Authorization: "Bearer not-a-token", "x-user-id": "" },
    });

    expect(response.status).toBe(401);
    expect(transitions).toEqual([]);
  });

  it("refuses a valid token from another tenant (wrong tenant is 403, not 401)", async () => {
    const { app, integrations } = harness({
      cart: ownedCart("account-1"),
      membership: async (orgId, actorId) => orgId === ORG && actorId === "member-1",
    });

    const response = await call(app, {
      headers: { Authorization: `Bearer ${tokenFor("account-1")}`, "x-user-id": "account-1" },
    });

    expect(response.status).toBe(403);
    expect(integrations.call).not.toHaveBeenCalled();
  });

  it("refuses checkout when the tenant does not have the commerce extension installed", async () => {
    const { app, transitions } = harness({ cart: guestCart(), installed: false });

    const response = await call(app, { headers: { "x-publishable-key": PUBLISHABLE_KEY } });

    // The other 403 shape a walk can meet: a valid key and cart, but the capability is not available in this tenant.
    // It is not a credential problem, so it must not be mistaken for one (E-06's live 403 had no way to say which).
    expect(response.status).toBe(403);
    expect(transitions).toEqual([]);
  });

  it("does not make an unrelated capability callable with a publishable key", async () => {
    const { app } = harness({ cart: guestCart() });

    const unfunded = await call(app, {
      path: "/commerce.orders.search",
      headers: { "x-publishable-key": PUBLISHABLE_KEY },
      input: {},
    });
    // A key authenticates a storefront origin, not an order reader: `commerce.orders.search` declares no
    // `publicAccess`, so the anonymous lane is refused before its handler or its permission are reached.
    expect(unfunded.status).toBe(401);

    const signedIn = await call(app, {
      path: "/commerce.orders.search",
      headers: {
        Authorization: `Bearer ${tokenFor("viewer-1", ["analyst", "commerce:viewer"])}`,
        "x-user-id": "viewer-1",
      },
      input: {},
    });
    expect(signedIn.status).toBe(200);
  });
});
