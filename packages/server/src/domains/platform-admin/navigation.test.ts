import { describe, expect, it } from "vitest";
import { InvalidNavigationError } from "../../kernel/errors/domain-error";
import { projectAdminNavigation } from "./navigation";
import type { PlatformAdminNavigationEntry } from "./ports";

const ROUTE_HOME = "11111111-1111-4111-8111-111111111111";
const ROUTE_CONTENT = "22222222-2222-4222-8222-222222222222";
const ROUTE_ACCESS = "33333333-3333-4333-8333-333333333333";
const ROUTE_ACCOUNT = "44444444-4444-4444-8444-444444444444";
const ROUTE_MISSING = "55555555-5555-4555-8555-555555555555";

const ROUTES = [
  { id: ROUTE_HOME, title: "Dashboard" },
  { id: ROUTE_CONTENT, title: "Content" },
  { id: ROUTE_ACCESS, title: "Access" },
  { id: ROUTE_ACCOUNT, title: "My account" },
];

function entry(menu: string, nodes: unknown): PlatformAdminNavigationEntry {
  return { documentId: `doc-${menu}`, data: { title: menu, menu, nodes } };
}

function link(id: string, routeId: string, extra: Record<string, unknown> = {}) {
  return { id, kind: "link", target: { kind: "adminRoute", routeId }, ...extra };
}

function expectInvalid(entries: PlatformAdminNavigationEntry[]) {
  try {
    projectAdminNavigation({ entries, routes: ROUTES });
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidNavigationError);
    expect((error as InvalidNavigationError).code).toBe("INVALID_NAVIGATION");
    return error as InvalidNavigationError;
  }
  throw new Error("expected projection to fail closed");
}

describe("manifest navigation projection", () => {
  it("filters links to surviving routes, defaults labels to route titles, and prunes empty groups and menus", () => {
    const navigation = projectAdminNavigation({
      entries: [
        entry("admin.sidebar", [
          {
            id: "primary",
            kind: "group",
            children: [
              link("home", ROUTE_HOME, { icon: "home" }),
              link("content", ROUTE_CONTENT, { label: "  Custom content  ", icon: null }),
              link("missing", ROUTE_MISSING),
              link("access", ROUTE_ACCESS),
            ],
          },
          {
            id: "settings",
            kind: "group",
            label: "Settings",
            children: [link("settings-access", ROUTE_ACCESS)],
          },
          {
            id: "empty",
            kind: "group",
            label: "Empty",
            children: [link("empty-missing", ROUTE_MISSING)],
          },
        ]),
        entry("admin.profile", [link("account", ROUTE_ACCOUNT, { icon: "account" })]),
      ],
      // Only home/account survive in this caller; the content/access/missing links and both
      // affected groups are pruned from the manifest.
      routes: ROUTES.filter((route) => route.id === ROUTE_HOME || route.id === ROUTE_ACCOUNT),
    });

    expect(navigation).toEqual({
      menus: [
        {
          id: "admin.sidebar",
          nodes: [
            {
              id: "primary",
              kind: "group",
              children: [
                {
                  id: "home",
                  kind: "link",
                  label: "Dashboard",
                  icon: "home",
                  target: { kind: "adminRoute", routeId: ROUTE_HOME },
                },
              ],
            },
          ],
        },
        {
          id: "admin.profile",
          nodes: [
            {
              id: "account",
              kind: "link",
              label: "My account",
              icon: "account",
              target: { kind: "adminRoute", routeId: ROUTE_ACCOUNT },
            },
          ],
        },
      ],
    });
  });

  it("keeps authored labels/normalized values, explicit nulls and labelled groups; drops no surviving link", () => {
    const navigation = projectAdminNavigation({
      entries: [
        entry("admin.sidebar", [
          {
            id: "primary",
            kind: "group",
            label: null,
            children: [
              link("content", ROUTE_CONTENT, { label: "  Custom content  ", icon: null }),
              link("home", ROUTE_HOME, { icon: "home" }),
            ],
          },
          {
            id: "settings",
            kind: "group",
            label: "  Settings  ",
            children: [link("access", ROUTE_ACCESS)],
          },
        ]),
      ],
      routes: ROUTES,
    });
    expect(navigation.menus[0]).toEqual({
      id: "admin.sidebar",
      nodes: [
        {
          id: "primary",
          kind: "group",
          label: null,
          children: [
            {
              id: "content",
              kind: "link",
              label: "Custom content",
              icon: null,
              target: { kind: "adminRoute", routeId: ROUTE_CONTENT },
            },
            {
              id: "home",
              kind: "link",
              label: "Dashboard",
              icon: "home",
              target: { kind: "adminRoute", routeId: ROUTE_HOME },
            },
          ],
        },
        {
          id: "settings",
          kind: "group",
          label: "Settings",
          children: [
            {
              id: "access",
              kind: "link",
              label: "Access",
              target: { kind: "adminRoute", routeId: ROUTE_ACCESS },
            },
          ],
        },
      ],
    });
  });

  it("omits every menu when no node survives and returns menus in canonical order", () => {
    const nothing = projectAdminNavigation({
      entries: [
        entry("admin.sidebar", [link("home", ROUTE_MISSING)]),
        entry("admin.profile", [link("account", ROUTE_MISSING)]),
      ],
      routes: ROUTES,
    });
    expect(nothing).toEqual({ menus: [] });

    const ordered = projectAdminNavigation({
      entries: [
        entry("site.zeta", [link("zeta", ROUTE_HOME)]),
        entry("admin.profile", [link("profile", ROUTE_HOME)]),
        entry("site.alpha", [link("alpha", ROUTE_HOME)]),
        entry("admin.sidebar", [link("sidebar", ROUTE_HOME)]),
      ],
      routes: ROUTES,
    });
    expect(ordered.menus.map((menu) => menu.id)).toEqual([
      "admin.sidebar",
      "admin.profile",
      "site.alpha",
      "site.zeta",
    ]);
  });

  it("fails closed for a malformed stored tree, duplicate node ids across menus and duplicate menu ids", () => {
    expectInvalid([entry("admin.sidebar", "not-an-array")]);
    expectInvalid(
      [entry("admin.sidebar", [link("same", ROUTE_HOME)])].concat([
        entry("admin.profile", [link("same", ROUTE_ACCOUNT)]),
      ]),
    );
    expectInvalid([
      entry("admin.sidebar", [link("one", ROUTE_HOME)]),
      entry("admin.sidebar", [link("two", ROUTE_ACCESS)]),
    ]);
    expectInvalid([
      entry("admin.sidebar", [
        { id: "primary", kind: "group", children: [{ id: "bad", kind: "weird" }] },
      ]),
    ]);
    expectInvalid([
      entry("admin.sidebar", [
        { id: "home", kind: "link", target: { kind: "url", href: "/admin/home" } },
      ]),
    ]);
    expectInvalid([
      entry("admin.sidebar", [
        { id: "home", kind: "link", target: { kind: "adminRoute", routeId: "not-a-uuid" } },
      ]),
    ]);
    // A published entry missing its `menu` field or `nodes` field fails as typed navigation invalid.
    expectInvalid([{ documentId: "doc-1", data: { title: "Broken", nodes: [] } }]);
    expectInvalid([{ documentId: "doc-1", data: { title: "Broken", menu: "admin.sidebar" } }]);
  });

  it("does not read permissions from menu nodes: only the surviving route set grants a link", () => {
    const entries = [
      entry("admin.sidebar", [link("home", ROUTE_HOME), link("access", ROUTE_ACCESS)]),
    ];
    const navigation = projectAdminNavigation({ entries, routes: ROUTES.slice(0, 1) });
    expect(navigation.menus[0]?.nodes.map((node) => node.id)).toEqual(["home"]);
  });
});
