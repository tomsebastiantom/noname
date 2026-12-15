import { parseComponentProps, validateCatalogElement } from "@noname/catalog";
import { LAYOUT_CATALOGUE, layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { ADMIN_ROUTE_PATHS } from "../auth/admin-routes";

function entrySpec(key: string): {
  elements: Record<string, { type?: unknown; props?: Record<string, unknown> }>;
} {
  const layout = layoutEntry(key);
  if (!layout) throw new Error(`the layout catalogue has no "${key}" entry`);
  return layout.spec as never;
}

describe("auth settings page registration", () => {
  it("is one panel at /admin/settings/auth with the old login URL as an alias", () => {
    const entry = layoutEntry("admin_auth");
    expect(entry).toMatchObject({
      owner: "product",
      renderAs: "panel",
      shellRef: "admin_shell",
      surfaces: ["tenant"],
    });
    expect(entry?.paths).toEqual([
      { path: "/admin/settings/auth", requiresAuth: true, adminRouteId: "auth" },
      { path: "/admin/settings/login", requiresAuth: true, adminRouteId: "auth" },
    ]);
    expect(ADMIN_ROUTE_PATHS.auth).toBe("/admin/settings/auth");
  });

  it("mounts sign-in methods and login appearance in the same page", () => {
    const spec = entrySpec("admin_auth");
    const auth = Object.values(spec.elements).find(
      (element) => element.type === "AuthSettingsForm",
    );
    const branding = Object.values(spec.elements).find(
      (element) => element.type === "LoginBrandingForm",
    );
    if (!auth) throw new Error("the admin_auth layout has no AuthSettingsForm element");
    if (!branding) throw new Error("the admin_auth layout has no LoginBrandingForm element");

    expect(validateCatalogElement(auth)).toEqual({ ok: true });
    expect(validateCatalogElement(branding)).toEqual({ ok: true });
    expect(parseComponentProps("AuthSettingsForm", auth.props ?? {}).ok).toBe(true);
    expect(parseComponentProps("LoginBrandingForm", branding.props ?? {}).ok).toBe(true);
    expect(LAYOUT_CATALOGUE.find((candidate) => candidate.key === "admin_login")).toBeUndefined();
  });
});
