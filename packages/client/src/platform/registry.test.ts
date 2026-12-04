import type { ComponentRenderer } from "@json-render/react";
import { catalogSchemasFor } from "@noname/catalog";
import { describe, expect, it, vi } from "vitest";
import { adminRegistry } from "./admin-registry";
import { createPlatformRegistry, platformSurfaceFor, storefrontRegistry } from "./registry";

/**
 * CLI-05: the registry was one object with `adminComponents` spread into it, so the storefront's graph carried the admin
 * set. These tests pin the split: the storefront registry renders the tenant's vocabulary and nothing else, the admin
 * registry renders the whole catalogue, and a block from the other surface fails loudly instead of drawing nothing.
 */
function render(type: string, registry: Record<string, ComponentRenderer>): () => unknown {
  // The renderer hands a component its context; this call never gets far enough to touch React hooks. The registry's
  // value type is a component *type* (function or class), so it is narrowed once here.
  const component = registry[type] as unknown as (context: unknown) => unknown;
  return () => component({ element: { type, props: {} }, emit: () => {}, on: () => {} });
}

describe("per-surface platform registry", () => {
  const storefrontNames = Object.keys(catalogSchemasFor(["renderer", "core"]));
  const adminNames = Object.keys(catalogSchemasFor(["admin"]));

  it("implements every component the tenant surface's catalogue declares", () => {
    // The factory throws at composition for a missing name; this is the same check, per name, in the test report.
    expect(
      storefrontNames.filter((type) => typeof storefrontRegistry[type] !== "function"),
    ).toEqual([]);
    expect(storefrontNames.length).toBeGreaterThan(50);
  });

  it("does not implement the admin set: a layout naming one fails loudly", () => {
    expect(adminNames.length).toBeGreaterThan(20);
    // Rendering a block whose props do not satisfy its schema is reported by CAT-06 on the way to the guard; that report
    // is not what this test is about.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const type of adminNames) {
        // A guard, not the component: json-render's default for an unknown type is a warn plus `null` — a blank block.
        expect(render(type, storefrontRegistry), type).toThrow(
          new RegExp(`"${type}" is not implemented on the storefront surface`),
        );
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("implements the admin set on the admin surface", () => {
    for (const type of adminNames) {
      expect(typeof adminRegistry[type], type).toBe("function");
    }
    // And the guard message never names the admin surface as missing a component it has.
    expect(adminNames.filter((type) => !(type in adminRegistry))).toEqual([]);
  });

  it("refuses to compose a surface whose catalogue names have no implementation", () => {
    // The admin surface without the admin set is exactly the defect a factory exists to catch: a panel would render a
    // hole. It throws at composition (import time in production), not on first render.
    expect(() => createPlatformRegistry({ surface: "admin" })).toThrow(
      /no implementation for catalogue component\(s\): AdminCollapsibleSection/,
    );
  });

  it("selects the admin surface for authenticated platform routes, not only /admin", () => {
    // `/account/security` is a standalone tenant page whose spec renders AccountSecurityForm, an admin-registry component.
    expect(platformSurfaceFor({ authenticated: true, editing: false })).toBe("admin");
    expect(platformSurfaceFor({ authenticated: false, editing: true })).toBe("admin");
    expect(platformSurfaceFor({ authenticated: false, editing: false, renderAs: "panel" })).toBe(
      "admin",
    );
    expect(platformSurfaceFor({ authenticated: false, editing: false, renderAs: "editor" })).toBe(
      "admin",
    );
  });

  it("keeps the anonymous storefront on the storefront surface", () => {
    expect(platformSurfaceFor({ authenticated: false, editing: false })).toBe("storefront");
    expect(
      platformSurfaceFor({ authenticated: false, editing: false, renderAs: "standalone" }),
    ).toBe("storefront");
    expect(platformSurfaceFor({ authenticated: false, editing: false, renderAs: "shell" })).toBe(
      "storefront",
    );
  });
});
