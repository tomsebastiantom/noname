import { describe, expect, it } from "vitest";
import { jitteredTtlMs } from "./ttl";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

describe("jitteredTtlMs", () => {
  it("stays within ±10% by default", () => {
    for (let i = 0; i < 500; i++) {
      const value = jitteredTtlMs(SEVEN_DAYS_MS);
      expect(value).toBeGreaterThanOrEqual(SEVEN_DAYS_MS * 0.9);
      expect(value).toBeLessThanOrEqual(SEVEN_DAYS_MS * 1.1);
    }
  });

  it("returns whole milliseconds", () => {
    for (let i = 0; i < 200; i++) {
      expect(Number.isInteger(jitteredTtlMs(1_234_567))).toBe(true);
    }
  });

  it("honours a custom ratio", () => {
    for (let i = 0; i < 200; i++) {
      const value = jitteredTtlMs(1_000_000, 0.5);
      expect(value).toBeGreaterThanOrEqual(500_000);
      expect(value).toBeLessThanOrEqual(1_500_000);
    }
  });

  it("calls differ from each other, so a fleet does not expire at once", () => {
    const values = new Set(Array.from({ length: 20 }, () => jitteredTtlMs(SEVEN_DAYS_MS)));
    expect(values.size).toBeGreaterThan(1);
  });

  it("is exact when the ratio is zero", () => {
    expect(jitteredTtlMs(60_000, 0)).toBe(60_000);
  });

  it("never returns 0, even for a base of 0 ms", () => {
    expect(jitteredTtlMs(0)).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 100; i++) {
      expect(jitteredTtlMs(1)).toBeGreaterThanOrEqual(1);
    }
  });

  it("refuses a base that cannot be a TTL", () => {
    expect(() => jitteredTtlMs(-1)).toThrow(RangeError);
    expect(() => jitteredTtlMs(Number.NaN)).toThrow(RangeError);
    expect(() => jitteredTtlMs(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
