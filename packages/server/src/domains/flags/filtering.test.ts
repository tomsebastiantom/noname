import { describe, expect, it } from "vitest";
import { normalizeFlagFilters } from "./filtering";
import { flagListFingerprint } from "./pagination";

const SCHEMA_ID = "00000000-0000-4000-8000-000000000001";
const STATUSES = ["active", "inactive", "archived"] as const;
const TYPES = ["boolean", "multivariate", "percentage"] as const;

describe("canonical flag filters", () => {
  it("maps wire values once: trimmed q, blank q dropped, empty schemaId to unscoped null", () => {
    expect(
      normalizeFlagFilters({
        status: "active",
        type: "boolean",
        schemaId: "",
        q: "  summer  ",
      }),
    ).toEqual({ status: "active", type: "boolean", schemaId: null, q: "summer" });
    expect(normalizeFlagFilters({ schemaId: SCHEMA_ID })).toEqual({ schemaId: SCHEMA_ID });
    expect(normalizeFlagFilters({ schemaId: null, q: "   " })).toEqual({ schemaId: null });
    expect(normalizeFlagFilters({ q: "   " })).toEqual({});
  });

  it.each(STATUSES)("preserves status %s and fingerprints it distinctly", (status) => {
    const normalized = normalizeFlagFilters({ status, schemaId: "" });
    expect(normalized).toEqual({ status, schemaId: null });
    expect(flagListFingerprint(normalized)).not.toBe(
      flagListFingerprint(normalizeFlagFilters({ schemaId: "" })),
    );
  });

  it.each(TYPES)("preserves type %s and fingerprints it distinctly", (type) => {
    const normalized = normalizeFlagFilters({ type, schemaId: "" });
    expect(normalized).toEqual({ type, schemaId: null });
    expect(flagListFingerprint(normalized)).not.toBe(
      flagListFingerprint(normalizeFlagFilters({ schemaId: "" })),
    );
  });

  it("trims q, treats whitespace-only q as absent, and fingerprints the normalized search", () => {
    const base = flagListFingerprint(normalizeFlagFilters({}));
    const blank = normalizeFlagFilters({ q: "   ", schemaId: "" });
    expect(blank).toEqual({ schemaId: null });
    expect(flagListFingerprint(blank)).not.toBe(base);
    const trimmed = normalizeFlagFilters({ q: " summer ", schemaId: "" });
    expect(trimmed).toEqual({ q: "summer", schemaId: null });
    expect(flagListFingerprint(trimmed)).not.toBe(flagListFingerprint(blank));
    expect(flagListFingerprint(trimmed)).toBe(
      flagListFingerprint(normalizeFlagFilters({ q: "summer", schemaId: "" })),
    );
  });

  it("fingerprints explicit unscoped null, absent schemaId and a UUID differently", () => {
    const base = flagListFingerprint(normalizeFlagFilters({}));
    const unscoped = normalizeFlagFilters({ schemaId: "" });
    expect(unscoped).toEqual({ schemaId: null });
    expect(flagListFingerprint(unscoped)).not.toBe(base);
    expect(flagListFingerprint(unscoped)).toBe(
      flagListFingerprint(normalizeFlagFilters({ schemaId: null })),
    );
    const scoped = normalizeFlagFilters({ schemaId: SCHEMA_ID });
    expect(scoped).toEqual({ schemaId: SCHEMA_ID });
    expect(flagListFingerprint(scoped)).not.toBe(base);
    expect(flagListFingerprint(scoped)).not.toBe(flagListFingerprint(unscoped));
  });
});
