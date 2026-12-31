// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminPageActions, AdminPageToolbar } from "../shared/AdminPageSlots";
import { AdminShell } from "./AdminShell";

const workQueue = vi.hoisted(() => ({
  links: [] as unknown,
  refreshKey: "",
  reviewHref: null as string | null,
  reviewCount: 0,
  sharedReviewCounts: undefined as
    | {
        needsMyReview: number;
        waitingOnSomeoneElse: number;
        readyToApply: number;
        actionable: number;
      }
    | undefined,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: vi.fn(async () => undefined) }),
  useStateValue: () => workQueue.sharedReviewCounts,
}));
vi.mock("../../../auth/admin-access", () => ({
  useAdminSession: () => ({
    loading: false,
    session: {
      userId: "user-1",
      requireMfaForAdmin: false,
      mfaEnrolled: true,
      roles: [],
      permissions: [],
      teamRole: "admin",
      email: "admin@example.com",
      displayName: "Ada Lovelace",
      avatarVisibility: "team",
    },
    retry: vi.fn(),
  }),
}));
vi.mock("../../../core/hooks/useAdminShellNotifications", () => ({
  useAdminShellNotifications: () => ({
    unread: 0,
    items: [],
    loading: false,
    loadError: false,
    writeError: false,
    refresh: vi.fn(),
    retryWrite: vi.fn(),
    markRead: vi.fn(),
    markAllRead: vi.fn(),
  }),
}));
vi.mock("../../../core/hooks/useAdminWorkQueueCounts", () => ({
  useAdminWorkQueueCounts: (
    links: unknown,
    refreshKey: string,
    reviewHref: string | null,
    sharedReviewCount?: number,
  ) => {
    workQueue.links = links;
    workQueue.refreshKey = refreshKey;
    workQueue.reviewHref = reviewHref;
    const reviewCount = sharedReviewCount ?? workQueue.reviewCount;
    return {
      badges:
        sharedReviewCount !== undefined && sharedReviewCount > 0
          ? { "/admin/settings/agents": sharedReviewCount }
          : {},
      reviewCount,
    };
  },
}));

const PROPS = {
  activeNav: "route-home",
  navigation: {
    sidebar: [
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
            icon: null,
            routeId: "route-home",
          },
        ],
      },
    ],
    profile: [
      {
        kind: "link",
        id: "account",
        label: "My account",
        href: "/admin/settings/account",
        icon: "account",
        routeId: "route-account",
      },
    ],
  },
  platformConsole: false,
  storefrontHref: "/",
  title: "Access",
  description: "Manage access",
  sidebarTitle: "Admin",
  productName: "Noname",
  navigationLabel: "Admin navigation",
  openNavigationLabel: "Open navigation",
  closeNavigationLabel: "Close navigation",
  collapseNavigationLabel: "Collapse navigation",
  expandNavigationLabel: "Expand navigation",
  skipToContentLabel: "Skip to content",
  searchLabel: "Search",
  searchPlaceholder: "Search pages and actions…",
  searchDialogLabel: "Search pages and actions",
  searchCloseLabel: "Close search",
  searchNoResultsLabel: "No matching pages or actions.",
  searchPagesLabel: "Go to",
  searchActionsLabel: "Actions",
  notificationsLabel: "Notifications",
  notificationsUnreadAriaLabel: "Notifications, {count} unread",
  notificationsLoadingLabel: "Loading notifications…",
  notificationsEmptyLabel: "No notifications yet.",
  notificationsErrorLabel: "Notifications could not be loaded.",
  notificationsWriteErrorLabel: "Notifications could not be updated.",
  notificationsRetryLabel: "Retry",
  notificationsMarkAllReadLabel: "Mark all read",
  notificationsMarkReadLabel: "Mark as read",
  notificationsSettingsLabel: "Notification settings",
  searchOpenNotificationsLabel: "Open notifications",
  searchToggleNavigationLabel: "Toggle navigation",
  profileMenuLabel: "Account menu",
  profileNameFallbackLabel: "Account",
  workQueueCountAriaLabel: "{label}, {count} needing attention",
  settingsSectionLabel: "",
  observabilitySectionLabel: "",
  accountSectionLabel: "",
  accountSecurity: "",
  storefront: "Open site ↗",
  signOut: "Sign out",
  needsReviewLabel: "Drafts to review",
  signIn: "Sign in",
} as never;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-access-token-csrf; Path=/; Secure";
  localStorage.clear();
  workQueue.reviewCount = 0;
  workQueue.reviewHref = null;
  workQueue.sharedReviewCounts = undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  localStorage.clear();
});

function menuButton(): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.getAttribute("aria-label") === "Open navigation",
  );
  if (!button) throw new Error("the mobile menu button is missing");
  return button as HTMLButtonElement;
}

describe("AdminShell responsive navigation", () => {
  it("renders the shell top bar and keeps the page title in the page header", () => {
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    const topBar = container.querySelector("header");
    expect(topBar?.querySelector('button[aria-label="Search"]')).not.toBeNull();
    expect(topBar?.querySelector('button[aria-label="Notifications"]')).not.toBeNull();
    expect(topBar?.querySelector('button[aria-label="Account menu"]')).not.toBeNull();
    expect(topBar?.textContent).not.toContain("Access");
    expect(container.querySelector("h2")?.textContent).toBe("Access");
  });

  it("keeps the sidebar navigation-only and exposes the account route only in the profile menu", () => {
    const props = {
      ...(PROPS as unknown as Record<string, unknown>),
      navigation: {
        sidebar: [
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
                icon: null,
                routeId: "route-home",
              },
            ],
          },
        ],
        profile: [
          {
            kind: "link",
            id: "account",
            label: "My account",
            href: "/admin/settings/account",
            icon: "account",
            routeId: "route-account",
          },
        ],
      },
    } as never;
    act(() => {
      root.render(
        <AdminShell props={props} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    const sidebar = container.querySelector("aside");
    expect(sidebar?.querySelector('a[href="/"]')).toBeNull();
    expect(sidebar?.querySelector('a[href="/login"]')).toBeNull();
    expect(sidebar?.textContent).not.toContain("Sign out");
    expect(sidebar?.querySelector('a[href="/admin/settings/account"]')).toBeNull();
    expect(sidebar?.textContent).not.toContain("My account");

    const menuButton = [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Account menu",
    );
    act(() => menuButton?.click());
    const menu = [...container.querySelectorAll('[role="dialog"]')].find(
      (dialog) => dialog.getAttribute("aria-label") === "Account menu",
    );
    expect(menu?.querySelector('a[href="/"]')?.textContent).toContain("Open site");
    const signOut = [...(menu?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent?.trim() === "Sign out",
    );
    expect(signOut).toBeDefined();
    expect(menu?.querySelectorAll('a[href="/admin/settings/account"]').length).toBe(1);
    expect(menu?.textContent).not.toContain("Notification settings");
  });

  it("persists the collapsed desktop navigation rail across a remount", () => {
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    const collapse = [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Collapse navigation",
    );
    act(() => collapse?.click());
    expect(localStorage.getItem("noname:admin-shell:sidebar-collapsed")).toBe("true");
    expect(
      [...container.querySelectorAll("button")].some(
        (button) => button.getAttribute("aria-label") === "Expand navigation",
      ),
    ).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    expect(
      [...container.querySelectorAll("button")].some(
        (button) => button.getAttribute("aria-label") === "Expand navigation",
      ),
    ).toBe(true);
  });

  it("shares a closed section from desktop navigation with the mobile drawer", () => {
    const props = {
      ...(PROPS as unknown as Record<string, unknown>),
      navigation: {
        sidebar: [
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
                icon: null,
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
                id: "account",
                label: "My account",
                href: "/admin/settings/account",
                icon: null,
                routeId: "route-account",
              },
            ],
          },
        ],
        profile: [],
      },
    } as never;
    act(() => {
      root.render(
        <AdminShell props={props} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    const settings = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    act(() => settings?.click());
    act(() => menuButton().click());
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('a[href="/admin/settings/account"]')).toBeNull();
    const drawerSettings = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent?.trim() === "Settings",
    );
    expect(drawerSettings?.getAttribute("aria-expanded")).toBe("false");
  });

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

  it("hands the flattened sidebar links and active route id to work-queue badge matching", () => {
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    expect(workQueue.refreshKey).toBe("route-home");
    expect(workQueue.links).toEqual([
      {
        kind: "link",
        id: "home",
        label: "Overview",
        href: "/admin",
        icon: null,
        routeId: "route-home",
      },
    ]);
  });

  it("gives the mobile navigation drawer an opaque surface so page content cannot show through", () => {
    act(() => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    act(() => menuButton().click());
    // AdminNav is a translucent docked tint; a floating drawer needs its own opaque surface
    // underneath it or the page and backdrop bleed through behind the navigation links.
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.classList.contains("bg-background")).toBe(true);
    expect(dialog?.querySelector("aside")).not.toBeNull();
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

  it("passes the projected review route to the work-queue hook and renders the top-bar entry", () => {
    workQueue.reviewCount = 2;
    const props = {
      ...(PROPS as unknown as Record<string, unknown>),
      reviewHref: "/admin/settings/agents/review",
    };
    act(() => {
      root.render(
        <AdminShell props={props as never} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    expect(workQueue.reviewHref).toBe("/admin/settings/agents/review");
    const entry = container.querySelector('header a[href="/admin/settings/agents/review"]');
    expect(entry?.textContent).toContain("Drafts to review");
    expect(entry?.textContent).toContain("2");
  });

  it("hides the top-bar entry when the shared queue count clears, without focus or a route change", () => {
    workQueue.sharedReviewCounts = {
      needsMyReview: 1,
      waitingOnSomeoneElse: 0,
      readyToApply: 1,
      actionable: 2,
    };
    const props = {
      ...(PROPS as unknown as Record<string, unknown>),
      reviewHref: "/admin/settings/agents/review",
    };
    act(() => {
      root.render(
        <AdminShell props={props as never} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    expect(
      container.querySelector('header a[href="/admin/settings/agents/review"]'),
    ).not.toBeNull();

    // The queue action refreshes ADMIN_STATE.agentReview.counts and the shell subscribes to it.
    workQueue.sharedReviewCounts = {
      needsMyReview: 0,
      waitingOnSomeoneElse: 0,
      readyToApply: 0,
      actionable: 0,
    };
    act(() => {
      root.render(
        <AdminShell props={props as never} emit={() => {}}>
          <p>Content</p>
        </AdminShell>,
      );
    });
    expect(container.querySelector('header a[href="/admin/settings/agents/review"]')).toBeNull();
  });
});

describe("AdminShell page frame", () => {
  it("owns one full-width frame and portals page actions and toolbar into it", async () => {
    await act(async () => {
      root.render(
        <AdminShell props={PROPS} emit={() => {}}>
          <AdminPageActions>
            <button type="button">New route</button>
          </AdminPageActions>
          <AdminPageToolbar>
            <input aria-label="Search routes" />
          </AdminPageToolbar>
          <p>Page body</p>
        </AdminShell>,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const frame = container.querySelector('[data-admin-page-frame="full"]');
    expect(frame).not.toBeNull();
    expect(frame?.className).toContain("w-full");
    expect(frame?.className).not.toMatch(/max-w-/);
    expect(frame?.querySelector("header [data-admin-page-actions] button")?.textContent).toBe(
      "New route",
    );
    expect(
      frame?.querySelector('[data-admin-page-toolbar] input[aria-label="Search routes"]'),
    ).not.toBeNull();
    expect(frame?.querySelector("header [data-admin-page-actions]")?.textContent).toContain(
      "New route",
    );
    expect(frame?.textContent).toContain("Page body");
  });

  it("uses the same page-action frame for the platform console", async () => {
    await act(async () => {
      root.render(
        <AdminShell
          props={{ ...(PROPS as object), platformConsole: true } as never}
          emit={() => {}}
        >
          <AdminPageActions>
            <button type="button">New platform route</button>
          </AdminPageActions>
          <p>Platform page body</p>
        </AdminShell>,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      container.querySelector(
        '[data-admin-page-frame="full"] header [data-admin-page-actions] button',
      )?.textContent,
    ).toBe("New platform route");
    expect(container.querySelector('[data-admin-page-frame="full"]')?.textContent).toContain(
      "Platform page body",
    );
  });
});
