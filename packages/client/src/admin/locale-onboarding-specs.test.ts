import fs from "node:fs";
import path from "node:path";
import {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  COMPONENT_PERMISSIONS,
  expandPermissions,
  matchesPermissionRule,
  PERMISSIONS,
  permissionsForServiceRoles,
  ROLE_PERMISSIONS,
} from "@noname/auth";
import {
  adminActionSchemas,
  adminComponentSchemas,
  DEFAULT_SIGNUP_FORM_VIEWS,
  signupFormViewFieldsSchema,
  validateCatalogElement,
} from "@noname/catalog";
import { SITE_LOCALES } from "@noname/documents";
import { siteLocalesLabels } from "@noname/layout-defaults";
import {
  adminPlatformOnboardingSpec,
  adminPlatformSpec,
  adminSiteLocalesSpec,
  signupSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { coreActionHandlers } from "../core/actions";
import { platformActions } from "../core/actions/platform";
import { signupActions } from "../core/actions/signup";
import { siteLocaleActions } from "../core/actions/site-locales";
import { adminComponents } from "./registry";

/**
 * The locale-onboarding surfaces (signup default, platform onboarding, Languages picker) are spec-driven:
 * a label key missing from the props schema, a seed prop the schema dropped, or an action the component
 * calls without a declaration is invisible until the page renders. These assertions hold the layout seeds,
 * catalog schemas, component sources, handlers and capability tables together.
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

function sourceOf(files: string[]): string {
  return files.map((file) => fs.readFileSync(path.join(process.cwd(), file), "utf8")).join("\n");
}

const PARITY: Array<{
  name: string;
  component: keyof typeof adminComponentSchemas;
  spec: unknown;
  files: string[];
  /** Props injected by the platform disclosure rather than seeded by the panel spec. */
  injected?: string[];
  /** The panel's title/description are page chrome; AdminShell renders them, not the component. */
  pageChrome?: boolean;
}> = [
  {
    name: "PlatformTenantOnboarding",
    component: "PlatformTenantOnboarding",
    spec: adminPlatformOnboardingSpec,
    files: ["packages/client/src/admin/components/platform/PlatformTenantOnboarding.tsx"],
    pageChrome: true,
  },
  {
    name: "PlatformTenantsAdmin",
    component: "PlatformTenantsAdmin",
    spec: adminPlatformSpec,
    files: ["packages/client/src/admin/components/platform/PlatformTenantsAdmin.tsx"],
    pageChrome: true,
  },
  {
    name: "SiteLocalesForm",
    component: "SiteLocalesForm",
    spec: adminSiteLocalesSpec,
    files: ["packages/client/src/admin/components/settings/SiteLocalesForm.tsx"],
    injected: ["orgId"],
    pageChrome: true,
  },
];

describe("locale onboarding admin specs", () => {
  it("keeps the seven new SiteLocalesForm labels optional so an older published panel still validates", () => {
    // The component falls back to the shipped copy; the schema must not reject an old panel that
    // predates these labels (it would log `props did not match the catalogue` and fail write-gates).
    const {
      addLocaleNoneAvailable: _addLocaleNoneAvailable,
      unconfiguredTitle: _unconfiguredTitle,
      unconfiguredHelp: _unconfiguredHelp,
      initialDefaultLabel: _initialDefaultLabel,
      initialDefaultPlaceholder: _initialDefaultPlaceholder,
      initialDefaultRequired: _initialDefaultRequired,
      initialSaveLabel: _initialSaveLabel,
      ...oldPanelProps
    } = siteLocalesLabels;
    expect(validateCatalogElement({ type: "SiteLocalesForm", props: oldPanelProps })).toEqual({
      ok: true,
    });
    // The current seed (all seven present) still validates too.
    const seeded = specElement(adminSiteLocalesSpec, "SiteLocalesForm")?.props ?? {};
    expect(validateCatalogElement({ type: "SiteLocalesForm", props: seeded })).toEqual({
      ok: true,
    });
    for (const key of [
      "addLocaleNoneAvailable",
      "unconfiguredTitle",
      "unconfiguredHelp",
      "initialDefaultLabel",
      "initialDefaultPlaceholder",
      "initialDefaultRequired",
      "initialSaveLabel",
    ]) {
      expect(
        (
          adminComponentSchemas.SiteLocalesForm as unknown as {
            props: { shape: Record<string, { isOptional(): boolean }> };
          }
        ).props.shape[key]?.isOptional(),
        key,
      ).toBe(true);
    }
  });

  it("validates the onboarding, platform console and Languages panels against the catalogue", () => {
    const failures: string[] = [];
    for (const [key, spec] of [
      ["admin_platform_onboarding", adminPlatformOnboardingSpec],
      ["admin_platform", adminPlatformSpec],
      ["admin_site_locales", adminSiteLocalesSpec],
    ] as const) {
      for (const element of specElements(spec)) {
        if (!element.type || element.type === "StackBase" || element.type === "MountAction")
          continue;
        const validation = validateCatalogElement({ type: element.type, props: element.props });
        if (!validation.ok) failures.push(`${key}.${element.id}: ${validation.reason}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps layout seeds, catalog schemas and component sources in exact label parity", () => {
    for (const entry of PARITY) {
      const schema = adminComponentSchemas[entry.component] as unknown as {
        props: { shape: Record<string, unknown> };
      };
      const schemaKeys = Object.keys(schema.props.shape).sort();
      const seedProps = specElement(entry.spec, entry.component)?.props ?? {};
      const seedKeys = Object.keys(seedProps).sort();
      const seededSchemaKeys = schemaKeys.filter((key) => !(entry.injected ?? []).includes(key));
      expect(seedKeys, `${entry.name} seed↔schema`).toEqual(seededSchemaKeys);

      const source = sourceOf(entry.files);
      const pageChrome = entry.pageChrome ? new Set(["title", "description"]) : new Set<string>();
      const unreferenced = schemaKeys.filter(
        (key) => !pageChrome.has(key) && !new RegExp(`\\b${key}\\b`).test(source),
      );
      expect(unreferenced, `${entry.name} unreferenced schema labels`).toEqual([]);
    }
  });

  it("keeps every category of the platform onboarding control in flat props", () => {
    const onboarding = specElement(adminPlatformOnboardingSpec, "PlatformTenantOnboarding");
    const props = onboarding?.props ?? {};
    expect(props.title).toBe("Onboard a tenant");
    expect(props.defaultLocaleLabel).toBe("Default site language");
    expect(props.firstAdminEmailLabel).toBe("First admin email");
    expect(String(props.defaultLocaleHint)).toContain("All supported site locales");
    expect(String(props.firstAdminEmailHint)).toContain("Optional");
    expect(props.tenantLanguagesHrefTemplate).toContain("/admin/platform?tenant={orgId}");
    expect(props.tenantListHref).toBe("/admin/platform");
    expect(props).not.toHaveProperty("config");
    expect(props).not.toHaveProperty("labels");
  });

  it("links the platform console to onboarding instead of carrying an inline create form", () => {
    const tenants = specElement(adminPlatformSpec, "PlatformTenantsAdmin");
    const props = tenants?.props ?? {};
    expect(props.onboardingHref).toBe("/admin/platform/onboarding");
    expect(props.onboardingLinkLabel).toBe("Onboard a tenant");
    // The old inline create props are gone from both schema and seed.
    for (const removed of ["newTenantSlugLabel", "newTenantSlugPlaceholder", "createLabel"]) {
      expect(props, removed).not.toHaveProperty(removed);
      expect(
        (adminComponentSchemas.PlatformTenantsAdmin as unknown as { props: { shape: object } })
          .props.shape,
        removed,
      ).not.toHaveProperty(removed);
    }
    expect(adminComponents.PlatformTenantOnboarding).toBeDefined();
    expect(adminComponents.PlatformTenantsAdmin).toBeDefined();
    // Release id stays (Promote uses it), as do per-row invite and the Languages disclosure.
    expect(props.releaseIdLabel).toBe("Release id");
    expect(props.inviteLabel).toBe("Invite");
    expect(props.languagesLabel).toBe("Languages");
  });

  it("gates onboarding and tenant creation on platform write only, never on tenant roles", () => {
    const write = { all: [PERMISSIONS.RELEASES_PLATFORM_WRITE] };
    expect(COMPONENT_PERMISSIONS.PlatformTenantOnboarding).toEqual(write);
    expect(ADMIN_ROUTE_PERMISSIONS.platform_onboarding).toEqual(write);
    expect(ACTION_PERMISSIONS.createPlatformTenant).toEqual(write);
    // Read-only platform operators cannot create; the panel must stay behind the write capability.
    expect(
      matchesPermissionRule(
        COMPONENT_PERMISSIONS.PlatformTenantOnboarding,
        new Set<string>(permissionsForServiceRoles(["platform_operator"])),
      ),
    ).toBe(true);
    expect(
      matchesPermissionRule(
        COMPONENT_PERMISSIONS.PlatformTenantOnboarding,
        new Set<string>([PERMISSIONS.RELEASES_PLATFORM_READ]),
      ),
    ).toBe(false);
    for (const role of Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>) {
      expect(
        matchesPermissionRule(
          COMPONENT_PERMISSIONS.PlatformTenantOnboarding,
          new Set<string>(expandPermissions([role])),
        ),
        role,
      ).toBe(false);
    }
  });

  it("declares every onboarding, platform console, site-locale and signup action it calls", () => {
    const handlers = {
      ...platformActions,
      ...siteLocaleActions,
      ...signupActions,
    } as Record<string, unknown>;
    const declared = adminActionSchemas as Record<string, unknown>;
    for (const name of [
      "loadPlatformTenants",
      "createPlatformTenant",
      "refreshPlatformOnboarding",
      "backfillPlatformTenants",
      "repairPlatformNotificationTemplates",
      "invitePlatformTenant",
      "ackPlatformTenant",
      "promotePlatformTenant",
      "rollbackPlatformTenant",
      "deletePlatformTenant",
      "purgePlatformTenant",
      "loadPlatformTenantHistory",
      "loadSiteLocales",
      "saveSiteLocales",
      "previewDefaultLocaleMigration",
      "applyDefaultLocaleMigration",
    ]) {
      expect(handlers, name).toHaveProperty(name);
      expect(coreActionHandlers, name).toHaveProperty(name);
      expect(declared, name).toHaveProperty(name);
    }
    // Signup's loaded action schemas live in `coreActionSchemas`; each has a core handler.
    for (const name of Object.keys(signupActions)) {
      expect(coreActionHandlers, name).toHaveProperty(name);
    }
  });

  it("keeps the signup default field, locales and steps in the catalog's single copy source", () => {
    // The layout seed carries the same defaults object the spec test renders; it must validate against the
    // component schema so a new field can never be added to only one of them.
    const parsed = signupFormViewFieldsSchema.parse(DEFAULT_SIGNUP_FORM_VIEWS);
    expect(parsed.request.fields.defaultLocale).toBe("Default site language");
    expect(parsed.request.fields.defaultLocaleRequired.length).toBeGreaterThan(5);
    expect(parsed.request.fields.invalidLocale.length).toBeGreaterThan(5);
    expect(Object.keys(parsed.provisioning.fields.steps)).toEqual([
      "directory",
      "identity",
      "eval_account",
      "layouts",
      "site_locale",
      "notification_templates",
      "invite",
    ]);
    const signup = specElement(signupSpec, "SignupForm");
    expect(signup?.props?.views).toEqual(DEFAULT_SIGNUP_FORM_VIEWS);
    // The options come from the shared supported registry (13 locales at the time of writing; never a
    // hand-typed list in the component). At least en-US and a non-English default are present.
    expect(SITE_LOCALES.length).toBeGreaterThanOrEqual(2);
    expect(SITE_LOCALES.some((locale) => locale.tag === "en-US")).toBe(true);
    expect(SITE_LOCALES.some((locale) => locale.tag !== "en-US")).toBe(true);
    for (const locale of SITE_LOCALES) expect(locale.autonym.length).toBeGreaterThan(0);
  });

  it("moves the signup form off direct signup-api calls and the Languages picker off free-text codes", () => {
    const signupForm = sourceOf(["packages/client/src/signup/SignupForm.tsx"]);
    expect(signupForm).not.toMatch(/signup-api/);
    expect(signupForm).not.toMatch(/\bfetch\s*\(/);
    expect(signupForm).toContain("SITE_LOCALES");
    expect(signupForm).toContain("defaultLocale");
    const signupActionsSource = sourceOf(["packages/client/src/core/actions/signup.ts"]);
    // Only the action module talks to the wire layer.
    for (const wire of [
      "requestSignup",
      "verifySignup",
      "fetchSignupStatus",
      "retrySignup",
      "fetchSlugAvailability",
    ]) {
      expect(signupActionsSource, wire).toContain(wire);
    }

    const localesForm = sourceOf([
      "packages/client/src/admin/components/settings/SiteLocalesForm.tsx",
    ]);
    // The add-language control is a registry picker with autonyms, not a free-text BCP 47 input.
    expect(localesForm).toContain("SITE_LOCALES");
    expect(localesForm).toContain("isSupportedSiteLocale");
    expect(localesForm).toContain("siteLocaleAutonym");
    expect(localesForm).not.toContain("canonicalLocaleTag");
    expect(localesForm).not.toContain("addLocaleInvalid");
    expect(localesForm).not.toContain("localeCodeHint");
    expect(localesForm).toContain("initialDefault");
    expect(localesForm).toContain("unconfigured");
  });
});
