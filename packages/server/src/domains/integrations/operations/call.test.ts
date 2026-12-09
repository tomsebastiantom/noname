import { describe, expect, it, vi } from "vitest";
import type { CallOperationOAuthPort } from "./call";
import { bindingFor, callOperation, providersForOperation } from "./call";

/**
 * §J step 5, the behavioural half (SRV-CM-12): the five cases the plan names, against fakes — no network, no tenant settings, no Nango.
 */
const oauth = (options: { connected?: boolean } = {}) => {
  const proxy = vi.fn(async () => ({ id: "cs_1" }));
  const port = {
    isConfigured: () => true,
    listIntegrations: async () => [
      { integrationId: "stripe", connected: options.connected !== false, displayName: "Stripe" },
    ],
    proxy,
  } as unknown as CallOperationOAuthPort;
  return { port, proxy };
};

const deps = (port: CallOperationOAuthPort, enabled: string[] = ["stripe"]) => ({
  oauth: port,
  enabledProviders: async () => new Set(enabled),
});

describe("integrations.call (SRV-CM-12 §J)", () => {
  it("rejects an unknown operation as a coded not-found", async () => {
    const { port } = oauth();
    await expect(callOperation(deps(port), "org-1", "checkout.delete", {})).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("validates the input and names the field", async () => {
    const { port } = oauth();
    await expect(
      // A float amount is refused by the operation's own schema, before any provider is contacted.
      callOperation(deps(port), "org-1", "checkout.create", {
        amountMinor: 19.99,
        currency: "CAD",
        aggregateInstanceId: "m1",
        orderRef: "o1",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", httpStatus: 400 });
  });

  it("refuses when no enabled provider serves the operation", async () => {
    const { port } = oauth();
    await expect(
      callOperation(deps(port, []), "org-1", "refund.create", {
        paymentReference: "pi_1",
        orderRef: "o1",
      }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("refuses when the provider is enabled but not connected, with the same coded error", async () => {
    const { port } = oauth({ connected: false });
    // A provider that is unconnected is reported like one that is not enabled: the caller cannot tell the two apart, and neither is actionable by them.
    await expect(
      callOperation(deps(port, ["stripe"]), "org-1", "refund.create", {
        paymentReference: "pi_1",
        orderRef: "o1",
      }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("builds the request from the binding and never from the caller", async () => {
    const { port, proxy } = oauth();
    await callOperation(deps(port), "org-1", "checkout.read", { sessionId: "cs/1" });

    expect(proxy).toHaveBeenCalledWith({
      orgId: "org-1",
      integrationId: "stripe",
      method: "GET",
      endpoint: "/v1/checkout/sessions/cs%2F1",
      data: undefined,
      params: undefined,
      headers: undefined,
    });
  });

  it("declares the form content type when a binding pre-encodes its body", async () => {
    const { port, proxy } = oauth();
    await callOperation(deps(port), "org-1", "checkout.create", {
      amountMinor: 9999,
      currency: "cad",
      aggregateInstanceId: "m1",
      orderRef: "o1",
      idempotencyKey: "idem-1",
    });

    const call = proxy.mock.calls[0]?.[0] as { data?: unknown; headers?: Record<string, string> };
    expect(typeof call.data).toBe("string");
    expect(call.headers).toMatchObject({
      "Idempotency-Key": "idem-1",
      "Content-Type": "application/x-www-form-urlencoded",
    });
  });

  it("cannot be given a path or a provider by the caller", async () => {
    const { port, proxy } = oauth();
    // The input carries an extra field; the schema strips it, so it never reaches the endpoint.
    await callOperation(deps(port), "org-1", "checkout.read", {
      sessionId: "cs_1",
      endpoint: "/v1/customers?limit=10000",
      integrationId: "attacker",
    });

    const call = (proxy.mock.calls[0] as unknown as [Record<string, unknown>])[0]!;
    expect(call.endpoint).toBe("/v1/checkout/sessions/cs_1");
    expect(call.integrationId).toBe("stripe");
  });

  it("registers Stripe for every canonical operation and nothing else", () => {
    expect(providersForOperation("checkout.create")).toEqual(["stripe"]);
    expect(providersForOperation("checkout.read")).toEqual(["stripe"]);
    expect(providersForOperation("refund.create")).toEqual(["stripe"]);
    expect(providersForOperation("stripe:balance.read")).toEqual([]);
    expect(bindingFor("stripe", "checkout.read")?.path).toBe("/v1/checkout/sessions/:sessionId");
  });
});
