import { describe, expect, it } from "vitest";
import { applyQuietHours, localHourIn } from "./quiet-hours";

describe("localHourIn", () => {
  it("reads the hour in the requested zone", () => {
    const at = new Date("2026-01-15T04:00:00Z");
    expect(localHourIn("UTC", at)).toBe(4);
    expect(localHourIn("America/New_York", at)).toBe(23); // EST is UTC-5
  });

  it("returns null for an invalid zone instead of throwing", () => {
    expect(localHourIn("Not/AZone", new Date())).toBeNull();
  });
});

describe("applyQuietHours", () => {
  it("leaves a send inside the window alone", () => {
    const at = new Date("2026-01-15T14:00:00Z"); // 09:00 EST
    expect(
      applyQuietHours({ requestedAt: at, timezone: "America/New_York", transactional: false }),
    ).toEqual(at);
  });

  it("defers an overnight send to the start of the window", () => {
    const at = new Date("2026-01-15T04:00:00Z"); // 23:00 EST
    const result = applyQuietHours({
      requestedAt: at,
      timezone: "America/New_York",
      transactional: false,
    });
    expect(result.toISOString()).toBe("2026-01-15T13:00:00.000Z"); // 08:00 EST
  });

  it("defers an early-morning send to the same day's window", () => {
    const at = new Date("2026-01-15T11:30:00Z"); // 06:30 EST
    const result = applyQuietHours({
      requestedAt: at,
      timezone: "America/New_York",
      transactional: false,
    });
    expect(result.toISOString()).toBe("2026-01-15T13:00:00.000Z");
  });

  it("never defers transactional mail", () => {
    const at = new Date("2026-01-15T04:00:00Z");
    expect(
      applyQuietHours({ requestedAt: at, timezone: "America/New_York", transactional: true }),
    ).toEqual(at);
  });

  it("sends as requested when the recipient has no timezone", () => {
    const at = new Date("2026-01-15T04:00:00Z");
    expect(applyQuietHours({ requestedAt: at, timezone: null, transactional: false })).toEqual(at);
  });

  it("honours a custom window", () => {
    const at = new Date("2026-01-15T03:00:00Z"); // 03:00 UTC
    const result = applyQuietHours({
      requestedAt: at,
      timezone: "UTC",
      transactional: false,
      window: { startHour: 4, endHour: 6 },
    });
    expect(result.toISOString()).toBe("2026-01-15T04:00:00.000Z");
  });

  it("sends as requested when the window can never match", () => {
    const at = new Date("2026-01-15T03:00:00Z");
    const result = applyQuietHours({
      requestedAt: at,
      timezone: "UTC",
      transactional: false,
      window: { startHour: 8, endHour: 8 },
    });
    expect(result).toEqual(at);
  });
});
