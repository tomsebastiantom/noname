import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import {
  catalogComponentSchemas,
  catalogComponentTypes,
  catalogHasType,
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
    // The client spreads the catalogue after shadcn so a platform block wins a name conflict. `Pagination` is the only such
    // block today: the platform owns the pagination contract, so the renderer's definition is replaced on purpose. Anything
    // else appearing here is an accidental replacement and should fail.
    const shadowed = Object.keys(catalogComponentSchemas)
      .filter((type) => (RENDERER_COMPONENT_TYPES as readonly string[]).includes(type))
      .sort();

    expect(shadowed).toEqual(["Pagination"]);
  });

  it("accepts a renderer block instead of calling it unknown", () => {
    // The behavioural half: on the parent this returned `unknown block type "Card"`.
    // Known, but its props are not validated here — the result says so rather than pretending to be a schema pass.
    expect(validateCatalogElement({ type: "Card", props: {} })).toEqual({
      ok: true,
      validated: false,
    });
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
