// @vitest-environment happy-dom
import { adminShellLabels } from "@noname/layout-defaults";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminShellNotifications } from "../../../core/hooks/useAdminShellNotifications";
import { navigateApp } from "../../../platform/app-navigation";
import { AdminTopBar } from "./AdminTopBar";

vi.mock("../../../platform/app-navigation", () => ({
  navigateApp: vi.fn(),
}));

const LABELS = {
  ...adminShellLabels,
  description: null,
  nav: {},
  settings: {},
  observability: {},
  settingsSectionLabel: "",
  accountSectionLabel: "",
  accountSecurity: "",
} as never;

const SECTIONS = [
  {
    label: "Navigation",
    items: [
      { id: "home", label: "Overview", href: "/admin", icon: "home" },
      { id: "content", label: "Content", href: "/admin/content", icon: "content" },
    ],
  },
  {
    label: "Account",
    items: [
      { id: "account", label: "My account", href: "/admin/settings/account", icon: "account" },
    ],
  },
];

const NOTIFICATIONS = {
  unread: 2,
  items: [
    {
      id: "notification-1",
      orgId: "org-1",
      userId: "user-1",
      title: "Draft ready",
      body: "Review the generated draft.",
      trigger: null,
      metadata: {},
      readAt: null,
      createdAt: "2026-12-26T16:00:00.000Z",
    },
    {
      id: "notification-2",
      orgId: "org-1",
      userId: "user-1",
      title: "Run finished",
      body: "The import completed.",
      trigger: null,
      metadata: {},
      readAt: "2026-12-26T15:00:00.000Z",
      createdAt: "2026-12-26T15:00:00.000Z",
    },
  ],
  loading: false,
  error: false,
  refresh: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
} satisfies AdminShellNotifications;

const BASE = {
  labels: LABELS,
  productName: "Noname",
  sections: SECTIONS,
  onOpenNavigation: vi.fn(),
  navigationOpen: false,
  menuButtonRef: createRef<HTMLButtonElement>(),
  notifications: NOTIFICATIONS,
  profile: { displayName: "Ada Lovelace", email: "ada@example.com", role: "admin" },
  signedIn: true,
  onSignOut: vi.fn(),
};

let container: HTMLDivElement;
let root: Root;

function render(overrides: Partial<typeof BASE> = {}): void {
  act(() => {
    root.render(<AdminTopBar {...BASE} {...overrides} />);
  });
}

function buttonByLabel(label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.getAttribute("aria-label") === label,
  );
  if (!button) throw new Error(`button with label "${label}" not found`);
  return button;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AdminTopBar", () => {
  it("opens the command palette, lists routes and actions, and closes on Escape", () => {
    render();
    act(() => buttonByLabel("Search").click());

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute("aria-label")).toBe("Search pages and actions");
    expect(container.querySelector("input")?.getAttribute("placeholder")).toBe(
      "Search pages and actions…",
    );
    expect(container.textContent).toContain("Go to");
    expect(container.textContent).toContain("Actions");

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("navigates from a search result and supports the global command shortcut", () => {
    render();
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      );
    });
    const result = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.textContent?.includes("Overview"),
    );
    expect(result).toBeDefined();
    act(() => result?.click());
    expect(navigateApp).toHaveBeenCalledWith("/admin");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("shows the unread count, opens the notification panel, and confirms read writes", () => {
    render();
    act(() => buttonByLabel("Notifications, 2 unread").click());
    const panel = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Notifications",
    );
    expect(panel).toBeDefined();
    expect(panel?.textContent).toContain("Draft ready");
    expect(panel?.textContent).toContain("Run finished");

    const markAll = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Mark all read",
    );
    act(() => markAll?.click());
    expect(NOTIFICATIONS.markAllRead).toHaveBeenCalledTimes(1);

    const draft = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Draft ready"),
    );
    act(() => draft?.click());
    expect(NOTIFICATIONS.markRead).toHaveBeenCalledWith("notification-1");
  });

  it("opens the profile menu with identity, My account, and sign out", () => {
    render();
    act(() => buttonByLabel("Account menu").click());
    const menu = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Account menu",
    );
    expect(menu).toBeDefined();
    expect(menu?.textContent).toContain("Ada Lovelace");
    expect(menu?.textContent).toContain("ada@example.com");
    expect(menu?.querySelector('a[href="/admin/settings/account"]')).not.toBeNull();

    const signOut = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Sign out",
    );
    act(() => signOut?.click());
    expect(BASE.onSignOut).toHaveBeenCalledTimes(1);
  });
});
