import fs from "node:fs";
import path from "node:path";
import {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  expandPermissions,
  matchesPermissionRule,
  PERMISSIONS,
  PLATFORM_ONLY_PERMISSIONS,
  permissionsForServiceRoles,
  ROLE_PERMISSIONS,
  SERVICE_ROLE_PERMISSIONS,
  STAFF_ROLES,
} from "@noname/auth";
import { adminActionSchemas, adminComponentSchemas, validateCatalogElement } from "@noname/catalog";
import {
  adminShellLabels,
  displayLanguageLabels,
  platformAdminFallbackLabels,
} from "@noname/layout-defaults";
import {
  adminAccountSpec,
  adminPlatformAccountSpec,
  adminPlatformLanguageSettingsSpec,
  adminPlatformSpec,
  adminShellSpec,
  adminSiteLocalesSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { coreActionHandlers } from "../core/actions";
import { userPreferencesActions } from "../core/actions/user-preferences";
import { panelChromeFromSpec } from "../platform/admin-layout";
import { adminComponents } from "./registry";

/**
 * Account-level display-language surfaces are spec-driven: the layout seed, catalog schemas,
 * component sources, action declarations and capability tables live in different packages. These
 * assertions keep them in step — no label key is missing from a schema, no schema key is unused by
 * a component, the tenant/platform My account pages share one card, and the fallback gate stays
 * operator-only.
 */

type SpecElement = {
  id: string;
  type?: string;
  props?: Record<string, unknown>;
};

function specElements(spec: unknown): SpecElement[] {
  const elements = (spec as { elements?: Record<string, Omit<SpecElement, "id">> }).elements;
  return Object.entries(elements ?? {}).map(([id, element]) => ({ id, ...element }));
}

function specElement(spec: unknown, type: string): SpecElement | undefined {
  return specElements(spec).find((element) => element.type === type);
}

const PARITY: Array<{
  name: string;
  component: keyof typeof adminComponentSchemas;
  spec: unknown;
  files: string[];
  /** The panel's title/description are page chrome; AdminShell renders them, not the component. */
  pageChrome?: boolean;
}> = [
  {
    name: "DisplayLanguageForm (tenant My account)",
    component: "DisplayLanguageForm",
    spec: adminAccountSpec,
    files: ["packages/client/src/admin/components/account/DisplayLanguageForm.tsx"],
  },
  {
    name: "DisplayLanguageForm (platform My account)",
    component: "DisplayLanguageForm",
    spec: adminPlatformAccountSpec,
    files: ["packages/client/src/admin/components/account/DisplayLanguageForm.tsx"],
  },
  {
    name: "PlatformAdminFallbackForm",
    component: "PlatformAdminFallbackForm",
    spec: adminPlatformLanguageSettingsSpec,
    files: ["packages/client/src/admin/components/platform/PlatformAdminFallbackForm.tsx"],
    pageChrome: true,
  },
];

function sourceOf(files: string[]): string {
  return files.map((file) => fs.readFileSync(path.join(process.cwd(), file), "utf8")).join("\n");
}

const READ_ONLY_ACCOUNT_ACTIONS = new Set(["loadUserPreferences", "loadPlatformAdminLanguage"]);

describe("account display-language specs", () => {
  it("validates the My account and fallback specs against the catalogue and declares their actions", () => {
    const mountsBySpec: Array<[string, unknown, number]> = [
      ["admin_account", adminAccountSpec, 1],
      ["admin_platform_account", adminPlatformAccountSpec, 0],
      ["admin_platform_language_settings", adminPlatformLanguageSettingsSpec, 0],
    ];
    const declaredActions = new Set([
      ...Object.keys(adminActionSchemas),
      ...Object.keys(coreActionHandlers),
    ]);
    const failures: string[] = [];
    for (const [key, spec, expectedMounts] of mountsBySpec) {
      for (const element of specElements(spec)) {
        if (!element.type || element.type === "StackBase") continue;
        const validation = validateCatalogElement({ type: element.type, props: element.props });
        if (!validation.ok) failures.push(`${key}.${element.id}: ${validation.reason}`);
      }
      const mounts = specElements(spec).filter((element) => element.type === "MountAction");
      expect(mounts.length, `${key} mount action`).toBe(expectedMounts);
      for (const mount of mounts) {
        expect(
          declaredActions.has(String(mount.props?.action)),
          `${key}.${mount.id} declares ${String(mount.props?.action)}`,
        ).toBe(true);
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps layout seed, catalog schema and component sources in exact label parity", () => {
    for (const entry of PARITY) {
      const schema = adminComponentSchemas[entry.component] as unknown as {
        props: { shape: Record<string, unknown> };
      };
      const schemaKeys = Object.keys(schema.props.shape).sort();
      const seedProps = specElement(entry.spec, entry.component)?.props ?? {};
      const seedKeys = Object.keys(seedProps).sort();
      expect(seedKeys, `${entry.name} seed↔schema`).toEqual(schemaKeys);

      const source = sourceOf(entry.files);
      const pageChrome = entry.pageChrome ? new Set(["title", "description"]) : new Set<string>();
      const unreferenced = schemaKeys.filter(
        (key) => !pageChrome.has(key) && !new RegExp(`\\b${key}\\b`).test(source),
      );
      expect(unreferenced, `${entry.name} unreferenced schema labels`).toEqual([]);
      // No component carries its own copy: the label props are the only place these strings exist.
      expect(source).not.toMatch(/fetch\s*\(/);
    }
  });

  it("uses the flat shared label bundle on both My account pages and one card component", () => {
    const account = specElement(adminAccountSpec, "DisplayLanguageForm");
    const platform = specElement(adminPlatformAccountSpec, "DisplayLanguageForm");
    expect(account).toBeDefined();
    expect(platform).toBeDefined();
    expect(adminComponents.DisplayLanguageForm).toBeDefined();
    expect(adminComponents.AccountPage).toBeDefined();
    expect(adminComponents.PlatformAdminFallbackForm).toBeDefined();

    // Shared flat labels on both My account cards; only title/description differ per surface.
    for (const sharedKey of Object.keys(displayLanguageLabels)) {
      expect(account?.props?.[sharedKey]).toEqual(
        (displayLanguageLabels as Record<string, unknown>)[sharedKey],
      );
      expect(platform?.props?.[sharedKey]).toEqual(
        (displayLanguageLabels as Record<string, unknown>)[sharedKey],
      );
    }
    expect(account?.props?.title).toBe("Display language");
    expect(platform?.props?.title).toBe("Display language");
    expect(String(account?.props?.description)).toContain("never changes the public site");
    expect(String(platform?.props?.description)).toContain("platform console");

    const fallback = specElement(adminPlatformLanguageSettingsSpec, "PlatformAdminFallbackForm");
    for (const [key, value] of Object.entries(platformAdminFallbackLabels)) {
      expect(fallback?.props?.[key]).toEqual(value);
    }
    // No site-default row and no site-language options: the language form only names the account
    // preference selector, the effective language and "Use platform default".
    for (const props of [account?.props, platform?.props, fallback?.props]) {
      const serialized = JSON.stringify(props);
      expect(serialized).not.toContain("siteLocales");
      expect(serialized).not.toContain("defaultLocale");
      expect(serialized).not.toContain("missingLocalePolicy");
    }
    expect(Object.keys(displayLanguageLabels)).not.toContain("defaultLocaleLabel");
  });

  it("keeps the published platform/site-locales panel structures unchanged and puts the card in My account", () => {
    expect(specElements(adminAccountSpec).map((element) => element.id)).toEqual([
      "panel",
      "loadSecuritySession",
      "accountAdmin",
      "accountNotificationPrefs",
      "displayLanguage",
      "securityAdmin",
    ]);
    expect(specElement(adminAccountSpec, "DisplayLanguageForm")).toBeDefined();
    expect(specElements(adminPlatformSpec).map((element) => element.id)).toEqual([
      "panel",
      "loadPlatformTenants",
      "loadSchedules",
      "platformTenants",
      "schedules",
    ]);
    expect(specElements(adminSiteLocalesSpec).map((element) => element.id)).toEqual([
      "panel",
      "siteLocales",
    ]);
    expect(specElements(adminPlatformAccountSpec).map((element) => element.id)).toEqual([
      "panel",
      "accountPage",
      "displayLanguage",
    ]);
    expect(specElement(adminPlatformAccountSpec, "AccountPage")?.props?.title).toBe("My account");
  });

  it("pins the platform My account page chrome to the AccountPage title (single shell heading)", () => {
    const spec = adminPlatformAccountSpec as unknown as Parameters<typeof panelChromeFromSpec>[0];
    expect(panelChromeFromSpec(spec)).toEqual({
      title: "My account",
      description: "Your personal account settings for the platform console.",
    });
  });

  it("extracts the base shell labels into the typed label table and spreads them in the shell spec", () => {
    const shell = specElement(adminShellSpec, "AdminShell");
    expect(shell).toBeDefined();
    for (const [key, value] of Object.entries(adminShellLabels)) {
      expect(shell?.props?.[key], `shell.${key}`).toEqual(value);
    }
    // Dynamic config stays in the spec; the base shell copy is not duplicated inline.
    expect(shell?.props?.description).toBeNull();
    expect(shell?.props?.nav).toEqual({});
    expect(shell?.props?.settings).toEqual({});
    expect(shell?.props?.observability).toEqual({});
    const specsSource = fs.readFileSync(
      path.join(process.cwd(), "packages/layout-defaults/src/specs.ts"),
      "utf8",
    );
    expect(specsSource).toContain("...adminShellLabels,");
    expect(specsSource).not.toContain('signOut: "Sign out"');
    expect(specsSource).not.toContain('storefront: "← Site"');
  });

  it("declares every account preference action in the catalog and gives the platform fallback its capability", () => {
    const names = Object.keys(userPreferencesActions);
    expect(names.sort()).toEqual([
      "loadPlatformAdminLanguage",
      "loadUserPreferences",
      "saveDisplayLanguage",
      "savePlatformAdminLanguage",
    ]);
    for (const name of names) {
      expect(adminActionSchemas, name).toHaveProperty(name);
      expect(coreActionHandlers, name).toHaveProperty(name);
      if (READ_ONLY_ACCOUNT_ACTIONS.has(name)) {
        expect(ACTION_PERMISSIONS, name).not.toHaveProperty(name);
      } else {
        expect(ACTION_PERMISSIONS, name).toHaveProperty(name);
      }
    }
    expect(ACTION_PERMISSIONS.saveDisplayLanguage).toEqual({});
    expect(ACTION_PERMISSIONS.savePlatformAdminLanguage).toEqual({
      all: [PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE],
    });
    // The action parameter schemas accept the null "clear" value.
    expect(
      adminActionSchemas.saveDisplayLanguage.params.safeParse({ displayLocale: null }).success,
    ).toBe(true);
    expect(
      adminActionSchemas.saveDisplayLanguage.params.safeParse({ displayLocale: "fr-CA" }).success,
    ).toBe(true);
    expect(
      adminActionSchemas.savePlatformAdminLanguage.params.safeParse({ fallbackLocale: null })
        .success,
    ).toBe(true);
  });

  it("keeps display language self-service and the fallback platform-only", () => {
    // The card only touches the signed-in caller's own preference (self-only endpoints), so it is
    // public like AccountAdminForm; it now lives in My account on both surfaces.
    expect(COMPONENT_PERMISSIONS.DisplayLanguageForm).toEqual({});
    expect(ADMIN_ROUTE_PERMISSIONS.account).toEqual({});
    expect(ADMIN_ROUTE_PERMISSIONS.platform_account).toEqual({
      all: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
    expect(ADMIN_ROUTE_PERMISSIONS.platform_language_settings).toEqual({
      all: [PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE],
    });
    expect(COMPONENT_PERMISSIONS.PlatformAdminFallbackForm).toEqual(
      ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
    );
    expect(ACTION_PERMISSIONS.saveDisplayLanguage).toEqual({});
    expect(ACTION_PERMISSIONS.savePlatformAdminLanguage).toEqual(
      ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
    );
    // The retired language-only routes must not survive as permission entries.
    expect(ADMIN_ROUTE_PERMISSIONS).not.toHaveProperty("account_language");
    expect(ADMIN_ROUTE_PERMISSIONS).not.toHaveProperty("platform_language");

    const customer = new Set<string>(expandPermissions(["customer"]));
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.account, customer)).toBe(true);
    expect(matchesPermissionRule(COMPONENT_PERMISSIONS.DisplayLanguageForm, customer)).toBe(true);
    for (const role of STAFF_ROLES) {
      expect(
        matchesPermissionRule(
          ADMIN_ROUTE_PERMISSIONS.account,
          new Set<string>(expandPermissions([role])),
        ),
        role,
      ).toBe(true);
      expect(
        matchesPermissionRule(
          ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
          new Set<string>(expandPermissions([role])),
        ),
        role,
      ).toBe(false);
    }
    const operator = new Set<string>(permissionsForServiceRoles(["platform_operator"]));
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.platform_account, operator)).toBe(true);
    expect(
      matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.platform_language_settings, operator),
    ).toBe(true);

    // Platform fallback: never tenant-grantable, held by the platform_operator service role.
    const permission = PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE;
    expect(PLATFORM_ONLY_PERMISSIONS).toContain(permission);
    expect(SERVICE_ROLE_PERMISSIONS.platform_operator).toContain(permission);
    for (const role of STAFF_ROLES) {
      expect(ROLE_PERMISSIONS[role], role).not.toContain(permission);
    }
    expect(matchesPermissionRule(ACTION_PERMISSIONS.savePlatformAdminLanguage, operator)).toBe(
      true,
    );
    expect(
      matchesPermissionRule(ACTION_PERMISSIONS.savePlatformAdminLanguage, new Set<string>()),
    ).toBe(false);
  });
});
