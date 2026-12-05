import { describe, expect, it } from "vitest";
import { canonicalJson, fingerprintOf } from "./canonical";

/**
 * Two consumers depend on this being order-independent: the seed's comparison against a `jsonb` column (whose key order is
 * Postgres', not the author's) and a parked `foreach`'s fingerprint of the list it iterates.
 */
describe("canonicalJson", () => {
  it("ignores object key order, recursively", () => {
    const authored = { b: 1, a: { d: 2, c: 3 } };
    const stored = { a: { c: 3, d: 2 }, b: 1 };

    expect(canonicalJson(authored)).toBe(canonicalJson(stored));
    expect(canonicalJson(authored)).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it("keeps array order — it is data, not a set", () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
    expect(canonicalJson([{ b: 1, a: 2 }])).toBe('[{"a":2,"b":1}]');
  });

  it("leaves primitives and null alone", () => {
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson("x")).toBe('"x"');
    expect(canonicalJson(0)).toBe("0");
  });
});

describe("fingerprintOf", () => {
  it("is stable across key order and changes with the value", () => {
    const a = fingerprintOf([{ email: "a@example.com", id: "u1" }]);
    const reordered = fingerprintOf([{ id: "u1", email: "a@example.com" }]);

    expect(a).toBe(reordered);
    expect(a).not.toBe(fingerprintOf([{ email: "a@example.com", id: "u2" }]));
    expect(a).not.toBe(fingerprintOf([{ email: "b@example.com", id: "u1" }]));
    expect(a).not.toBe(fingerprintOf([]));
  });

  it("stays short, because it is stored in a run's facts", () => {
    expect(fingerprintOf({ any: "value" }).length).toBeLessThanOrEqual(7);
  });
});
