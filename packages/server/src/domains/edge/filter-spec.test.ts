import { PERMISSIONS } from "@noname/auth";
import { layoutSpecSchema } from "@noname/contracts";
import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
import { describe, expect, it } from "vitest";
import { filterSpecForPermissions, type Spec } from "./filter-spec";

const perms = (...keys: string[]) => new Set<string>(keys);

const TENANT_ADMIN = perms(
  PERMISSIONS.LAYOUT_DRAFT_WRITE,
  PERMISSIONS.CONTENT_DRAFT_WRITE,
  PERMISSIONS.PAGE_DRAFT_WRITE,
  PERMISSIONS.AUTH_MANAGE,
  PERMISSIONS.SCOPE_MANAGE,
  PERMISSIONS.ANALYTICS_VIEW,
  PERMISSIONS.FLAGS_WRITE,
  COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
);

const OPERATOR = perms(PERMISSIONS.RELEASES_PLATFORM_READ, PERMISSIONS.RELEASES_PLATFORM_WRITE);

const CUSTOMER = perms(PERMISSIONS.STOREFRONT_VIEW);

function consoleSpec(): Spec {
  return {
    root: "shell",
    elements: {
      shell: {
        type: "AdminShell",
        props: {
          title: "Admin",
          navItems: [
            { id: "home", href: "/admin" },
            { id: "platform", href: "/admin/platform" },
          ],
          settingsItems: [{ id: "users", href: "/admin/settings/users" }],
        },
        children: ["panel", "orders"],
      },
      panel: { type: "StackBase", props: {}, children: ["tenants", "schedules"] },
      tenants: { type: "PlatformTenantsAdmin", props: {} },
      schedules: { type: "SchedulesAdmin", props: {} },
      orders: { type: "OrdersAdmin", props: {} },
      orphan: { type: "TextBase", props: { content: "not referenced" } },
    },
  };
}

describe("filterSpecForPermissions", () => {
  it("keeps platform panels for an operator, and keeps only the nav it may use", () => {
    const { spec, dropped, removedNav } = filterSpecForPermissions(consoleSpec(), OPERATOR);
    expect(spec?.elements?.tenants).toBeDefined();
    expect(spec?.elements?.schedules).toBeDefined();
    expect(dropped).toEqual([{ component: "OrdersAdmin", reason: "permission" }]);
    // A platform-only session holds no staff permission, so the tenant-admin nav entries are removed; the console's own
    // entry survives. This is the rule working, not a layout decision.
    expect(removedNav.sort()).toEqual(["home", "users"]);
    const shellProps = spec?.elements?.shell?.props as { navItems: Array<{ id: string }> };
    expect(shellProps.navItems.map((item) => item.id)).toEqual(["platform"]);
  });

  it("drops platform panels and the platform nav entry for a tenant admin", () => {
    const { spec, dropped, removedNav } = filterSpecForPermissions(consoleSpec(), TENANT_ADMIN);
    expect(spec?.elements?.tenants).toBeUndefined();
    expect(spec?.elements?.schedules).toBeUndefined();
    expect(spec?.elements?.orders).toBeDefined();
    expect(dropped.map((entry) => entry.component)).toEqual([
      "PlatformTenantsAdmin",
      "SchedulesAdmin",
    ]);
    expect(removedNav).toContain("platform");
    const shellProps = spec?.elements?.shell?.props as { navItems: Array<{ id: string }> };
    expect(shellProps.navItems.map((item) => item.id)).toEqual(["home"]);
    // No dangling child references survive.
    expect(spec?.elements?.panel?.children).toEqual([]);
  });

  it("leaves a storefront-only customer with no admin surface at all", () => {
    const { spec, dropped } = filterSpecForPermissions(consoleSpec(), CUSTOMER);
    expect(dropped.map((entry) => entry.component).sort()).toEqual([
      "OrdersAdmin",
      "PlatformTenantsAdmin",
      "SchedulesAdmin",
    ]);
    const shellProps = spec?.elements?.shell?.props as {
      navItems: unknown[];
      settingsItems: unknown[];
    };
    expect(shellProps.navItems).toEqual([]);
    expect(shellProps.settingsItems).toEqual([]);
  });

  it("returns null when the root itself is withheld", () => {
    const spec: Spec = {
      root: "tenants",
      elements: { tenants: { type: "PlatformTenantsAdmin", props: {} } },
    };
    const { spec: projected, dropped } = filterSpecForPermissions(spec, TENANT_ADMIN);
    expect(projected).toBeNull();
    expect(dropped).toEqual([{ component: "PlatformTenantsAdmin", reason: "permission" }]);
  });

  it("prunes orphaned subtrees so the projected spec stays renderable", () => {
    const { spec } = filterSpecForPermissions(consoleSpec(), TENANT_ADMIN);
    expect(spec?.elements?.orphan).toBeUndefined();
  });

  it("strips write actions the caller lacks and keeps the element's other props", () => {
    const spec: Spec = {
      root: "promote",
      elements: {
        promote: {
          type: "PlatformTenantsAdmin",
          props: {
            title: "Tenants",
            action: "promotePlatformTenant",
            actionParams: { orgId: "x" },
          },
        },
      },
    };
    const stripped = filterSpecForPermissions(spec, perms(PERMISSIONS.RELEASES_PLATFORM_READ));
    expect(stripped.strippedActions).toEqual(["promotePlatformTenant"]);
    const props = stripped.spec?.elements?.promote?.props as Record<string, unknown>;
    expect(props.action).toBeUndefined();
    expect(props.actionParams).toBeUndefined();
    expect(props.title).toBe("Tenants");

    const kept = filterSpecForPermissions(spec, OPERATOR);
    expect(kept.strippedActions).toEqual([]);
    const promoteProps = kept.spec?.elements?.promote?.props as Record<string, unknown> | undefined;
    expect(promoteProps?.action).toBe("promotePlatformTenant");
  });

  it("filters dashboard shortcut links with the same route rules", () => {
    const spec: Spec = {
      root: "home",
      elements: {
        home: {
          type: "AdminHome",
          props: {
            title: "Dashboard",
            links: [
              { id: "pages", href: "/admin/routes" },
              { id: "orders", href: "/admin/orders" },
            ],
          },
        },
      },
    };
    const editor = perms(PERMISSIONS.PAGE_DRAFT_WRITE);
    const { spec: projected, removedNav } = filterSpecForPermissions(spec, editor);
    const props = projected?.elements?.home?.props as { links: Array<{ id: string }> };
    expect(props.links.map((link) => link.id)).toEqual(["pages"]);
    expect(removedNav).toContain("orders");
  });

  it("treats unclassified components as public (core catalog default)", () => {
    const spec: Spec = {
      root: "hero",
      elements: { hero: { type: "Hero", props: { title: "Hi" } } },
    };
    const { spec: projected, dropped } = filterSpecForPermissions(spec, CUSTOMER);
    expect(dropped).toEqual([]);
    expect(projected?.elements?.hero).toBeDefined();
  });

  it("hides nav and shortcut ids of extensions the org has not installed", () => {
    const spec: Spec = {
      root: "shell",
      elements: {
        shell: {
          type: "AdminShell",
          props: {
            navItems: [
              { id: "home", href: "/admin" },
              { id: "orders", href: "/admin/orders" },
            ],
          },
        },
      },
    };
    const projected = filterSpecForPermissions(spec, TENANT_ADMIN, {
      hiddenNavIds: ["orders"],
    });
    const shellProps = projected.spec?.elements?.shell?.props as {
      navItems: Array<{ id: string }>;
    };
    expect(shellProps.navItems.map((item) => item.id)).toEqual(["home"]);
    expect(projected.removedNav).toContain("orders");
  });

  it("filters nested nav groups recursively and prunes a group left with no visible children", () => {
    const spec: Spec = {
      root: "shell",
      elements: {
        shell: {
          type: "AdminShell",
          props: {
            navItems: [
              {
                id: "orders_group",
                defaultExpanded: true,
                children: [
                  { id: "orders", href: "/admin/orders" },
                  { id: "pages", href: "/admin/routes" },
                ],
              },
              {
                id: "users_group",
                children: [{ id: "users", href: "/admin/settings/users" }],
              },
            ],
          },
        },
      },
    };
    const editor = perms(PERMISSIONS.PAGE_DRAFT_WRITE);
    const { spec: projected, removedNav } = filterSpecForPermissions(spec, editor);
    const shellProps = projected?.elements?.shell?.props as {
      navItems: Array<{
        id: string;
        defaultExpanded?: boolean;
        children?: Array<{ id: string; href: string }>;
      }>;
    };

    expect(shellProps.navItems).toEqual([
      {
        id: "orders_group",
        defaultExpanded: true,
        children: [{ id: "pages", href: "/admin/routes" }],
      },
    ]);
    expect(removedNav).toEqual(expect.arrayContaining(["orders", "users"]));
  });

  it("is pure: the input spec is not mutated", () => {
    const input = consoleSpec();
    const before = JSON.stringify(input);
    filterSpecForPermissions(input, TENANT_ADMIN);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("the projected spec keeps its shape (CON-06)", () => {
  it("is still a spec after projection", () => {
    const { spec } = filterSpecForPermissions(consoleSpec(), TENANT_ADMIN);

    // The wire keeps `layout` free-form per element — it belongs to the catalogue — but a projected payload that stopped
    // being a spec (no string root, no element map) used to be undetectable anywhere on the server.
    expect(spec).not.toBeNull();
    expect(layoutSpecSchema.safeParse(spec).success).toBe(true);
  });

  it("strips an action from a declared action prop, not only props.action", () => {
    // CAT-05: a Hero CTA emits through `ctaAction`; the catalogue declares it, so a session without the capability must not receive it.
    const spec: Spec = {
      root: "hero",
      elements: {
        hero: {
          type: "Hero",
          props: {
            title: "Welcome",
            ctaAction: "publishContentEntry",
            ctaActionParams: { id: "about" },
          },
        },
      },
    };

    const projected = filterSpecForPermissions(spec, CUSTOMER);
    const props = projected.spec?.elements?.hero?.props as Record<string, unknown> | undefined;

    expect(props?.ctaAction).toBeUndefined();
    expect(props?.ctaActionParams).toBeUndefined();
    expect(props?.title).toBe("Welcome");
    expect(projected.strippedActions).toEqual(["publishContentEntry"]);
  });

  it("keeps a declared action prop the caller may run", () => {
    const spec: Spec = {
      root: "hero",
      elements: {
        hero: {
          type: "Hero",
          props: { title: "Welcome", ctaAction: "saveContentEntry" },
        },
      },
    };

    const projected = filterSpecForPermissions(spec, TENANT_ADMIN);
    const props = projected.spec?.elements?.hero?.props as Record<string, unknown> | undefined;

    expect(props?.ctaAction).toBe("saveContentEntry");
    expect(projected.strippedActions).toEqual([]);
  });
});
