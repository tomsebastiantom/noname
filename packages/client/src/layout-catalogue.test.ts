import { LAYOUT_CATALOGUE, layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { ROUTE_TABLE } from "./platform-routes";

/**
 * CLI-01: the client's `ROUTE_TABLE` is derived from the layout catalogue, so these tests check the two directions of
 * the only relationship that can now drift — a catalogue path with no route (a URL the app cannot serve) and a route
 * with no catalogue path (a URL the catalogue does not know it answers).
 */

/** Layouts a visitor reaches without a URL of their own: shells, the editor host, the storefront default, the fallback. */
const ROUTELESS = ["admin_shell", "home", "no_access", "visual_editor"];

const DECLARED = LAYOUT_CATALOGUE.flatMap((entry) =>
  (entry.paths ?? []).map((declared) => ({ layout: entry.key, nav: entry.nav, ...declared })),
);

function sameRoute(a: { path: string; prefix?: boolean }, b: { path: string; prefix?: boolean }) {
  return a.path === b.path && Boolean(a.prefix) === Boolean(b.prefix);
}

describe("route table derived from the layout catalogue", () => {
  it("declares exactly one route per catalogue path", () => {
    // A mismatch here is a route the table invented or a declaration it dropped.
    expect(ROUTE_TABLE).toHaveLength(DECLARED.length);
  });

  it("carries every declared path with the layout's key and nav", () => {
    for (const declared of DECLARED) {
      const route = ROUTE_TABLE.find((candidate) => sameRoute(candidate, declared));
      expect(route, `${declared.layout} declares ${declared.path}`).toBeDefined();
      expect(route).toEqual({
        path: declared.path,
        prefix: declared.prefix,
        requiresAuth: declared.requiresAuth,
        adminRouteId: declared.adminRouteId,
        accountRouteId: declared.accountRouteId,
        template: declared.layout,
        navId: declared.nav,
      });
    }
  });

  it("has no route the catalogue does not declare", () => {
    for (const route of ROUTE_TABLE) {
      const layout = layoutEntry(route.template);
      expect(layout, `${route.path} names an unknown layout ${route.template}`).toBeDefined();
      const declared = (layout?.paths ?? []).find((candidate) => sameRoute(candidate, route));
      expect(declared, `${route.path} is not declared by ${route.template}`).toBeDefined();
      expect(route.navId).toBe(layout?.nav);
      expect(route.requiresAuth).toBe(declared?.requiresAuth);
      expect(route.adminRouteId).toBe(declared?.adminRouteId);
      expect(route.accountRouteId).toBe(declared?.accountRouteId);
    }
  });

  it("keeps the routeless layouts an explicit, honest set", () => {
    const routeless = LAYOUT_CATALOGUE.filter((entry) => (entry.paths ?? []).length === 0)
      .map((entry) => entry.key)
      .sort();
    expect(routeless).toEqual([...ROUTELESS].sort());
  });
});

describe("layout catalogue completeness", () => {
  it("resolves every shellRef to a product shell", () => {
    for (const entry of LAYOUT_CATALOGUE) {
      if (!entry.shellRef) continue;
      const shell = layoutEntry(entry.shellRef);
      expect(shell, `${entry.key} shellRef`).toBeDefined();
      expect(shell?.renderAs).toBe("shell");
      expect(shell?.owner).toBe("product");
    }
  });

  it("keeps the platform surface small and platform-only where required", () => {
    const platform = LAYOUT_CATALOGUE.filter((entry) => entry.surfaces.includes("platform")).map(
      (entry) => entry.key,
    );
    // `signup` joined this set with G3: a person with no tenant has no storefront host, so acquiring one is a
    // platform-surface page. It is platform-**only** — a customer's own store must not offer "create another site".
    expect(platform.sort()).toEqual([
      "admin_shell",
      "login",
      "no_access",
      "signup",
    ]);
    // Admin pages (including the platform console) are manifest records now, not catalogue entries.
    expect(layoutEntry("admin_platform")).toBeUndefined();
    expect(layoutEntry("signup")?.surfaces).toEqual(["platform"]);
  });

  it("keeps home tenant-owned and login product-owned", () => {
    expect(layoutEntry("home")?.owner).toBe("tenant");
    expect(layoutEntry("login")?.owner).toBe("product");
  });
});
