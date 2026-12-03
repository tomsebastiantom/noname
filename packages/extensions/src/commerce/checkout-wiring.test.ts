import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkout } from "./cart";

/**
 * EXT-12: "checkout … still untested". `checkout()` is the storefront's whole payment entry point: it POSTs the cart to the commerce capability and then sends the
 * browser to the provider's URL. Neither half was asserted, so a change to the capability name, the idempotency header or the body shape would have surfaced only
 * in a live walk.
 */
function response(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const activeCart = {
  id: "cart-1",
  currentState: "active",
  context: { items: [{ productId: "sku-1", quantity: 1 }], total: 9999, currency: "cad" },
};

describe("storefront checkout wiring", () => {
  let assigned: string[];

  beforeEach(() => {
    assigned = [];
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => (key === "noname:cart_instance_id" ? "cart-1" : null),
      setItem: () => {},
      removeItem: () => {},
    });
    vi.stubGlobal("window", {
      location: {
        origin: "https://yogastore.localhost",
        assign: (url: string) => assigned.push(url),
      },
    });
  });

  it("posts the cart to the commerce capability and navigates to the provider URL", async () => {
    const fetchMock = vi
      .fn()
      // 1. reading the cart, 2. the checkout command itself.
      .mockResolvedValueOnce(response(activeCart))
      .mockResolvedValueOnce(
        response({ redirectUrl: "https://checkout.stripe.com/pay/cs_test_1" }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await checkout();

    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toContain("/api/capabilities/commerce.checkout");
    expect(init.method).toBe("POST");
    // Without the key a retry would start a second checkout for the same cart.
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBeTruthy();

    const body = JSON.parse(String(init.body)) as {
      input: { instanceId: string; integrationId: string; metadata: Record<string, string> };
    };
    expect(body.input.instanceId).toBe("cart-1");
    expect(body.input.integrationId).toBe("stripe");
    // The return URLs must point at this origin, or the user comes back to the wrong tenant.
    expect(body.input.metadata.successUrl).toBe("https://yogastore.localhost/?checkout=success");
    expect(body.input.metadata.cancelUrl).toBe("https://yogastore.localhost/?checkout=cancelled");

    expect(assigned).toEqual(["https://checkout.stripe.com/pay/cs_test_1"]);
  });
});
