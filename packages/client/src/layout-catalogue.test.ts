import { LAYOUT_CATALOGUE, layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { ROUTE_TABLE } from "./platform-routes";

describe("layout catalogue completeness", () => {
  it("covers every route template", () => {
    const missing = [...new Set(ROUTE_TABLE.map((route) => route.template))].filter(
      (template) => !layoutEntry(template),
    );
    expect(missing).toEqual([]);
  });

  it("covers the storefront default, shells and the no-access fallback", () => {
    for (const key of ["home", "admin_shell", "visual_editor", "no_access"]) {
      expect(layoutEntry(key), key).toBeDefined();
    }
  });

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
    expect(platform.sort()).toEqual(["admin_platform", "admin_shell", "login", "no_access"]);
    expect(layoutEntry("admin_platform")?.surfaces).toEqual(["platform"]);
  });

  it("keeps home tenant-owned and login product-owned", () => {
    expect(layoutEntry("home")?.owner).toBe("tenant");
    expect(layoutEntry("login")?.owner).toBe("product");
  });
});
