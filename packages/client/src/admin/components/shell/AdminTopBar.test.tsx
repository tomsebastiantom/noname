// @vitest-environment happy-dom
import { adminShellLabels } from "@noname/layout-defaults";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminShellNotifications } from "../../../core/hooks/useAdminShellNotifications";
import type { AdminNavLink } from "../../../platform/admin-manifest";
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

const PAGE_LINKS: AdminNavLink[] = [
  {
    kind: "link",
    id: "home",
    label: "Overview",
    href: "/admin",
    icon: "home",
    routeId: "route-home",
  },
  {
    kind: "link",
    id: "content",
    label: "Content",
    href: "/admin/content",
    icon: "content",
    routeId: "route-content",
    sectionLabel: "Content",
  },
];

const PROFILE_LINKS: AdminNavLink[] = [
  {
    kind: "link",
    id: "account",
    label: "My account",
    href: "/admin/settings/account",
    icon: "account",
    routeId: "route-account",
  },
];

const PLATFORM_PAGE_LINKS: AdminNavLink[] = [
  {
    kind: "link",
    id: "platform.home",
    label: "Admin platform console",
    href: "/admin",
    icon: "platform",
    routeId: "route-platform-home",
  },
];

const PLATFORM_PROFILE_LINKS: AdminNavLink[] = [
  {
    kind: "link",
    id: "platform.account",
    label: "My account",
    href: "/admin/platform/account",
    icon: "account",
    routeId: "route-platform-account",
  },
];

const PLATFORM_ACCOUNT_WITH_TENANT_PATH: AdminNavLink[] = [
  {
    kind: "link",
    id: "platform.account",
    label: "My account",
    href: "/admin/settings/account",
    icon: "account",
    routeId: "route-platform-account",
  },
];

const NOTIFICATIONS: AdminShellNotifications = {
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
  loadError: false,
  writeError: false,
  refresh: vi.fn(),
  retryWrite: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
};

const BASE = {
  labels: LABELS,
  productName: "Noname",
  pageLinks: PAGE_LINKS,
  profileLinks: PROFILE_LINKS,
  storefrontHref: "/",
  onOpenNavigation: vi.fn(),
  onToggleSidebar: vi.fn(),
  navigationOpen: false,
  menuButtonRef: createRef<HTMLButtonElement>(),
  notifications: NOTIFICATIONS,
  reviewHref: null as string | null,
  needsReviewCount: 0,
  platformConsole: false,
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
    expect(container.textContent).toContain("Toggle navigation");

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

  it("opens the profile menu with identity, My account, Open site and sign out", () => {
    render();
    act(() => buttonByLabel("Account menu").click());
    const menu = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Account menu",
    );
    expect(menu).toBeDefined();
    expect(menu?.textContent).toContain("Ada Lovelace");
    expect(menu?.textContent).toContain("ada@example.com");
    expect(menu?.querySelector('a[href="/admin/settings/account"]')).not.toBeNull();
    expect(menu?.querySelector('a[href="/"]')?.textContent).toContain("Open site");
    expect(menu?.querySelectorAll('a[href="/admin/settings/account"]').length).toBe(1);
    expect(menu?.textContent).not.toContain("Notification settings");

    const signOut = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Sign out",
    );
    act(() => signOut?.click());
    expect(BASE.onSignOut).toHaveBeenCalledTimes(1);
  });

  it("points the inbox footer at the in-admin account page and keeps the profile free of duplicate links", () => {
    render();
    act(() => buttonByLabel("Notifications, 2 unread").click());
    const panel = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Notifications",
    );
    const settings = [...(panel?.querySelectorAll("a") ?? [])].find(
      (anchor) => anchor.textContent?.trim() === "Notification settings",
    );
    expect(settings?.getAttribute("href")).toBe("/admin/settings/account");
    expect(container.querySelector('a[href="/account/notifications"]')).toBeNull();
    expect(panel?.textContent).not.toContain("Open inbox");

    act(() => buttonByLabel("Account menu").click());
    const menu = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Account menu",
    );
    const links = [...(menu?.querySelectorAll('a[href="/admin/settings/account"]') ?? [])];
    expect(links.map((link) => link.textContent?.trim())).toEqual(["My account"]);
    expect(menu?.textContent).not.toContain("Notification settings");
    expect(container.querySelector('a[href="/account/notifications"]')).toBeNull();
  });

  it("shows the Drafts to review entry only for actionable work and opens the projected route", () => {
    render({ reviewHref: "/admin/settings/agents/review", needsReviewCount: 2 });
    const link = container.querySelector('a[href="/admin/settings/agents/review"]');
    expect(link?.textContent).toContain("Drafts to review");
    expect(link?.textContent).toContain("2");
    expect(link?.getAttribute("aria-label")).toBe("Drafts to review, 2 needing attention");
    act(() => (link as HTMLAnchorElement).click());
    expect(navigateApp).toHaveBeenCalledWith("/admin/settings/agents/review");
    // One personal inbox: the notification bell and its unread badge are unchanged.
    expect(buttonByLabel("Notifications, 2 unread")).toBeDefined();
  });

  it("hides the Drafts to review entry at zero or when the manifest omits the review route", () => {
    render({ reviewHref: "/admin/settings/agents/review", needsReviewCount: 0 });
    expect(container.querySelector('a[href="/admin/settings/agents/review"]')).toBeNull();
    render({ reviewHref: null, needsReviewCount: 3 });
    expect(container.querySelector('a[href="/admin/settings/agents/review"]')).toBeNull();
    expect(
      container.querySelector('a[aria-label="Drafts to review, 3 needing attention"]'),
    ).toBeNull();
  });

  it("omits Notification settings and Open site on the platform account but keeps My account and sign-out", () => {
    render({
      pageLinks: PLATFORM_PAGE_LINKS,
      profileLinks: PLATFORM_PROFILE_LINKS,
      platformConsole: true,
    });
    act(() => buttonByLabel("Notifications, 2 unread").click());
    const panel = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Notifications",
    );
    expect(panel?.querySelector('a[href="/admin/platform/account"]')).toBeNull();
    expect(panel?.textContent).not.toContain("Notification settings");

    act(() => buttonByLabel("Account menu").click());
    const menu = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Account menu",
    );
    expect(menu?.querySelector('a[href="/admin/platform/account"]')?.textContent).toContain(
      "My account",
    );
    expect(menu?.textContent).not.toContain("Open site");
    expect(menu?.querySelector('a[href="/"]')).toBeNull();
    expect(menu?.textContent).not.toContain("Notification settings");

    const signOut = [...(menu?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent?.trim() === "Sign out",
    );
    act(() => signOut?.click());
    expect(BASE.onSignOut).toHaveBeenCalledTimes(1);
  });

  it("resolves notification settings by the tenant profile node id, not by the account path", () => {
    // A platform profile link that happens to share the tenant account path is still the platform
    // account node, so it must not be used as the tenant notification-settings destination.
    render({
      pageLinks: PLATFORM_PAGE_LINKS,
      profileLinks: PLATFORM_ACCOUNT_WITH_TENANT_PATH,
      platformConsole: true,
    });
    act(() => buttonByLabel("Notifications, 2 unread").click());
    const panel = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Notifications",
    );
    expect(panel?.querySelector('a[href="/admin/settings/account"]')).toBeNull();
    expect(panel?.textContent).not.toContain("Notification settings");
  });

  it("keeps sign-in in the profile menu for a signed-out visitor", () => {
    render({ signedIn: false });
    act(() => buttonByLabel("Account menu").click());
    const menu = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Account menu",
    );
    expect(menu?.querySelector('a[href="/login"]')?.textContent).toContain("Sign in");
    expect(menu?.textContent).not.toContain("Notification settings");
  });

  it("names load and write failures separately and retries the failed operation", () => {
    const refresh = vi.fn();
    const retryWrite = vi.fn();
    render({
      notifications: {
        ...NOTIFICATIONS,
        unread: 0,
        items: [],
        loadError: true,
        writeError: true,
        refresh,
        retryWrite,
      },
    });
    act(() => buttonByLabel("Notifications").click());
    const panel = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Notifications",
    );
    expect(panel?.textContent).toContain("Notifications could not be loaded.");
    expect(panel?.textContent).toContain("Notifications could not be updated.");
    const retries = [...(panel?.querySelectorAll("button") ?? [])].filter(
      (button) => button.textContent?.trim() === "Retry",
    );
    expect(retries).toHaveLength(2);
    act(() => retries[0]?.click());
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => retries[1]?.click());
    expect(retryWrite).toHaveBeenCalledTimes(1);
  });

  it("returns keyboard focus to the search trigger after Escape closes the palette", async () => {
    render();
    const trigger = buttonByLabel("Search");
    act(() => trigger.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(document.activeElement).toBe(trigger);
  });
});
