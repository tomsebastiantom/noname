import { describe, expect, it } from "vitest";
import { nextDeliveryStatus } from "./delivery-state";

/**
 * SRV-CM-02: delivery status was written from ten sites, nine unguarded, so a late `undelivered` callback overwrote a
 * successful delivery and a retry could reset a `delivered` row to `queued`. Providers deliver callbacks unordered, so
 * this is the normal case, not a rare race.
 */
describe("delivery transitions", () => {
  it("allows the forward path", () => {
    expect(nextDeliveryStatus("queued", "sent")).toBe("sent");
    expect(nextDeliveryStatus("sending", "sent")).toBe("sent");
    expect(nextDeliveryStatus("sent", "delivered")).toBe("delivered");
    expect(nextDeliveryStatus("sent", "bounced")).toBe("bounced");
    expect(nextDeliveryStatus("sent", "complained")).toBe("complained");
  });

  it("ignores an event that arrives after a terminal state", () => {
    // The regression the finding records: delivered → failed from a late callback.
    expect(nextDeliveryStatus("delivered", "failed")).toBeNull();
    expect(nextDeliveryStatus("delivered", "delivered")).toBeNull();
    expect(nextDeliveryStatus("bounced", "delivered")).toBeNull();
    expect(nextDeliveryStatus("complained", "sent")).toBeNull();
    expect(nextDeliveryStatus("cancelled", "queued" as never)).toBeNull();
  });

  it("ignores a duplicate sent", () => {
    // Provider retries are idempotent; a second `sent` must not log a transition.
    expect(nextDeliveryStatus("sent", "sent")).toBeNull();
  });

  it("only cancels something that has not been sent", () => {
    expect(nextDeliveryStatus("queued", "cancel")).toBe("cancelled");
    expect(nextDeliveryStatus("sent", "cancel")).toBeNull();
  });

  it("records a failure from either side of sending", () => {
    expect(nextDeliveryStatus("queued", "failed")).toBe("failed");
    expect(nextDeliveryStatus("sent", "failed")).toBe("failed");
    expect(nextDeliveryStatus("failed", "failed")).toBe("failed");
  });
});
