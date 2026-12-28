import { describe, expect, it } from "vitest";
import { overlayAdminShellLabels } from "./admin-shell-labels";

/**
 * M3: the server resolves admin-UI shell labels (base shell labels + effective pack) into
 * `manifest.shell`; the client overlays them onto the shell layout's base props. The overlay must
 * never invent a prop, and the manifest-derived `activeNav`/`navigation` are applied afterwards.
 */
describe("manifest shell label overlay", () => {
  const base = {
    title: "Admin",
    sidebarTitle: "Admin",
    productName: "Noname",
    settingsSectionLabel: "",
    storefront: "← Site",
    signOut: "Sign out",
    signIn: "Sign in",
    activeNav: "",
    navItems: [],
    settings: {},
    storefrontHref: "/",
  };

  it("overlays resolved flat string labels and keeps dynamic shell config", () => {
    const overlaid = overlayAdminShellLabels(base, {
      title: "Administration",
      sidebarTitle: "Administration",
      settingsSectionLabel: "Paramètres",
      signOut: "Se déconnecter",
      signIn: "Se connecter",
    });
    expect(overlaid).toMatchObject({
      title: "Administration",
      sidebarTitle: "Administration",
      settingsSectionLabel: "Paramètres",
      signOut: "Se déconnecter",
      signIn: "Se connecter",
      productName: "Noname",
      navItems: [],
      settings: {},
      storefrontHref: "/",
    });
    // The input props are not mutated.
    expect(base.title).toBe("Admin");
  });

  it("ignores keys the base shell does not declare as strings (never invents a prop)", () => {
    const overlaid = overlayAdminShellLabels(base, {
      title: "Administration",
      inventedLabel: "Nope",
      navItems: "not-an-array",
      settings: "not-an-object",
    });
    expect(overlaid.title).toBe("Administration");
    expect(overlaid).not.toHaveProperty("inventedLabel");
    expect(overlaid.navItems).toEqual([]);
    expect(overlaid.settings).toEqual({});
  });

  it("keeps the base labels when the manifest carries no shell (or an old server/fixture)", () => {
    expect(overlayAdminShellLabels(base, undefined)).toBe(base);
    expect(overlayAdminShellLabels(base, null)).toBe(base);
    expect(overlayAdminShellLabels(base, {})).toBe(base);
  });

  it("computes activeNav/navigation after the overlay, so manifest authority always wins", () => {
    const shellProps: Record<string, unknown> = {
      ...overlayAdminShellLabels(base, { title: "Administration" }),
      activeNav: "route-id",
      navigation: { sidebar: [], profile: [] },
    };
    expect(shellProps.title).toBe("Administration");
    expect(shellProps.activeNav).toBe("route-id");
    expect(shellProps.navigation).toEqual({ sidebar: [], profile: [] });
  });
});
