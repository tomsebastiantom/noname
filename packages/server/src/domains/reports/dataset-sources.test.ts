import { describe, expect, it } from "vitest";
import { boundInstant } from "./dataset-sources";

/**
 * The stored range must mean what the request meant (RFC §4: "resolved at export time and stored resolved").
 *
 * A bound that cannot be parsed used to become `null`, i.e. "no bound" — silently widening the export past the window the
 * operator asked for, which is a file that claims to be yesterday's orders and is not. It now fails closed through the
 * same parser the request went through.
 */
describe("stored range bounds", () => {
  it("reads a stored bound through the request's own parser", () => {
    expect(boundInstant("2026-11-24T00:00:00.000Z", "commerce.orders")?.toISOString()).toBe(
      "2026-11-24T00:00:00.000Z",
    );
    expect(boundInstant("2026-11-24", "commerce.orders")?.toISOString()).toBe(
      "2026-11-24T00:00:00.000Z",
    );
    // Offset-less means UTC, exactly as it does for a request.
    expect(boundInstant("2026-11-24T02:00:00", "commerce.orders")?.toISOString()).toBe(
      "2026-11-24T02:00:00.000Z",
    );
  });

  it("is open-ended only when there is no bound, never when there is an unreadable one", () => {
    expect(boundInstant(undefined, "commerce.orders")).toBeNull();
    expect(() => boundInstant("last tuesday", "commerce.orders")).toThrow(
      expect.objectContaining({ code: "CONTRACT_VIOLATION", httpStatus: 500 }),
    );
    expect(() => boundInstant("last tuesday", "commerce.orders")).toThrow(
      /report export spec range for commerce\.orders/,
    );
  });
});
