import { ADMIN_ROUTE_PERMISSIONS, matchesPermissionRule } from "@noname/auth";
import {
  adminActionSchemas,
  catalogHasAction,
  parseComponentProps,
  validateCatalogElement,
} from "@noname/catalog";
import { LAYOUT_CATALOGUE, layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { ADMIN_ROUTE_PATHS } from "../auth/admin-routes";
import { teamActions } from "../core/actions/team";
import { adminComponents } from "./registry";

/**
 * The account surface's four registrations must agree: a layout catalogue entry, a route id + capability rule, a
 * catalogue component schema with an implementation, and an action declaration for each handler the page executes.
 *
 * They live in four packages, so the only way to keep them in step is a test that reads the shipped artefacts rather
 * than a hand-copied list.
 */

const NEW_ACTIONS = [
  "updateOwnProfile",
  "deactivateTeamUser",
  "reactivateTeamUser",
  "removeTeamUserFromStore",
  "resetTeamUserMfa",
  "sendTeamUserPasswordReset",
  "updateTeamUserProfile",
] as const;

function entrySpec(key: string): {
  root: string;
  elements: Record<string, { type?: unknown; props?: Record<string, unknown> }>;
} {
  const layout = layoutEntry(key);
  if (!layout) throw new Error(`the layout catalogue has no "${key}" entry`);
  return layout.spec as never;
}

describe("account page registration", () => {
  it("is a catalogue panel at /admin/settings/account with the account route id", () => {
    const entry = layoutEntry("admin_account");
    expect(entry).toBeDefined();
    expect(entry).toMatchObject({
      owner: "product",
      renderAs: "panel",
      shellRef: "admin_shell",
      surfaces: ["tenant"],
    });
    expect(entry?.paths).toEqual([
      { path: "/admin/settings/account", requiresAuth: true, adminRouteId: "account" },
      { path: "/admin/settings/security", requiresAuth: true, adminRouteId: "account" },
    ]);
    expect(ADMIN_ROUTE_PATHS.account).toBe("/admin/settings/account");
  });

  it("classifies the page as explicit self-service", () => {
    expect(ADMIN_ROUTE_PERMISSIONS.account).toEqual({});
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.account, new Set())).toBe(true);
  });

  it("names a catalogue component that is implemented on the admin surface", () => {
    const spec = entrySpec("admin_account");
    const panel = Object.values(spec.elements).find(
      (element) => element.type === "AccountAdminForm",
    );
    if (!panel) throw new Error("the admin_account layout has no AccountAdminForm element");
    expect(adminComponents.AccountAdminForm).toBeDefined();
    const validation = validateCatalogElement(panel);
    expect(validation).toEqual({ ok: true });
  });

  it("ships props that satisfy the component schema", () => {
    const spec = entrySpec("admin_account");
    const panel = Object.values(spec.elements).find(
      (element) => element.type === "AccountAdminForm",
    );
    const parsed = parseComponentProps("AccountAdminForm", panel?.props ?? {});
    expect(parsed.ok, parsed.ok ? "" : JSON.stringify(parsed)).toBe(true);
  });

  it("mounts two-factor authentication inside the account page and keeps the old URL as an alias", () => {
    const spec = entrySpec("admin_account");
    const security = Object.values(spec.elements).find(
      (element) => element.type === "AccountSecurityForm",
    );
    if (!security) throw new Error("the admin_account layout has no AccountSecurityForm element");
    expect(validateCatalogElement(security)).toEqual({ ok: true });
    expect(parseComponentProps("AccountSecurityForm", security?.props ?? {}).ok).toBe(true);
    // No second admin layout remains for the old destination.
    expect(
      LAYOUT_CATALOGUE.find((candidate) => candidate.key === "admin_account_security"),
    ).toBeUndefined();
    // The standalone storefront account-security page is unaffected.
    expect(
      LAYOUT_CATALOGUE.find((candidate) => candidate.key === "account_security"),
    ).toBeDefined();
  });
});

describe("team panels ship props the catalogue accepts", () => {
  for (const key of ["admin_users", "admin_scope"]) {
    it(`${key} spec validates against the catalogue`, () => {
      const spec = entrySpec(key);
      for (const element of Object.values(spec.elements)) {
        const validation = validateCatalogElement(element);
        expect(validation).toEqual({ ok: true });
      }
    });
  }
});

describe("team and account actions are declared and implemented", () => {
  for (const action of NEW_ACTIONS) {
    it(`${action} has a catalogue schema and a client handler`, () => {
      expect(Object.hasOwn(adminActionSchemas, action)).toBe(true);
      expect(catalogHasAction(action)).toBe(true);
      expect(Object.hasOwn(teamActions, action)).toBe(true);
    });
  }
});
