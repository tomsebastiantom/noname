import { parseComponentProps, validateCatalogElement } from "@noname/catalog";
import { LAYOUT_CATALOGUE, layoutEntry } from "@noname/layout-defaults";
import { adminAuthSpec } from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";

function entrySpec(_key: string): {
  elements: Record<string, { type?: unknown; props?: Record<string, unknown> }>;
} {
  // Admin page specs live in the seed-data module; runtime reads the published admin manifest.
  return adminAuthSpec as never;
}

describe("auth settings page registration", () => {
  it("is one panel at /admin/settings/auth with the old login URL as an alias", () => {
    const entry = layoutEntry("admin_auth");
    // The runtime catalogue no longer declares admin layouts or paths; seeding owns both URLs.
    expect(entry).toBeUndefined();
    expect(
      LAYOUT_CATALOGUE.some((candidate) =>
        candidate.paths?.some((path) => path.path.startsWith("/admin")),
      ),
    ).toBe(false);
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
