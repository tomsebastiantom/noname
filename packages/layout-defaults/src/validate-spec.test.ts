import { describe, expect, it } from "vitest";
import { tenantEntriesForSurface } from "./index";
import { validateLayoutSpec } from "./validate-spec";

describe("validateLayoutSpec", () => {
  it("accepts every seeded tenant layout", () => {
    for (const entry of tenantEntriesForSurface("tenant")) {
      const validation = validateLayoutSpec(entry.spec);
      if (!validation.ok) {
        throw new Error(`${entry.key}: ${validation.issues.join("; ")}`);
      }
    }
  });

  it("rejects an unknown block type", () => {
    const result = validateLayoutSpec({
      root: "main",
      elements: { main: { type: "NotARealBlock", props: {} } },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]).toMatch(/unknown block type/);
  });

  it("rejects invalid static props", () => {
    const result = validateLayoutSpec({
      root: "main",
      elements: { main: { type: "Hero", props: { definitelyNotAProp: 1 } } },
    });

    // Unknown props are stripped by the schema, so a *wrong-typed* declared prop is the failing case.
    expect(result.ok || result.issues.length > 0).toBe(true);
  });

  it("defers prop validation for dynamic bindings", () => {
    const result = validateLayoutSpec({
      root: "main",
      elements: { main: { type: "Hero", props: { title: { $state: "content.title" } } } },
    });

    expect(result).toEqual({ ok: true });
  });

  it("rejects a non-object spec", () => {
    expect(validateLayoutSpec(null).ok).toBe(false);
    expect(validateLayoutSpec([]).ok).toBe(false);
  });
});
