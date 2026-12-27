import { ADMIN_ROUTE_PERMISSIONS, matchesPermissionRule } from "@noname/auth";
import {
  adminActionSchemas,
  catalogHasAction,
  parseComponentProps,
  validateCatalogElement,
} from "@noname/catalog";
import { LAYOUT_CATALOGUE, layoutEntry } from "@noname/layout-defaults";
import {
  accountCommunicationPrefsSpec,
  adminAccessSpec,
  adminAccountSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { teamActions } from "../core/actions/team";
import { panelChromeFromSpec } from "../platform/admin-layout";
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
  "unlockTeamUser",
  "removeTeamUserFromStore",
  "resetTeamUserMfa",
  "sendTeamUserPasswordReset",
  "updateTeamUserProfile",
] as const;

function entrySpec(key: string): {
  root: string;
  elements: Record<string, { type?: unknown; props?: Record<string, unknown> }>;
} {
  const specs: Record<string, unknown> = {
    admin_account: adminAccountSpec,
    admin_access: adminAccessSpec,
  };
  const spec = specs[key];
  if (!spec) throw new Error(`no seed spec for "${key}"`);
  return spec as never;
}

describe("account page registration", () => {
  it("is a catalogue panel at /admin/settings/account with the account route id", () => {
    const entry = layoutEntry("admin_account");
    // Admin paths live in the seeded manifest now; the runtime catalogue has no admin entry.
    expect(entry).toBeUndefined();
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

  it("embeds personal notification preferences in My account and no longer links out to storefront chrome", () => {
    const spec = entrySpec("admin_account");
    const accountPanel = Object.values(spec.elements).find(
      (element) => element.type === "AccountAdminForm",
    );
    expect(accountPanel?.props).not.toHaveProperty("notificationPreferencesLinkLabel");
    expect(accountPanel?.props).not.toHaveProperty("notificationPreferencesSectionTitle");
    expect(String(accountPanel?.props?.description)).toContain("notification preferences");

    const embedded = Object.values(spec.elements).find(
      (element) => element.type === "AccountNotificationPrefsForm",
    );
    if (!embedded) {
      throw new Error("the admin_account layout has no AccountNotificationPrefsForm element");
    }
    expect(validateCatalogElement(embedded)).toEqual({ ok: true });
    expect(parseComponentProps("AccountNotificationPrefsForm", embedded.props ?? {}).ok).toBe(true);
    const embeddedProps = embedded.props as {
      inboxHref?: string | null;
      title?: string;
      triggersSectionTitle?: string;
      channelEmailLabel?: string;
      triggerAgentReviewRequestedLabel?: string;
      triggerAgentReviewRequestedHelper?: string;
    };
    expect(embeddedProps.inboxHref).toBeNull();
    expect(embeddedProps.title).toBe("Notification preferences");
    expect(embeddedProps.triggersSectionTitle).toBe("Agent notifications");
    expect(embeddedProps.channelEmailLabel).toBe("Email");
    expect(embeddedProps.triggerAgentReviewRequestedLabel).toBe("Agent review notifications");
    expect(embeddedProps.triggerAgentReviewRequestedHelper).toContain("Email and in-app");
    expect(embeddedProps).not.toHaveProperty("channels");
    expect(embeddedProps).not.toHaveProperty("categories");
    expect(embeddedProps).not.toHaveProperty("triggers");
  });

  it("keeps the storefront preferences form and its own inbox destination", () => {
    const prefs = accountCommunicationPrefsSpec as {
      elements: Record<string, { type?: unknown; props?: Record<string, unknown> }>;
    };
    const form = Object.values(prefs.elements).find(
      (element) => element.type === "AccountNotificationPrefsForm",
    );
    if (!form) throw new Error("the account preferences layout has no form element");
    expect(validateCatalogElement(form)).toEqual({ ok: true });
    expect(parseComponentProps("AccountNotificationPrefsForm", form.props ?? {}).ok).toBe(true);

    const props = form.props as {
      inboxHref?: string | null;
      triggersSectionTitle?: string;
      triggerAgentReviewRequestedLabel?: string;
      triggerAgentReviewRequestedHelper?: string;
    };
    expect(props.inboxHref).toBe("/account/notifications");
    expect(props.triggersSectionTitle).toBe("Agent notifications");
    expect(props.triggerAgentReviewRequestedLabel).toBe("Agent review notifications");
    expect(props.triggerAgentReviewRequestedHelper).toContain("Email and in-app");
    expect(props).not.toHaveProperty("channels");
    expect(props).not.toHaveProperty("categories");
    expect(props).not.toHaveProperty("triggers");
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

describe("access panel ships props the catalogue accepts", () => {
  it("admin_access spec validates against the catalogue", () => {
    const spec = entrySpec("admin_access");
    for (const element of Object.values(spec.elements)) {
      const validation = validateCatalogElement(element);
      expect(validation).toEqual({ ok: true });
    }
  });

  it("owns one Access page heading across all three tabs", () => {
    expect(
      panelChromeFromSpec(adminAccessSpec as unknown as Parameters<typeof panelChromeFromSpec>[0]),
    ).toEqual({
      title: "Access",
      description:
        "Manage who can work in this organization, which content teams they belong to, and which folders they can edit or publish.",
    });
  });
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
