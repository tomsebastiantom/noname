import { describe, expect, it, vi } from "vitest";
import { getEmailSender } from "./email";
import { createAdapterRegistry } from "./provider-registry";

describe("createAdapterRegistry", () => {
  it("creates each adapter once and reuses it", () => {
    const factory = vi.fn(() => ({ id: "a" }));
    const resolve = createAdapterRegistry("test", { a: factory });

    expect(resolve("a")).toBe(resolve("a"));
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("names the channel in the failure for an unknown provider", () => {
    const resolve = createAdapterRegistry("carrier pigeon", {});

    expect(() => resolve("nope")).toThrowError(/No carrier pigeon adapter for provider: nope/);
  });

  it("is a table lookup, not a switch: a channel cannot accept another channel's provider", () => {
    // `twilio` is an SMS provider; the email registry must reject it rather than fall through a default.
    expect(() => getEmailSender("twilio" as never)).toThrowError(
      /No email adapter for provider: twilio/,
    );
  });
});
