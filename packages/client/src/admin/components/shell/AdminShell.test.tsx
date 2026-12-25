// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminShell } from "./AdminShell";

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: vi.fn(async () => undefined) }),
}));

const PROPS = {
  activeNav: "home",
  sections: [{ label: "Navigation", items: [{ id: "home", label: "Overview", href: "/admin" }] }],
  storefrontHref: "/",
  title: "Access",
  description: "Manage access",
  sidebarTitle: "Admin",
  productName: "Noname",
  navigationLabel: "Admin navigation",
  openNavigationLabel: "Open navigation",
  closeNavigationLabel: "Close navigation",
  skipToContentLabel: "Skip to content",
  settingsSectionLabel: "",
  observabilitySectionLabel: "",
  accountSectionLabel: "",
  accountSecurity: "",
  storefront: "← Site",
  signOut: "Sign out",
  signIn: "Sign in",
} as never;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.setItem("noname:access_token", "lane-access-token");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
});

function menuButton(): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.getAttribute("aria-label") === "Open navigation",
  );
  if (!button) throw new Error("the mobile menu button is missing");
  return button as HTMLButtonElement;
}

describe("AdminShell responsive navigation", () => {
  it("offers a first-focus skip link to the admin main region", () => {
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    const skip = container.querySelector<HTMLAnchorElement>('a[href="#admin-main"]');
    expect(skip?.textContent).toBe("Skip to content");
    expect(container.querySelector("main")?.id).toBe("admin-main");
  });

  it("opens the mobile navigation dialog and closes it with Escape, returning focus to the opener", () => {
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });

    const opener = menuButton();
    opener.focus();
    act(() => opener.click());
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute("aria-label")).toBe("Admin navigation");
    expect(container.querySelector('a[href="/admin"]')?.textContent).toBe("Overview");

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("closes the drawer after an in-app nav link is activated", () => {
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    act(() => menuButton().click());
    const dialogLink = container.querySelector<HTMLAnchorElement>(
      '[role="dialog"] a[href="/admin"]',
    );
    expect(dialogLink).toBeTruthy();
    act(() => dialogLink?.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("wraps Tab focus inside the open mobile navigation dialog", () => {
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    act(() => menuButton().click());
    const dialog = container.querySelector('[role="dialog"]');
    if (!dialog) throw new Error("the mobile navigation dialog did not open");
    const focusables = [...dialog.querySelectorAll<HTMLElement>("a, button")];
    const first = focusables[0] as HTMLElement;
    const last = focusables[focusables.length - 1] as HTMLElement;
    last.focus();
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    });
    expect(document.activeElement).toBe(first);
  });
});
