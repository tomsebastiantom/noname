// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminNav, type AdminNavProps } from "./AdminNav";

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: vi.fn(async () => undefined) }),
}));

/**
 * ADMIN-ACCESS §2.5 / §5.2: the shell's "Account security" link was rendered straight from the unfiltered
 * `accountSecurityHref` prop (`AdminNav.tsx:162`), so the nav filter never saw it. It must arrive as a filtered item
 * list from the server and be rendered from that list — an empty list means the route rule removed it.
 */

const BASE: Omit<AdminNavProps, "accountItems"> = {
  activeNav: "home",
  sidebarTitle: "Admin",
  productName: "Noname",
  navItems: [{ id: "home", label: "Overview", href: "/admin" }],
  settingsSectionLabel: "Settings",
  settingsItems: [{ id: "users", label: "Team members", href: "/admin/settings/users" }],
  accountSectionLabel: "Account",
  accountSecurityLabel: "Account security",
  storefrontLabel: "Storefront",
  storefrontHref: "/",
  signOutLabel: "Sign out",
  signInLabel: "Sign in",
};

let container: HTMLDivElement;
let root: Root;

function render(overrides: Partial<AdminNavProps> = {}): void {
  act(() => {
    root.render(<AdminNav {...BASE} {...overrides} />);
  });
}

function accountLink(): HTMLAnchorElement | null {
  return container.querySelector<HTMLAnchorElement>('a[href="/admin/settings/security"]');
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-l58-token");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
});

describe("AdminNav account link", () => {
  it("renders the account link from the projected item list", () => {
    render({ accountItems: [{ id: "account_security", href: "/admin/settings/security" }] });

    expect(accountLink()).not.toBeNull();
    expect(accountLink()?.textContent).toBe("Account security");
  });

  it("renders no account link when the route rule filtered it out, even though the href prop is present", () => {
    render({ accountItems: [] });

    expect(accountLink()).toBeNull();
    expect(container.textContent).not.toContain("Account security");
    // The rest of the nav is unaffected.
    expect(container.textContent).toContain("Team members");
  });

  it("does not show the account section heading when nothing survives the filter", () => {
    render({ accountItems: [] });

    expect(container.textContent).not.toContain("Account");
  });
});

describe("AdminNav groups", () => {
  it("expands and collapses a parent group without losing its child link", () => {
    render({
      navItems: [
        { id: "home", label: "Dashboard", href: "/admin" },
        {
          id: "orders_group",
          label: "Orders",
          defaultExpanded: true,
          children: [{ id: "orders", label: "All orders", href: "/admin/orders" }],
        },
      ],
    });

    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Orders",
    );
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('a[href="/admin/orders"]')?.textContent).toBe("All orders");

    act(() => toggle?.click());
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('a[href="/admin/orders"]')).toBeNull();

    act(() => toggle?.click());
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('a[href="/admin/orders"]')).not.toBeNull();
  });
});

describe("AdminNav sections", () => {
  it("expands and collapses a labelled sidebar section", () => {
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
});
