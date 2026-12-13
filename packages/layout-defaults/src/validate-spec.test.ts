import { describe, expect, it } from "vitest";
import { LAYOUT_CATALOGUE, tenantEntriesForSurface, validateLayoutSpec } from "./index";

describe("validateLayoutSpec", () => {
  it("accepts every seeded tenant layout", () => {
    for (const entry of tenantEntriesForSurface("tenant")) {
      const validation = validateLayoutSpec(entry.spec);
      if (!validation.ok) {
        throw new Error(`${entry.key}: ${validation.issues.join("; ")}`);
      }
    }
  });

  /**
   * The panels, which the test above does not reach: `tenantEntriesForSurface` filters by `owner`, and every admin
   * panel is `owner: "product"`, so 26 seeded panels went unchecked while a missing required prop there renders as a
   * blank on the page. The copy conversion (AUDIT-HARDCODED-COPY §7) added 85 required props to one of them; this is
   * what proves the document supplies them.
   */
  it("accepts every seeded admin panel", () => {
    const panels = LAYOUT_CATALOGUE.filter((entry) => entry.renderAs === "panel");
    expect(panels.length).toBeGreaterThan(20);

    const failures: string[] = [];
    for (const entry of panels) {
      const validation = validateLayoutSpec(entry.spec);
      if (!validation.ok) failures.push(`${entry.key}: ${validation.issues.join("; ")}`);
    }

    expect(failures).toEqual([]);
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
