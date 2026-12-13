import { describe, expect, it } from "vitest";
import { presetKeyFromName, presetSummaryParts } from "./export-preset-model";

/**
 * Export presets in the panel (RFC-FORM-003 §6): the key the export URL carries must be a function of the name the
 * operator typed, because saving the same preset twice is a replacement — not a validation error about a duplicate key
 * the operator cannot see.
 */

describe("presetKeyFromName", () => {
  it("slugs a name into the shape the contract accepts", () => {
    expect(presetKeyFromName("Leads, last 30 days")).toBe("leads_last_30_days");
    expect(presetKeyFromName("  Contacts  ")).toBe("contacts");
    expect(presetKeyFromName("A/B test")).toBe("a_b_test");
  });

  it("keeps the key a key when the name starts with a digit or is punctuation", () => {
    expect(presetKeyFromName("30 days")).toBe("preset_30_days");
    expect(presetKeyFromName("!!!")).toBe("preset_export");
    expect(presetKeyFromName("")).toBe("preset_export");
  });

  it("caps the key at the contract's length", () => {
    const key = presetKeyFromName("x".repeat(120));
    expect(key.length).toBeLessThanOrEqual(48);
    expect(key).toMatch(/^[a-z][a-z0-9_-]*$/);
  });

  it("is stable: the same name always replaces the same preset", () => {
    expect(presetKeyFromName("Leads, last 30 days")).toBe(
      presetKeyFromName("leads,  last 30 dAYS"),
    );
  });
});

describe("presetSummaryParts", () => {
  it("names the columns, the status codes and the window as data", () => {
    // The words live in the panel's label bundle; this module must not own a sentence.
    expect(presetSummaryParts({ columns: "contact" })).toEqual({
      columns: "contact",
      statuses: [],
      range: { kind: "none" },
    });
    expect(
      presetSummaryParts({
        columns: "all",
        statuses: ["submitted", "partial"],
        range: { lastDays: 30 },
      }),
    ).toEqual({
      columns: "all",
      statuses: ["submitted", "partial"],
      range: { kind: "lastDays", days: 30 },
    });
    expect(
      presetSummaryParts({
        columns: "all",
        range: { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
      }),
    ).toEqual({ columns: "all", statuses: [], range: { kind: "range" } });
  });
});
