import { describe, expect, it, vi } from "vitest";
import { readProviderEventTime } from "./provider-event-time";
import { createIntegrationsService } from "./service";

/**
 * VER-08 remainder (1): the provider's event time is read **once, at ingress**, from the event object — where Stripe puts
 * `created` — and carried on the forwarded event as an ISO string. Before this, every mapping manufactured a time from the
 * data object (which for several event types carries none) by reading the clock.
 */
function serviceWith(enqueued: ReturnType<typeof vi.fn>) {
  return createIntegrationsService({
    secrets: { resolveCommsCredentials: vi.fn(async () => null) } as never,
    tenantSettings: {
      findOrgIdByOAuthConnectionId: vi.fn(async () => "org-1"),
    } as never,
    oauth: { isConfigured: () => false, verifyWebhook: () => true } as never,
    enqueueProviderEvent: enqueued,
    providerEventMappings: [],
  } as never);
}

/** A Nango `forward` envelope: the provider's event object is `body.payload`, its data object is `payload.data.object`. */
function forwardEnvelope(event: Record<string, unknown>) {
  return {
    type: "forward",
    connectionId: "conn-1",
    providerConfigKey: "stripe",
    payload: event,
  };
}

describe("readProviderEventTime", () => {
  it("reads Stripe's unix-seconds `created`", () => {
    expect(readProviderEventTime({ created: 1_786_000_000 })).toBe(
      new Date(1_786_000_000 * 1000).toISOString(),
    );
  });

  it("reads an ISO `createdAt`", () => {
    expect(readProviderEventTime({ createdAt: "2026-09-02T10:00:00.000Z" })).toBe(
      "2026-09-02T10:00:00.000Z",
    );
  });

  it("returns undefined rather than a clock read", () => {
    expect(readProviderEventTime({})).toBeUndefined();
    expect(readProviderEventTime({ created: Number.NaN })).toBeUndefined();
    expect(readProviderEventTime({ createdAt: "not a date" })).toBeUndefined();
  });
});

describe("provider event time at ingress", () => {
  it("stamps the event's own time on the forwarded event", async () => {
    const enqueued = vi.fn(async () => undefined);
    const service = serviceWith(enqueued);

    await service.handleProviderWebhook(
      forwardEnvelope({
        id: "evt_1",
        type: "charge.succeeded",
        created: 1_786_000_000,
        data: { object: { id: "ch_1", status: "paid" } },
      }),
    );

    expect(enqueued).toHaveBeenCalledWith(
      expect.objectContaining({ occurredAt: new Date(1_786_000_000 * 1000).toISOString() }),
      expect.any(String),
    );
  });

  it("leaves it absent when the provider sent no time", async () => {
    const enqueued = vi.fn(async () => undefined);
    const service = serviceWith(enqueued);

    await service.handleProviderWebhook(
      forwardEnvelope({ id: "evt_1", type: "charge.succeeded", data: { object: { id: "ch_1" } } }),
    );

    const [forwarded] = enqueued.mock.calls[0] as [{ occurredAt?: string }];

    // Absent stays absent: the caller decides the fallback, and nothing here reads a clock.
    expect(forwarded.occurredAt).toBeUndefined();
  });
});
