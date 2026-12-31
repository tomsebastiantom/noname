import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrStartCart } from "./cart";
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
});
