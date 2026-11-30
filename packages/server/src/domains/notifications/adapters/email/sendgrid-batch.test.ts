import { describe, expect, it, vi } from "vitest";
import { createSendGridWebhookAdapter } from "./sendgrid-webhook";

/**
 * SRV-CM-04: SendGrid batches many events per POST, and the parser built an array and returned `events[0] ?? null` — so a
 * batch of N applied one event and dropped N−1 silently. Analytics undercounted and bounces could be missed.
 */
const BATCH = JSON.stringify([
  {
    email: "a@example.test",
    timestamp: 1_700_000_000,
    event: "processed",
    sg_event_id: "evt-1",
    sg_message_id: "msg-1",
  },
  {
    email: "a@example.test",
    timestamp: 1_700_000_030,
    event: "delivered",
    sg_event_id: "evt-2",
    sg_message_id: "msg-1",
  },
  {
    email: "b@example.test",
    timestamp: 1_700_000_060,
    event: "bounce",
    sg_event_id: "evt-3",
    sg_message_id: "msg-2",
  },
]);

describe("sendgrid batch parsing", () => {
  it("returns every event in the POST", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("SENDGRID_WEBHOOK_PUBLIC_KEY", "");

    const parsed = createSendGridWebhookAdapter().parse({
      headers: {},
      rawBody: BATCH,
    });

    expect(parsed).toMatchObject({ kind: "events" });
    if (!parsed || !("events" in parsed)) throw new Error("expected events");
    expect(parsed.events).toHaveLength(3);
    expect(parsed.events.map((event) => event.eventType)).toEqual(["sent", "delivered", "bounced"]);
    expect(parsed.events.map((event) => event.providerEventId)).toEqual([
      "evt-1",
      "evt-2",
      "evt-3",
    ]);

    vi.unstubAllEnvs();
  });

  it("still refuses an empty or unparsable body", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("SENDGRID_WEBHOOK_PUBLIC_KEY", "");

    expect(createSendGridWebhookAdapter().parse({ headers: {}, rawBody: "not json" })).toBeNull();
    expect(createSendGridWebhookAdapter().parse({ headers: {}, rawBody: "[]" })).toBeNull();

    vi.unstubAllEnvs();
  });
});
