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
  STAFF_PERMISSION_ANY,
  STAFF_ROLES,
} from "@noname/auth";
import { adminActionSchemas, adminComponentSchemas, validateCatalogElement } from "@noname/catalog";
import {
  adminLanguageLabels,
  adminShellLabels,
  platformAdminFallbackLabels,
} from "@noname/layout-defaults";
import {
  adminAccountLanguageSpec,
  adminAccountSpec,
  adminPlatformLanguageSettingsSpec,
  adminPlatformLanguageSpec,
  adminPlatformSpec,
  adminShellSpec,
  adminSiteLocalesSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { coreActionHandlers } from "../core/actions";
import { adminLanguageActions } from "../core/actions/admin-language";
import { adminComponents } from "./registry";

/**
 * M3 admin-UI language surfaces are spec-driven: the layout seed, catalog schemas, component sources,
 * action declarations and capability tables live in different packages. These assertions keep them
 * in step — no label key is missing from a schema, no schema key is unused by a component, the two
 * self panels share one component, and the tenant/platform/fallback gates agree.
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
}> = [
  {
    name: "AdminLanguageForm (tenant Account panel)",
    component: "AdminLanguageForm",
    spec: adminAccountLanguageSpec,
    files: ["packages/client/src/admin/components/account/AdminLanguageForm.tsx"],
  },
  {
    name: "AdminLanguageForm (platform self panel)",
    component: "AdminLanguageForm",
    spec: adminPlatformLanguageSpec,
    files: ["packages/client/src/admin/components/account/AdminLanguageForm.tsx"],
  },
  {
    name: "PlatformAdminFallbackForm",
    component: "PlatformAdminFallbackForm",
    spec: adminPlatformLanguageSettingsSpec,
    files: ["packages/client/src/admin/components/platform/PlatformAdminFallbackForm.tsx"],
  },
];

function sourceOf(files: string[]): string {
  return files.map((file) => fs.readFileSync(path.join(process.cwd(), file), "utf8")).join("\n");
}

const READ_ONLY_LANGUAGE_ACTIONS = new Set(["loadAdminLanguage", "loadPlatformAdminLanguage"]);
const WRITE_LANGUAGE_ACTIONS = ["saveAdminLanguage", "savePlatformAdminLanguage"];

describe("admin-UI language specs", () => {
  it("validates the three new panels against the catalogue and declares their mount actions", () => {
    const failures: string[] = [];
    for (const [key, spec] of [
      ["admin_account_language", adminAccountLanguageSpec],
      ["admin_platform_language", adminPlatformLanguageSpec],
      ["admin_platform_language_settings", adminPlatformLanguageSettingsSpec],
    ] as const) {
      for (const element of specElements(spec)) {
        if (!element.type || element.type === "StackBase") continue;
        const validation = validateCatalogElement({ type: element.type, props: element.props });
        if (!validation.ok) failures.push(`${key}.${element.id}: ${validation.reason}`);
      }
      const mounts = specElements(spec).filter((element) => element.type === "MountAction");
      expect(mounts.length, `${key} mount action`).toBe(1);
      for (const mount of mounts) {
        expect(Object.hasOwn(adminActionSchemas, String(mount.props?.action))).toBe(true);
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
      const unreferenced = schemaKeys.filter((key) => !new RegExp(`\\b${key}\\b`).test(source));
      expect(unreferenced, `${entry.name} unreferenced schema labels`).toEqual([]);
      // No component carries its own copy: the label props are the only place these strings exist.
      expect(source).not.toMatch(/fetch\s*\(/);
    }
  });

  it("uses the flat shared label bundles and one component for both self panels", () => {
    const account = specElement(adminAccountLanguageSpec, "AdminLanguageForm");
    const platform = specElement(adminPlatformLanguageSpec, "AdminLanguageForm");
    expect(account).toBeDefined();
    expect(platform).toBeDefined();
    expect(adminComponents.AdminLanguageForm).toBeDefined();
    expect(adminComponents.PlatformAdminFallbackForm).toBeDefined();

    // Shared flat labels on both self panels; only title/description differ per surface.
    for (const sharedKey of Object.keys(adminLanguageLabels)) {
      expect(account?.props?.[sharedKey]).toEqual(
        (adminLanguageLabels as Record<string, unknown>)[sharedKey],
      );
      expect(platform?.props?.[sharedKey]).toEqual(
        (adminLanguageLabels as Record<string, unknown>)[sharedKey],
      );
    }
    expect(account?.props?.title).toBe("Admin language");
    expect(platform?.props?.title).toBe("Admin language");
    expect(String(account?.props?.description)).toContain("does not change the public site");
    expect(String(platform?.props?.description)).toContain("platform console");

    const fallback = specElement(adminPlatformLanguageSettingsSpec, "PlatformAdminFallbackForm");
    for (const [key, value] of Object.entries(platformAdminFallbackLabels)) {
      expect(fallback?.props?.[key]).toEqual(value);
    }
    // No site-default row and no site-language options: the language forms only name the admin
    // packs selector, the effective language and "Use platform default".
    for (const props of [account?.props, platform?.props, fallback?.props]) {
      const serialized = JSON.stringify(props);
      expect(serialized).not.toContain("siteLocales");
      expect(serialized).not.toContain("defaultLocale");
      expect(serialized).not.toContain("missingLocalePolicy");
    }
    expect(Object.keys(adminLanguageLabels)).not.toContain("defaultLocaleLabel");
  });

  it("keeps the existing account/platform/site-locales panel structures unchanged", () => {
    // New panels are new seed records; the published existing panels keep their element structure.
    expect(specElements(adminAccountSpec).map((element) => element.id)).toEqual([
      "panel",
      "loadSecuritySession",
      "accountAdmin",
      "securityAdmin",
    ]);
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

  it("declares every language action in the catalog and gives the platform fallback write its capability", () => {
    const names = Object.keys(adminLanguageActions);
    expect(names.sort()).toEqual([
      "loadAdminLanguage",
      "loadPlatformAdminLanguage",
      "saveAdminLanguage",
      "savePlatformAdminLanguage",
    ]);
    for (const name of names) {
      expect(adminActionSchemas, name).toHaveProperty(name);
      expect(coreActionHandlers, name).toHaveProperty(name);
      if (READ_ONLY_LANGUAGE_ACTIONS.has(name)) {
        expect(ACTION_PERMISSIONS, name).not.toHaveProperty(name);
      } else {
        expect(ACTION_PERMISSIONS, name).toHaveProperty(name);
      }
    }
    expect(ACTION_PERMISSIONS.saveAdminLanguage).toEqual({});
    expect(ACTION_PERMISSIONS.savePlatformAdminLanguage).toEqual({
      all: [PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE],
    });
    for (const action of WRITE_LANGUAGE_ACTIONS) {
      expect(ACTION_PERMISSIONS[action], action).toBeDefined();
    }
    // The action parameter schemas accept the null "clear" value.
    expect(adminActionSchemas.saveAdminLanguage.params.safeParse({ locale: null }).success).toBe(
      true,
    );
    expect(adminActionSchemas.saveAdminLanguage.params.safeParse({ locale: "fr-CA" }).success).toBe(
      true,
    );
    expect(
      adminActionSchemas.savePlatformAdminLanguage.params.safeParse({ fallbackLocale: null })
        .success,
    ).toBe(true);
  });

  it("keeps the self preference staff-only on the tenant surface and the fallback platform-only", () => {
    // The component is self-service like AccountAdminForm; the tenant route is the staff gate.
    expect(COMPONENT_PERMISSIONS.AdminLanguageForm).toEqual({});
    expect(ADMIN_ROUTE_PERMISSIONS.account_language).toEqual({ any: STAFF_PERMISSION_ANY });
    expect(ADMIN_ROUTE_PERMISSIONS.platform_language).toEqual({
      all: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
    expect(ADMIN_ROUTE_PERMISSIONS.platform_language_settings).toEqual({
      all: [PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE],
    });
    expect(COMPONENT_PERMISSIONS.PlatformAdminFallbackForm).toEqual(
      ADMIN_ROUTE_PERMISSIONS.platform_language_settings,
    );

    const customer = new Set<string>(expandPermissions(["customer"]));
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.account_language, customer)).toBe(false);
    expect(matchesPermissionRule(COMPONENT_PERMISSIONS.AdminLanguageForm, customer)).toBe(true);
    for (const role of STAFF_ROLES) {
      const permissions = new Set<string>(expandPermissions([role]));
      expect(
        matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.account_language, permissions),
        role,
      ).toBe(true);
      expect(
        matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.platform_language_settings, permissions),
        role,
      ).toBe(false);
    }

    // Platform fallback: never tenant-grantable, held by the existing platform_operator service role.
    const permission = PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE;
    expect(PLATFORM_ONLY_PERMISSIONS).toContain(permission);
    expect(SERVICE_ROLE_PERMISSIONS.platform_operator).toContain(permission);
    for (const role of STAFF_ROLES) {
      expect(ROLE_PERMISSIONS[role], role).not.toContain(permission);
    }
    const operator = new Set<string>(permissionsForServiceRoles(["platform_operator"]));
    expect(matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.platform_language, operator)).toBe(true);
    expect(
      matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.platform_language_settings, operator),
    ).toBe(true);
    expect(matchesPermissionRule(ACTION_PERMISSIONS.savePlatformAdminLanguage, operator)).toBe(
      true,
    );
    expect(
      matchesPermissionRule(ACTION_PERMISSIONS.savePlatformAdminLanguage, new Set<string>()),
    ).toBe(false);
  });
});
