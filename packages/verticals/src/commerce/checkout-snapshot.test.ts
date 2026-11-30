import { describe, expect, it } from "vitest";
import {
  buildCheckoutSnapshot,
  CHECKOUT_SNAPSHOT_SCHEMA_VERSION,
  readCheckoutSnapshot,
} from "./checkout-snapshot";

/**
 * VER-06: one persisted object was validated three ways with three different rules, so a snapshot could be valid to
 * the list and invalid to the projection. These assertions pin the single rule.
 */
const valid = {
  schemaVersion: 1,
  currency: "CAD",
  minorUnitExponent: 2,
  totalMinor: 4200,
  lines: [{ productId: "p1", quantity: 2 }],
  capturedAt: "2026-11-30T00:00:00.000Z",
};

describe("checkout snapshot", () => {
  it("accepts a snapshot the writer produces", () => {
    const built = buildCheckoutSnapshot({
      currency: "cad",
      totalMinor: 4200,
      lines: [{ productId: "p1" }],
    });

    expect(built.schemaVersion).toBe(CHECKOUT_SNAPSHOT_SCHEMA_VERSION);
    expect(built.currency).toBe("CAD");
    expect(built.minorUnitExponent).toBe(2);
    expect(readCheckoutSnapshot(built)).toEqual({ ok: true, snapshot: built });
  });

  it("requires the schema version the old readers disagreed about", () => {
    const { schemaVersion: _dropped, ...withoutVersion } = valid;

    // One reader required `schemaVersion === 1`, one did not, and one checked neither.
    expect(readCheckoutSnapshot(withoutVersion)).toEqual({ ok: false, reason: "invalid" });
    expect(readCheckoutSnapshot({ ...withoutVersion, schemaVersion: 2 })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("treats capturedAt as optional but rejects a non-string one", () => {
    const { capturedAt: _dropped, ...withoutCaptured } = valid;

    expect(readCheckoutSnapshot(withoutCaptured).ok).toBe(true);
    expect(readCheckoutSnapshot({ ...valid, capturedAt: 1234 })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("normalizes the currency once instead of per reader", () => {
    const read = readCheckoutSnapshot({ ...valid, currency: "cad" });
    expect(read.ok && read.snapshot.currency).toBe("CAD");
    expect(readCheckoutSnapshot({ ...valid, currency: "not-a-currency" })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("rejects an added field rather than accepting it silently", () => {
    expect(readCheckoutSnapshot({ ...valid, amount: 42 })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("distinguishes absent from invalid", () => {
    expect(readCheckoutSnapshot(undefined)).toEqual({ ok: false, reason: "absent" });
    expect(readCheckoutSnapshot(null)).toEqual({ ok: false, reason: "absent" });
  });
});
