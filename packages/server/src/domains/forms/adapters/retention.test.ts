import { describe, expect, it } from "vitest";
import { earliestPurgeInstant } from "./postgres";

describe("earliestPurgeInstant", () => {
  it("coerces the string timestamps postgres-js returns for min(timestamp)", () => {
    const result = earliestPurgeInstant("2026-12-01T00:00:00.000Z", null, 0);
    expect(result?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("takes whichever comes first — the retention window or the tombstone grace", () => {
    const result = earliestPurgeInstant(
      "2026-12-10T00:00:00.000Z",
      "2026-12-01T00:00:00.000Z",
      86_400_000,
    );
    expect(result?.toISOString()).toBe("2026-12-02T00:00:00.000Z");
  });

  it("still prefers a Date when the driver returns one", () => {
    const result = earliestPurgeInstant(new Date("2026-12-03T00:00:00.000Z"), null, 0);
    expect(result?.toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });

  it("returns null when nothing is scheduled", () => {
    expect(earliestPurgeInstant(null, null, 0)).toBeNull();
  });
});
