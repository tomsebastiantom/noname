import {
  adminComponentSchemas,
  commerceComponentSchemas,
  coreComponentSchemas,
} from "@noname/catalog";
import { isPageBlock } from "@noname/catalog/capabilities";
import { describe, expect, it } from "vitest";
import { PALETTE_EXCLUDED_TYPES } from "./editor-overrides";

/**
 * CAT-04: the storefront palette excluded admin panels through a hand-maintained list, and it had already drifted —
 * ten admin components were absent from the palette and a new one would have been draggable into a storefront unless
 * someone remembered to edit the list. Adding an admin component to the catalogue must be enough.
 */
describe("storefront palette exclusions", () => {
  it("excludes every admin component, derived from the catalogue", () => {
    const notExcluded = Object.keys(adminComponentSchemas).filter(
      (type) => !PALETTE_EXCLUDED_TYPES.has(type),
    );

    expect(notExcluded).toEqual([]);
  });

  it("keeps the session-bound storefront components out by name", () => {
    for (const type of ["MountAction", "LoginForm", "AuthLayout"]) {
      expect(PALETTE_EXCLUDED_TYPES.has(type)).toBe(true);
    }
  });

  it("leaves ordinary storefront blocks draggable", () => {
    const draggable = Object.keys({ ...coreComponentSchemas, ...commerceComponentSchemas }).filter(
      (type) => !PALETTE_EXCLUDED_TYPES.has(type),
    );

    // A palette that excluded a real block is the same drift in the other direction.
    expect(draggable).toContain("TextBase");
    expect(draggable).toContain("Hero");
  });

  it("derives the session-bound exclusions from the catalogue, not from a list", () => {
    // CAT-07: these three were named by hand here; now the component declares pageBlock: false and the set derives from that.
    for (const type of ["LoginForm", "AuthLayout", "MountAction"]) {
      expect(isPageBlock(type)).toBe(false);
      expect(PALETTE_EXCLUDED_TYPES.has(type)).toBe(true);
    }
    expect(isPageBlock("TextBase")).toBe(true);
  });
});
