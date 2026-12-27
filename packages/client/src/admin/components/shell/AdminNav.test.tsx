// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminNav, type AdminNavProps } from "./AdminNav";

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: vi.fn(async () => undefined) }),
}));

const BASE: AdminNavProps = {
  activeNav: "home",
  sidebarTitle: "Admin",
  productName: "Noname",
  navigationLabel: "Admin navigation",
  sections: [
    {
      label: "Navigation",
      items: [{ id: "home", label: "Overview", href: "/admin", icon: "home" }],
    },
    {
      label: "Settings",
      items: [
        {
          id: "users",
          label: "Team members",
          href: "/admin/settings/users",
          icon: "access",
        },
      ],
    },
  ],
  accountSectionLabel: "Account",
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
  sessionStorage.setItem("noname:access_token", "lane-platform-admin-token");
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
});

describe("AdminNav manifest sections", () => {
  it("renders the manifest-derived links and hides the first section label", () => {
    render();
    expect(container.querySelector('a[href="/admin"]')?.textContent).toBe("Overview");
    expect(container.querySelector('a[href="/admin/settings/users"]')?.textContent).toBe(
      "Team members",
    );
    expect(container.textContent).not.toContain("Navigation");
    expect(container.textContent).toContain("Settings");
    expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe("Admin navigation");
  });

  it("renders no link for a route absent from the manifest", () => {
    render({ sections: [{ label: "Navigation", items: [] }] });
    expect(container.querySelector('a[href="/admin/settings/security"]')).toBeNull();
    expect(container.textContent).not.toContain("Team members");
  });

  it("is navigation-only: no storefront link, sign-out action or sign-in affordance", () => {
    render();
    const sidebar = container.querySelector("aside");
    expect(sidebar?.querySelector('a[href="/"]')).toBeNull();
    expect(sidebar?.querySelector('a[href="/login"]')).toBeNull();
    expect(sidebar?.textContent).not.toContain("Sign out");
    expect(sidebar?.querySelector('a[aria-label="Sign out"]')).toBeNull();
    // Only the section toggle remains as a button; the account actions left the sidebar.
    expect(sidebar?.querySelectorAll("button")).toHaveLength(1);
  });

  it("expands and collapses a labelled manifest section", () => {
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

  it("supports the collapsed rail: icons only, labelled links, no section headings, and the toggle", () => {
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

  it("persists a collapsed section across a remount", () => {
    render();
    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    act(() => toggle?.click());
    expect(container.querySelector('a[href="/admin/settings/users"]')).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    render();
    expect(container.querySelector('a[href="/admin/settings/users"]')).toBeNull();
    const reopened = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    expect(reopened?.getAttribute("aria-expanded")).toBe("false");
  });

  it("keys persisted section collapse by route identity rather than the localized label", () => {
    render();
    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    act(() => toggle?.click());
    act(() => root.unmount());
    root = createRoot(container);
    render({
      sections: [
        {
          label: "Navigation",
          items: [{ id: "home", label: "Overview", href: "/admin", icon: "home" }],
        },
        {
          label: "Réglages",
          items: [
            {
              id: "users",
              label: "Membres",
              href: "/admin/settings/users",
              icon: "access",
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
