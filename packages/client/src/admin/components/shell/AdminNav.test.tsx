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
    { label: "Navigation", items: [{ id: "home", label: "Overview", href: "/admin" }] },
    {
      label: "Settings",
      items: [{ id: "users", label: "Team members", href: "/admin/settings/users" }],
    },
  ],
  accountSectionLabel: "Account",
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

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-platform-admin-token");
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
});
