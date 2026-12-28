import { describe, expect, it } from "vitest";
import {
  ADMIN_NAVIGATION_CONTENT_TYPE,
  ADMIN_PROFILE_MENU_ID,
  ADMIN_SIDEBAR_MENU_ID,
  INVALID_NAVIGATION_ERROR_CODE,
  NAVIGATION_MENU_FIELD_FORMAT,
  adminManifestNavigationSchema,
  adminNavigationLabelOverridesSchema,
  compareAdminNavigationMenuIds,
  menuLinkTargetSchema,
  navigationMenuIdSchema,
  navigationNodeIdSchema,
  resolveMenuLinkLabel,
  validateNavigationMenuTree,
  validateNavigationMenus,
  type AdminManifestNavigation,
  type MenuNode,
} from "./navigation";

const ROUTE_HOME = "11111111-1111-4111-8111-111111111111";
const ROUTE_SETTINGS = "22222222-2222-4222-8222-222222222222";

function expectInvalidTree(tree: unknown, expected: string): void {
  const result = validateNavigationMenuTree(tree);
  expect(result.valid).toBe(false);
  if (result.valid) return;
  expect(result.errorCode).toBe(INVALID_NAVIGATION_ERROR_CODE);
  expect(result.errors.join("; ")).toContain(expected);
}

function expectInvalidMenus(menus: unknown, expected: string): void {
  const result = validateNavigationMenus(menus);
  expect(result.valid).toBe(false);
  if (result.valid) return;
  expect(result.errorCode).toBe(INVALID_NAVIGATION_ERROR_CODE);
  expect(result.errors.join("; ")).toContain(expected);
}

describe("shared navigation contract constants and ids", () => {
  it("pins the admin content type, menu ids and json field marker", () => {
    expect(ADMIN_NAVIGATION_CONTENT_TYPE).toBe("navigation_menu");
    expect(ADMIN_SIDEBAR_MENU_ID).toBe("admin.sidebar");
    expect(ADMIN_PROFILE_MENU_ID).toBe("admin.profile");
    expect(NAVIGATION_MENU_FIELD_FORMAT).toBe("navigationMenu");
  });

  it("accepts stable lowercase dot-separated menu and node ids only", () => {
    for (const id of [
      "admin.sidebar",
      "admin.profile",
      "site.header",
      "primary",
      "platform.account",
      "commerce.orders",
      "group_1",
    ]) {
      expect(navigationMenuIdSchema.safeParse(id).success).toBe(true);
      expect(navigationNodeIdSchema.safeParse(id).success).toBe(true);
    }
    for (const id of [
      "",
      "Admin.sidebar",
      "admin..sidebar",
      "admin sidebar",
      "1admin",
      "admin.sidebar/",
      "-admin",
      "admin:",
    ]) {
      expect(navigationMenuIdSchema.safeParse(id).success).toBe(false);
      expect(navigationNodeIdSchema.safeParse(id).success).toBe(false);
    }
  });

  it("rejects UUID-shaped ids and trailing separators", () => {
    const uuidShaped = "abcdef12-3456-4789-8abc-def012345678";
    for (const schema of [navigationMenuIdSchema, navigationNodeIdSchema]) {
      expect(schema.safeParse(uuidShaped).success).toBe(false);
      for (const id of ["admin-", "admin_", "admin.sidebar-", "primary_"]) {
        expect(schema.safeParse(id).success).toBe(false);
      }
    }
    expectInvalidTree(
      [
        {
          id: uuidShaped,
          kind: "link",
          target: { kind: "adminRoute", routeId: ROUTE_HOME },
        },
      ],
      "UUID-shaped route id",
    );
    expectInvalidMenus({ menus: [{ id: uuidShaped, nodes: [] }] }, "UUID-shaped route id");
  });

  it("keys admin label-pack overrides by node id grammar and non-blank labels", () => {
    expect(
      adminNavigationLabelOverridesSchema.safeParse({
        home: "Accueil",
        "platform.account": "Mon compte",
      }).success,
    ).toBe(true);
    expect(adminNavigationLabelOverridesSchema.safeParse({ "Platform.Account": "x" }).success).toBe(
      false,
    );
    expect(adminNavigationLabelOverridesSchema.safeParse({ home: "   " }).success).toBe(false);
  });

  it("pins the canonical manifest menu order", () => {
    const ids = ["site.footer", "admin.profile", "custom", "admin.sidebar"];
    ids.sort(compareAdminNavigationMenuIds);
    expect(ids).toEqual(["admin.sidebar", "admin.profile", "custom", "site.footer"]);
  });
});

describe("menu tree shape and labels", () => {
  const validTree: MenuNode[] = [
    {
      id: "primary",
      kind: "group",
      label: null,
      children: [
        { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
        {
          id: "settings",
          kind: "link",
          label: "Settings",
          icon: "settings",
          target: { kind: "adminRoute", routeId: ROUTE_SETTINGS },
        },
        { id: "empty", kind: "group", children: [] },
      ],
    },
    {
      id: "account",
      kind: "link",
      label: "My account",
      icon: null,
      target: { kind: "adminRoute", routeId: ROUTE_HOME },
    },
  ];

  it("accepts groups and links in array order, empty groups and unlabelled/null icons", () => {
    const result = validateNavigationMenuTree(validTree);
    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error(result.errors.join("; "));
    expect(result.value).toEqual(validTree);
    expect(result.value.map((node) => node.id)).toEqual(["primary", "account"]);
  });

  it("accepts an empty tree and trims authored labels", () => {
    const empty = validateNavigationMenuTree([]);
    expect(empty.valid).toBe(true);

    const result = validateNavigationMenuTree([
      {
        id: "primary",
        kind: "group",
        children: [
          {
            id: "settings",
            kind: "link",
            label: "  Settings  ",
            target: { kind: "adminRoute", routeId: ROUTE_SETTINGS },
          },
        ],
      },
    ]);
    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error(result.errors.join("; "));
    const group = result.value[0];
    expect(group?.kind).toBe("group");
    if (group?.kind !== "group") throw new Error("expected group");
    expect(group.children[0]).toMatchObject({ label: "Settings" });
  });

  it("defaults a link label to the target title only when no override is set", () => {
    expect(resolveMenuLinkLabel({ label: "Settings" }, "Settings page")).toBe("Settings");
    expect(resolveMenuLinkLabel({}, "Target title")).toBe("Target title");
    expect(resolveMenuLinkLabel({ label: null }, "Target title")).toBe("Target title");
    expect(resolveMenuLinkLabel({ label: "   " }, "Target title")).toBe("Target title");
    expect(resolveMenuLinkLabel({}, null)).toBeUndefined();
  });

  it("rejects duplicate node ids within one tree", () => {
    expectInvalidTree(
      [
        { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
        { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_SETTINGS } },
      ],
      "duplicate node id 'home'",
    );
    expectInvalidTree(
      [
        {
          id: "primary",
          kind: "group",
          children: [
            { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
          ],
        },
        { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_SETTINGS } },
      ],
      "duplicate node id 'home'",
    );
  });

  it("rejects malformed nodes and unknown keys instead of dropping them", () => {
    expectInvalidTree([null], "menu node must be an object");
    expectInvalidTree(["home"], "menu node must be an object");
    expectInvalidTree([{ id: "home", kind: "link" }], "target must be an object");
    expectInvalidTree([{ id: "primary", kind: "group" }], "children must be an array");
    expectInvalidTree(
      [
        {
          id: "home",
          kind: "link",
          target: { kind: "adminRoute", routeId: ROUTE_HOME },
          extra: true,
        },
      ],
      "unknown key 'extra'",
    );
    expectInvalidTree([{ id: "home", kind: "other" }], "menu node kind must be 'group' or 'link'");
    expectInvalidTree(
      [
        {
          id: "primary",
          kind: "group",
          children: [
            {
              id: "child",
              kind: "group",
              children: [
                { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
              ],
              label: "  ",
            },
          ],
        },
      ],
      "label must be",
    );
  });

  it("rejects invalid node ids, labels and icons", () => {
    expectInvalidTree(
      [
        {
          id: "Home",
          kind: "link",
          target: { kind: "adminRoute", routeId: ROUTE_HOME },
        },
      ],
      "node id must be lowercase dot-separated segments",
    );
    expectInvalidTree(
      [
        {
          id: "home",
          kind: "link",
          label: "",
          target: { kind: "adminRoute", routeId: ROUTE_HOME },
        },
      ],
      "label must be",
    );
    expectInvalidTree(
      [
        {
          id: "home",
          kind: "link",
          icon: "Settings",
          target: { kind: "adminRoute", routeId: ROUTE_HOME },
        },
      ],
      "icon must be a lowercase icon name",
    );
  });

  it("rejects url, unknown and malformed admin link targets", () => {
    expectInvalidTree(
      [
        {
          id: "docs",
          kind: "link",
          target: { kind: "url", href: "https://example.com/docs" },
        },
      ],
      "accept only adminRoute targets; url targets are not supported",
    );
    expectInvalidTree(
      [{ id: "home", kind: "link", target: { kind: "route", routeId: ROUTE_HOME } }],
      "target kind must be 'adminRoute' or 'url'",
    );
    expectInvalidTree(
      [{ id: "home", kind: "link", target: { kind: "adminRoute", routeId: "not-a-uuid" } }],
      "target.routeId",
    );
  });
});

describe("owner menu lists and shared target mode", () => {
  const navigation: AdminManifestNavigation = {
    menus: [
      {
        id: "admin.sidebar",
        nodes: [{ id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } }],
      },
      {
        id: "admin.profile",
        nodes: [
          {
            id: "account",
            kind: "link",
            label: "My account",
            target: { kind: "adminRoute", routeId: ROUTE_SETTINGS },
          },
        ],
      },
    ],
  };

  it("accepts menus with unique ids and node ids, preserving menu and node order", () => {
    const result = validateNavigationMenus(navigation);
    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error(result.errors.join("; "));
    expect(result.value).toEqual(navigation);
    expect(result.value.menus.map((menu) => menu.id)).toEqual(["admin.sidebar", "admin.profile"]);
  });

  it("rejects duplicate menu ids", () => {
    expectInvalidMenus(
      {
        menus: [
          { id: "admin.sidebar", nodes: [] },
          { id: "admin.sidebar", nodes: [] },
        ],
      },
      "duplicate menu id 'admin.sidebar'",
    );
  });

  it("rejects a node id reused across two menus", () => {
    expectInvalidMenus(
      {
        menus: [
          {
            id: "admin.sidebar",
            nodes: [
              { id: "account", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
            ],
          },
          {
            id: "admin.profile",
            nodes: [
              {
                id: "account",
                kind: "link",
                target: { kind: "adminRoute", routeId: ROUTE_SETTINGS },
              },
            ],
          },
        ],
      },
      "duplicate node id 'account'",
    );
  });

  it("rejects malformed menu containers and invalid menu ids", () => {
    expectInvalidMenus({ menus: "none" }, "menus must be an array");
    expectInvalidMenus(null, "navigation must be an object");
    const invalidMenuId = validateNavigationMenus({
      menus: [{ id: "Admin.Sidebar", nodes: [] }],
    });
    expect(invalidMenuId.valid).toBe(false);
    if (!invalidMenuId.valid) {
      expect(invalidMenuId.errors.join("; ")).toContain("menu id must be");
    }
    expectInvalidMenus(
      { menus: [{ id: "admin.sidebar", nodes: [], extra: true }] },
      "unknown key 'extra'",
    );
  });

  it("carries the shared url target but rejects it unless the caller opts in", () => {
    const siteMenu = {
      menus: [
        {
          id: "site.header",
          nodes: [
            {
              id: "docs",
              kind: "link",
              label: "Docs",
              target: { kind: "url", href: "https://example.com/docs" },
            },
          ],
        },
      ],
    };
    expect(validateNavigationMenus(siteMenu).valid).toBe(false);
    const allowed = validateNavigationMenus(siteMenu, { allowUrlTargets: true });
    expect(allowed.valid).toBe(true);
    if (allowed.valid) {
      expect(allowed.value.menus[0]?.nodes[0]).toMatchObject({
        target: { kind: "url", href: "https://example.com/docs" },
      });
    }
  });

  it("validates href safety in the shared url target", () => {
    expect(
      menuLinkTargetSchema.safeParse({ kind: "url", href: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(menuLinkTargetSchema.safeParse({ kind: "url", href: "  /admin  " }).success).toBe(true);
    expect(
      menuLinkTargetSchema.safeParse({ kind: "url", href: "https://example.com/x y" }).success,
    ).toBe(false);
    for (const href of [
      "//evil.example/x",
      "/\\evil.example/x",
      "\\\\evil.example/x",
      "https://example.com/\u0085",
      "https://example.com/\u202Eevil",
      "\u202Ehttps://example.com/",
    ]) {
      expect(menuLinkTargetSchema.safeParse({ kind: "url", href }).success, href).toBe(false);
    }
  });
});

describe("admin manifest navigation schema", () => {
  it("parses a valid navigation payload and rejects invalid or url-target menus", () => {
    const payload = {
      menus: [
        {
          id: "admin.sidebar",
          nodes: [
            {
              id: "home",
              kind: "link",
              target: { kind: "adminRoute", routeId: ROUTE_HOME },
            },
            { id: "empty", kind: "group", children: [] },
          ],
        },
      ],
    };
    const parsed = adminManifestNavigationSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual(payload);

    expect(
      adminManifestNavigationSchema.safeParse({
        menus: [
          {
            id: "admin.sidebar",
            nodes: [
              {
                id: "docs",
                kind: "link",
                target: { kind: "url", href: "https://example.com" },
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      adminManifestNavigationSchema.safeParse({
        menus: [
          { id: "admin.sidebar", nodes: [] },
          { id: "admin.sidebar", nodes: [] },
        ],
      }).success,
    ).toBe(false);
    expect(adminManifestNavigationSchema.safeParse({ menus: [], extra: true }).success).toBe(false);
  });
});
