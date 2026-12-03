import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import {
  adminComponentSchemas,
  catalogComponentSchemas,
  catalogComponentTypes,
  catalogHasType,
  commerceComponentSchemas,
  coreComponentSchemas,
  editorComponentSchemas,
  RENDERER_COMPONENT_TYPES,
  validateCatalogElement,
} from "@noname/catalog";
import { describe, expect, it } from "vitest";

/**
 * CAT-03: the client merged 36 shadcn definitions itself while `catalogComponentSchemas` omitted them — and the catalogue's
 * validator therefore answered **"unknown block type"** for blocks the renderer ships, which is a false failure for every
 * eval sweep over a page that renders one.
 *
 * The catalogue now declares the renderer's vocabulary as data (it cannot import a client package) and this test is the
 * vocabulary-equality check the finding asked for: it runs where both packages are visible.
 */
describe("renderer and catalogue vocabulary", () => {
  it("declares exactly the renderer's component types", () => {
    const renderer = Object.keys(shadcnComponentDefinitions).sort();
    const declared = [...RENDERER_COMPONENT_TYPES].sort();

    expect(declared).toEqual(renderer);
  });

  it("pins the one deliberate shadowing", () => {
    // Which names does the catalogue *define itself* that the renderer also ships? `Pagination` is the only one: the platform owns the pagination
    // contract, so the renderer's definition is replaced on purpose. Anything else appearing here is an accidental replacement and should fail.
    const own = new Set([
      ...Object.keys(coreComponentSchemas),
      ...Object.keys(commerceComponentSchemas),
      ...Object.keys(adminComponentSchemas),
      ...Object.keys(editorComponentSchemas),
    ]);
    const shadowed = [...own]
      .filter((type) => (RENDERER_COMPONENT_TYPES as readonly string[]).includes(type))
      .sort();

    expect(shadowed).toEqual(["Pagination"]);
    // And the merged map really does carry the renderer's own definitions (CAT-03): deriving it here is what a shadcn bump cannot stale.
    expect(Object.keys(catalogComponentSchemas)).toContain("Card");
  });

  it("validates a renderer block instead of calling it unknown", () => {
    // Before the fold this returned "unknown block type Card"; then it was known but unvalidated. Now the catalogue owns shadcn's schemas, so the
    // rejection is about the *props* — which is the difference the fold makes — and a bad prop is caught here rather than at render time.
    const empty = validateCatalogElement({ type: "Card", props: {} });
    expect(empty.ok).toBe(false);
    expect(empty.ok ? "" : empty.reason).toMatch(/invalid props for "Card"/);
    expect(empty.ok ? "" : empty.reason).not.toMatch(/unknown block type/);

    const bogus = validateCatalogElement({ type: "Card", props: { definitelyNotACardProp: 1 } });
    expect(bogus.ok ? "" : bogus.reason).toMatch(/invalid props for "Card"/);
  });

  it("answers the vocabulary question the way eval asks it", () => {
    // eval's M5 check gates on `catalogHasType` before validating; it must not call a renderer block unknown.
    expect(catalogHasType("Card")).toBe(true);
    expect(catalogComponentTypes()).toContain("Card");
    expect(catalogHasType("DefinitelyNotABlock")).toBe(false);
  });

  it("still rejects a type nobody renders", () => {
    expect(validateCatalogElement({ type: "DefinitelyNotABlock", props: {} })).toMatchObject({
      ok: false,
    });
  });
});
