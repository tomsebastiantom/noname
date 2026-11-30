import { afterEach, describe, expect, it, vi } from "vitest";
import { createSendGridWebhookAdapter } from "./sendgrid-webhook";

const rawBody = JSON.stringify([
  {
    event: "delivered",
    sg_message_id: "abc.filter0001.123",
    sg_event_id: "evt_sg_1",
    timestamp: 1_512_345_678,
  },
]);

afterEach(() => vi.unstubAllEnvs());

describe("sendgrid webhook verification", () => {
  it("parses unsigned events outside production", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("COMMS_ALLOW_UNVERIFIED_WEBHOOKS", "");
    vi.stubEnv("SENDGRID_WEBHOOK_PUBLIC_KEY", "");

    const parsed = createSendGridWebhookAdapter().parse({ headers: {}, rawBody });
    // A list, because one POST may carry a batch (SRV-CM-04).
    expect(parsed).toMatchObject({
      kind: "events",
      events: [expect.objectContaining({ provider: "sendgrid", eventType: "delivered" })],
    });
  });

  it("rejects unsigned events in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COMMS_ALLOW_UNVERIFIED_WEBHOOKS", "");
    vi.stubEnv("SENDGRID_WEBHOOK_PUBLIC_KEY", "");

    expect(createSendGridWebhookAdapter().parse({ headers: {}, rawBody })).toBeNull();
  });

  it("accepts unsigned events in production only with the explicit escape hatch", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COMMS_ALLOW_UNVERIFIED_WEBHOOKS", "true");
    vi.stubEnv("SENDGRID_WEBHOOK_PUBLIC_KEY", "");

    const parsed = createSendGridWebhookAdapter().parse({ headers: {}, rawBody });
    expect(parsed).toMatchObject({
      kind: "events",
      events: [expect.objectContaining({ provider: "sendgrid" })],
    });
  });
});
