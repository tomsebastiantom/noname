// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminNavNode } from "../../../platform/admin-manifest";
import { AdminNav, type AdminNavProps } from "./AdminNav";

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: vi.fn(async () => undefined) }),
}));

const TREE: AdminNavNode[] = [
  {
    kind: "group",
    id: "primary",
    label: null,
    children: [
      {
        kind: "link",
        id: "home",
        label: "Overview",
        href: "/admin",
        icon: "home",
        routeId: "route-home",
      },
    ],
  },
  {
    kind: "group",
    id: "settings",
    label: "Settings",
    children: [
      {
        kind: "link",
        id: "users",
        label: "Team members",
        href: "/admin/settings/users",
        icon: "access",
        routeId: "route-users",
        sectionLabel: "Settings",
      },
    ],
  },
];

const BASE: AdminNavProps = {
  activeNav: "route-home",
  sidebarTitle: "Admin",
  productName: "Noname",
  navigationLabel: "Admin navigation",
  tree: TREE,
  collapseNavigationLabel: "Collapse navigation",
  expandNavigationLabel: "Expand navigation",
  workQueueCountAriaLabel: "{label}, {count} needing attention",
};

let container: HTMLDivElement;
let root: Root;

function render(overrides: Partial<AdminNavProps> = {}): void {
  act(() => {
    root.render(<AdminNav {...BASE} {...overrides} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-platform-admin-token-csrf; Path=/; Secure";
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
});

describe("AdminNav manifest navigation tree", () => {
  it("renders the sidebar menu links and keeps an unlabelled group headerless", () => {
    render();
    expect(container.querySelector('a[href="/admin"]')?.textContent).toBe("Overview");
    expect(container.querySelector('a[href="/admin/settings/users"]')?.textContent).toBe(
      "Team members",
    );
    expect(container.textContent).not.toContain("Navigation");
    expect(container.textContent).toContain("Settings");
    expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe("Admin navigation");
    expect(
      [...container.querySelectorAll("button")].filter((button) => button.textContent?.trim()),
    ).toHaveLength(1);
  });

  it("renders no link or header for an empty group", () => {
    render({ tree: [{ kind: "group", id: "primary", label: null, children: [] }] });
    expect(container.querySelector('a[href="/admin/settings/security"]')).toBeNull();
    expect(container.textContent).not.toContain("Team members");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("renders nested groups and links recursively in menu order", () => {
    render({
      tree: [
        {
          kind: "group",
          id: "primary",
          label: null,
          children: [
            {
              kind: "link",
              id: "home",
              label: "Overview",
              href: "/admin",
              icon: "home",
              routeId: "route-home",
            },
            {
              kind: "group",
              id: "settings",
              label: "Settings",
              children: [
                {
                  kind: "link",
                  id: "users",
                  label: "Team members",
                  href: "/admin/settings/users",
                  icon: "access",
                  routeId: "route-users",
                  sectionLabel: "Settings",
                },
                {
                  kind: "group",
                  id: "settings.more",
                  label: "More",
                  children: [
                    {
                      kind: "link",
                      id: "auth",
                      label: "Auth settings",
                      href: "/admin/settings/auth",
                      icon: null,
                      routeId: "route-auth",
                      sectionLabel: "More",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    const links = [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).toEqual(["/admin", "/admin/settings/users", "/admin/settings/auth"]);
    expect(container.textContent).toContain("Settings");
    expect(container.textContent).toContain("More");
  });

  it("highlights the link whose target route id is the active route", () => {
    render();
    const active = container.querySelector<HTMLAnchorElement>('a[href="/admin"]');
    const inactive = container.querySelector<HTMLAnchorElement>('a[href="/admin/settings/users"]');
    expect(active?.className).toContain("shadow-sm");
    expect(inactive?.className).not.toContain("shadow-sm");
  });

  it("is navigation-only: no storefront link, sign-out action or sign-in affordance", () => {
    render();
    const sidebar = container.querySelector("aside");
    expect(sidebar?.querySelector('a[href="/"]')).toBeNull();
    expect(sidebar?.querySelector('a[href="/login"]')).toBeNull();
    expect(sidebar?.textContent).not.toContain("Sign out");
    expect(sidebar?.querySelector('a[aria-label="Sign out"]')).toBeNull();
    // Only the labelled group toggle remains as a button; the account actions left the sidebar.
    expect(sidebar?.querySelectorAll("button")).toHaveLength(1);
  });

  it("expands and collapses a labelled manifest group", () => {
    render();
    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('a[href="/admin/settings/users"]')).not.toBeNull();
    act(() => toggle?.click());
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('a[href="/admin/settings/users"]')).toBeNull();
  });

  it("renders routed icons, displays positive work-queue badges and uses accessible labels", () => {
    render({ badges: { "/admin/settings/users": 3 } });
    const link = container.querySelector<HTMLAnchorElement>('a[href="/admin/settings/users"]');
    expect(link?.querySelector("svg")).not.toBeNull();
    expect(link?.getAttribute("aria-label")).toBe("Team members, 3 needing attention");
    expect(link?.textContent).toContain("3");
  });

  it("does not render a badge for a zero count", () => {
    render({ badges: { "/admin/settings/users": 0 } });
    const link = container.querySelector<HTMLAnchorElement>('a[href="/admin/settings/users"]');
    expect(link?.getAttribute("aria-label")).toBeNull();
    expect(link?.querySelector(".bg-destructive")).toBeNull();
    expect(link?.textContent).toBe("Team members");
  });

  it("supports the collapsed rail: icons only, labelled links, no group headings, and the toggle", () => {
    const onToggleCollapse = vi.fn();
    render({
      collapsed: true,
      onToggleCollapse,
      badges: { "/admin/settings/users": 3 },
    });
    const link = container.querySelector<HTMLAnchorElement>('a[href="/admin/settings/users"]');
    expect(link?.querySelector("svg")).not.toBeNull();
    expect(link?.getAttribute("title")).toBe("Team members");
    expect(link?.getAttribute("aria-label")).toBe("Team members, 3 needing attention");
    expect(link?.textContent).not.toContain("Team members");
    expect(
      [...container.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Settings",
      ),
    ).toBe(false);
    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Expand navigation",
    );
    act(() => toggle?.click());
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
  });

  it("persists a collapsed group by its stable node id across a remount", () => {
    render();
    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    act(() => toggle?.click());
    expect(container.querySelector('a[href="/admin/settings/users"]')).toBeNull();
    expect(localStorage.getItem("noname:admin-shell:closed-sections")).toBe(
      JSON.stringify(["settings"]),
    );

    act(() => root.unmount());
    root = createRoot(container);
    render();
    expect(container.querySelector('a[href="/admin/settings/users"]')).toBeNull();
    const reopened = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    expect(reopened?.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a collapsed group closed after its localized label changes", () => {
    render();
    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    act(() => toggle?.click());
    act(() => root.unmount());
    root = createRoot(container);
    render({
      tree: [
        TREE[0] as AdminNavNode,
        {
          kind: "group",
          id: "settings",
          label: "Réglages",
          children: [
            {
              kind: "link",
              id: "users",
              label: "Membres",
              href: "/admin/settings/users",
              icon: "access",
              routeId: "route-users",
              sectionLabel: "Réglages",
            },
          ],
        },
      ],
    });
    expect(container.querySelector('a[href="/admin/settings/users"]')).toBeNull();
    const translated = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Réglages",
    );
    expect(translated?.getAttribute("aria-expanded")).toBe("false");
  });
});
