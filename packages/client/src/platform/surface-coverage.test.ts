import { catalogSchemasFor } from "@noname/catalog";
import { LAYOUT_CATALOGUE, type LayoutRenderAs } from "@noname/layout-defaults";
import * as LayoutSpecs from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";

/**
 * CLI-05, the "nothing became unreachable" half.
 *
 * The registry split is only safe if every component a shipped layout actually names is implemented on the surface that
 * layout renders on. This walks the product's own layouts (`@noname/layout-defaults`, the same catalogue the client's
 * route table is derived from) and checks each block type against that surface's composition.
 *
 * Types the platform catalogue does not own (commerce `OrdersAdmin`, the editor's own shells) are out of scope here: they
 * come from extensions and the editor registry, not from the surface registry this row splits.
 */
const SURFACE_NAMES: Record<"storefront" | "admin", Set<string>> = {
  storefront: new Set(Object.keys(catalogSchemasFor(["renderer", "core"]))),
  admin: new Set(Object.keys(catalogSchemasFor(["renderer", "core", "admin"]))),
};

function surfaceFor(renderAs: LayoutRenderAs, requiresAuth: boolean): "storefront" | "admin" {
  // Shell/panel/editor layouts are admin-surface artifacts; a standalone layout is the tenant surface unless the route
  // needs a session (which is what makes `/account/security` render `AccountSecurityForm`).
  if (renderAs !== "standalone") return "admin";
  return requiresAuth ? "admin" : "storefront";
}

function blockTypesOf(spec: Record<string, unknown>): string[] {
  const elements = (spec as { elements?: Record<string, { type?: unknown }> }).elements ?? {};
  return [
    ...new Set(
      Object.values(elements)
        .map((element) => element.type)
        .filter((type): type is string => typeof type === "string"),
    ),
  ];
}

describe("every shipped layout's blocks are implemented on the surface it renders on", () => {
  const platformNames = new Set([...SURFACE_NAMES.storefront, ...SURFACE_NAMES.admin]);

  const catalogueRows = LAYOUT_CATALOGUE.flatMap((layout) => {
    const requiresAuth = (layout.paths ?? []).some((path) => path.requiresAuth);
    const surface = surfaceFor(layout.renderAs, requiresAuth);
    return blockTypesOf(layout.spec)
      .filter((type) => platformNames.has(type))
      .map((type) => ({ key: layout.key, surface, type }));
  });
  // Admin page specs moved from the runtime catalogue to seed data. They still ship in this
  // build and are rendered on the admin surface from the manifest, so cover them here too.
  const seedAdminRows = Object.entries(LayoutSpecs)
    .filter(([name]) => /^admin[A-Z].*Spec$/.test(name))
    .flatMap(([key, spec]) =>
      blockTypesOf(spec as Record<string, unknown>)
        .filter((type) => platformNames.has(type))
        .map((type) => ({ key, surface: "admin" as const, type })),
    );
  const rows = [...catalogueRows, ...seedAdminRows];

  it("has rows to check", () => {
    // A catalogue with no platform blocks would pass this test by being empty.
    expect(rows.length).toBeGreaterThan(20);
    expect(new Set(rows.map((row) => row.surface))).toEqual(new Set(["storefront", "admin"]));
  });

  it("implements every block on the surface that renders it", () => {
    const unreachable = rows
      .filter((row) => !SURFACE_NAMES[row.surface].has(row.type))
      .map((row) => `${row.key} (${row.surface}): ${row.type}`);

    expect(unreachable).toEqual([]);
  });

  it("keeps the admin set reachable where it is used today", () => {
    // The account pages are the reason the surface decision is `requiresAuth`, not "starts with /admin".
    const adminAccount = rows.filter((row) => row.key === "adminAccountSpec");
    expect(adminAccount.some((row) => row.type === "AccountAdminForm")).toBe(true);
    expect(adminAccount.some((row) => row.type === "AccountSecurityForm")).toBe(true);
    expect(adminAccount.every((row) => row.surface === "admin")).toBe(true);

    const tenantAccountSecurity = rows.filter((row) => row.key === "account_security");
    expect(tenantAccountSecurity.some((row) => row.type === "AccountSecurityForm")).toBe(true);
    expect(tenantAccountSecurity.every((row) => row.surface === "admin")).toBe(true);
  });
});
