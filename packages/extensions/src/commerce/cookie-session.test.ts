import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCart, getOrStartCart } from "./cart";
import { fetchCommerceOrders } from "./orders-admin-api";

function storage(seed: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(seed));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

function cartResponse() {
  return new Response(
    JSON.stringify({
      data: {
        id: "cart-new",
        currentState: "active",
        context: { items: [], total: 0, currency: "cad" },
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function stubSessionRuntime(cookie = "__Host-nn_csrf=ext-csrf") {
  vi.stubGlobal("document", { cookie });
  vi.stubGlobal("navigator", {
    locks: { request: (_name: string, work: () => Promise<unknown>) => Promise.resolve(work()) },
  });
}

beforeEach(() => {
  vi.stubGlobal("sessionStorage", storage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extension cookie-session transport", () => {
  it("sends the CSRF header and no Authorization/access token on capability calls", async () => {
    vi.stubGlobal("document", { cookie: "__Host-nn_csrf=ext-csrf" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { items: [], nextCursor: null } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("crypto", { randomUUID: vi.fn().mockReturnValue("cmd-key") });

    await fetchCommerceOrders({ search: "order-1" });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("x-csrf-token")).toBe("ext-csrf");
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("uses the cookie hint for signed-in cart calls (CSRF, no publishable key, no Authorization)", async () => {
    vi.stubGlobal("document", { cookie: "__Host-nn_csrf=cart-csrf" });
    vi.stubGlobal("sessionStorage", storage({ "noname:publishable_key": "store-key" }));
    const fetchMock = vi.fn().mockResolvedValue(cartResponse());
    vi.stubGlobal("fetch", fetchMock);

    await getOrStartCart();

    const headers = new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers);
    expect(headers.get("x-csrf-token")).toBe("cart-csrf");
    expect(headers.has("x-publishable-key")).toBe(false);
    expect(headers.has("Authorization")).toBe(false);
  });

  it("keeps anonymous cart calls on the publishable key and never a bearer token", async () => {
    vi.stubGlobal("document", { cookie: "" });
    vi.stubGlobal("sessionStorage", storage({ "noname:publishable_key": "store-key" }));
    const fetchMock = vi.fn().mockResolvedValue(cartResponse());
    vi.stubGlobal("fetch", fetchMock);

    await getOrStartCart();

    const headers = new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers);
    expect(headers.get("x-publishable-key")).toBe("store-key");
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.has("x-csrf-token")).toBe(false);
  });

  it("refreshes once and retries an orders capability call after a retryable near-expiry 401", async () => {
    stubSessionRuntime();
    let orderCalls = 0;
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/auth/session/refresh") {
        refreshCalls += 1;
        expect(new Headers(init?.headers).get("x-csrf-token")).toBe("ext-csrf");
        return Response.json({ data: { refreshed: true } }, { status: 200 });
      }
      orderCalls += 1;
      if (orderCalls === 1) {
        return Response.json(
          { error: "Session refresh required", code: "session_refresh_required" },
          { status: 401 },
        );
      }
      return Response.json({ data: { items: [], nextCursor: null } }, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchCommerceOrders({ search: "order-1" })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(orderCalls).toBe(2);
    expect(refreshCalls).toBe(1);
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/capabilities/commerce.orders.search",
      "/api/auth/session/refresh",
      "/api/capabilities/commerce.orders.search",
    ]);
    for (const call of fetchMock.mock.calls) {
      expect(new Headers((call[1] as RequestInit).headers).has("Authorization")).toBe(false);
    }
  });

  it("refreshes once and retries cart reads without clearing cart state on the retryable 401", async () => {
    stubSessionRuntime("__Host-nn_csrf=cart-csrf");
    const state = storage({ "noname:cart_instance_id": "cart-1" });
    vi.stubGlobal("sessionStorage", state);
    let cartCalls = 0;
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/session/refresh") {
        refreshCalls += 1;
        return Response.json({ data: { refreshed: true } }, { status: 200 });
      }
      cartCalls += 1;
      if (cartCalls === 1) {
        return Response.json(
          { error: "Session refresh required", code: "session_refresh_required" },
          { status: 401 },
        );
      }
      return Response.json(
        {
          data: {
            id: "cart-1",
            currentState: "active",
            context: { items: [], total: 0, currency: "cad" },
          },
        },
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const cart = await getCart();

    expect(cart.id).toBe("cart-1");
    expect(cartCalls).toBe(2);
    expect(refreshCalls).toBe(1);
    expect(state.getItem("noname:cart_instance_id")).toBe("cart-1");
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/runtime/cart/cart-1",
      "/api/auth/session/refresh",
      "/api/runtime/cart/cart-1",
    ]);
  });
});
