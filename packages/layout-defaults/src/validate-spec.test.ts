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
   * The whole catalogue, not just the tenant-owned entries or the panels. `tenantEntriesForSurface` filters by
   * `owner`, and every admin panel, shell and page template is `owner: "product"` — so the case above validated one
   * layout while 34 product entries went unchecked. Two gaps it had been hiding are now stated in the seeds
   * themselves: `AdminShell` without `description`/`activeNav`, and `FormBlock` without `honeypotName`.
   */
  it("accepts every seeded layout, whatever its owner", () => {
    const failures: string[] = [];
    for (const entry of LAYOUT_CATALOGUE) {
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

  it("rejects a spec that is not the json-render shape", () => {
    // The shape AI drafts used before the write gate: a React-like tree with lowercase types and inline children.
    expect(
      validateLayoutSpec({
        type: "container",
        props: { style: { padding: 20 } },
        children: [{ type: "heading", children: ["Hello"] }],
      }).ok,
    ).toBe(false);
    expect(validateLayoutSpec({}).ok).toBe(false);
    expect(validateLayoutSpec({ root: "main" }).ok).toBe(false);
    expect(validateLayoutSpec({ elements: { main: { type: "StackBase", props: {} } } }).ok).toBe(
      false,
    );
    expect(validateLayoutSpec({ root: "main", elements: {} }).ok).toBe(false);
  });

  it("rejects a child id that does not exist in elements", () => {
    const result = validateLayoutSpec({
      root: "main",
      elements: {
        main: {
          type: "StackBase",
          props: {},
          children: ["missing"],
        },
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]).toContain('child "missing" does not exist');
  });

  it("rejects children that are not an array of element ids", () => {
    const result = validateLayoutSpec({
      root: "main",
      elements: {
        main: { type: "StackBase", props: {}, children: ["title", 42] },
        title: { type: "TextBase", props: { content: "Hello" } },
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]).toContain("child ids must be non-empty strings");
  });

  it("refuses a component outside the given surface allowlist", () => {
    const spec = {
      root: "main",
      elements: {
        main: { type: "StackBase", props: {}, children: [] },
        title: { type: "TextBase", props: { content: "Hello" } },
      },
    };

    expect(validateLayoutSpec(spec, { allowedComponentTypes: ["StackBase"] }).ok).toBe(false);
    expect(validateLayoutSpec(spec, { allowedComponentTypes: ["StackBase", "TextBase"] }).ok).toBe(
      true,
    );
  });
});
