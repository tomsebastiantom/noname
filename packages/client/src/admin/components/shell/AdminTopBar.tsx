import type { AdminComponentProps } from "@noname/catalog";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../../../components/ui/button";
import type { AdminShellNotifications } from "../../../core/hooks/useAdminShellNotifications";
import { ADMIN_PROFILE_ACCOUNT_NODE_ID, type AdminNavLink } from "../../../platform/admin-manifest";
import { navigateApp } from "../../../platform/app-navigation";
import { initialsFromIdentity, initialsTone } from "../account/initials";
import { AdminIcon } from "./AdminIcon";
import { adminNavIcon } from "./admin-nav-icons";

type AdminShellLabels = AdminComponentProps<"AdminShell">;

type AdminTopBarProps = {
  labels: AdminShellLabels;
  productName: string;
  /** Flattened sidebar menu links: command-palette page results. */
  pageLinks: AdminNavLink[];
  /** Resolved `admin.profile` links rendered after the identity block. */
  profileLinks: AdminNavLink[];
  storefrontHref: string;
  onOpenNavigation: () => void;
  onToggleSidebar: () => void;
  navigationOpen: boolean;
  menuButtonRef: RefObject<HTMLButtonElement | null>;
  notifications: AdminShellNotifications;
  /** Projected review-queue route; null hides the entry (route not in the caller's manifest). */
  reviewHref: string | null;
  /** Actionable review requests; the entry renders only when positive. */
  needsReviewCount: number;
  platformConsole: boolean;
  profile: {
    displayName: string | null;
    email: string | null;
    role: string | null;
  };
  signedIn: boolean;
  onSignOut: () => void;
};

type SearchResult = {
  key: string;
  label: string;
  detail?: string;
  icon?: string | null;
  run: () => void;
};

function replaceCount(template: string, count: number): string {
  return template.replace("{count}", String(count));
}

function AdminTopBarChevron({ open }: Readonly<{ open: boolean }>) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex transition-transform ${open ? "rotate-180" : ""}`}
    >
      <AdminIcon name="chevron-down" className="h-3.5 w-3.5" />
    </span>
  );
}

export function AdminTopBar({
  labels,
  productName,
  pageLinks,
  profileLinks,
  storefrontHref,
  onOpenNavigation,
  onToggleSidebar,
  navigationOpen,
  menuButtonRef,
  notifications,
  reviewHref,
  needsReviewCount,
  platformConsole,
  profile,
  signedIn,
  onSignOut,
}: AdminTopBarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchPanelRef = useRef<HTMLDivElement>(null);
  const notificationsTriggerRef = useRef<HTMLButtonElement>(null);
  const profileTriggerRef = useRef<HTMLButtonElement>(null);
  const notificationsRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const notificationsLabel =
    notifications.unread > 0
      ? replaceCount(labels.notificationsUnreadAriaLabel, notifications.unread)
      : labels.notificationsLabel;

  // Personal notification preferences live in the tenant admin My account page, identified by its
  // stable profile menu node id. The platform account node is `platform.account`, so a platform
  // manifest gets no tenant settings link regardless of its path.
  const notificationSettings = signedIn
    ? (profileLinks.find((link) => link.id === ADMIN_PROFILE_ACCOUNT_NODE_ID) ?? null)
    : null;
  const displayName =
    profile.displayName?.trim() || profile.email?.trim() || labels.profileNameFallbackLabel;
  const avatarSeed = profile.email ?? profile.displayName ?? labels.profileNameFallbackLabel;

  const pageResults = useMemo<SearchResult[]>(
    () =>
      pageLinks.map((item) => ({
        key: `route:${item.id}`,
        label: item.label,
        detail: item.sectionLabel,
        icon: adminNavIcon(item.icon),
        run: () => {
          setSearchOpen(false);
          navigateApp(item.href);
        },
      })),
    [pageLinks],
  );

  const actionResults = useMemo<SearchResult[]>(() => {
    const actions: SearchResult[] = [
      {
        key: "action:notifications",
        label: labels.searchOpenNotificationsLabel,
        icon: "bell",
        run: () => {
          setSearchOpen(false);
          setNotificationsOpen(true);
          requestAnimationFrame(() => notificationsTriggerRef.current?.focus());
        },
      },
      {
        key: "action:sidebar",
        label: labels.searchToggleNavigationLabel,
        icon: "chevrons-left",
        run: () => {
          setSearchOpen(false);
          const desktop =
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(min-width: 1024px)").matches;
          if (desktop) {
            onToggleSidebar();
            requestAnimationFrame(() => searchTriggerRef.current?.focus());
          } else {
            onOpenNavigation();
          }
        },
      },
    ];
    if (signedIn) {
      actions.push({
        key: "action:signout",
        label: labels.signOut,
        icon: "logout",
        run: () => {
          setSearchOpen(false);
          onSignOut();
        },
      });
    }
    return actions;
  }, [labels, onOpenNavigation, onSignOut, onToggleSidebar, signedIn]);

  const normalizedQuery = query.trim().toLowerCase();
  const matchingPages = normalizedQuery
    ? pageResults.filter((result) =>
        `${result.label} ${result.detail ?? ""}`.toLowerCase().includes(normalizedQuery),
      )
    : pageResults;
  const matchingActions = normalizedQuery
    ? actionResults.filter((result) => result.label.toLowerCase().includes(normalizedQuery))
    : actionResults;
  const results = [...matchingPages, ...matchingActions];
  const currentIndex = results.length === 0 ? 0 : Math.min(activeIndex, results.length - 1);

  useEffect(() => {
    if (!searchOpen || results.length === 0) return;
    document
      .getElementById(`${listId}-option-${currentIndex}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [currentIndex, listId, results.length, searchOpen]);

  const closeSearch = useCallback((returnFocus = false) => {
    setSearchOpen(false);
    if (returnFocus) {
      requestAnimationFrame(() => searchTriggerRef.current?.focus());
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (navigationOpen) return;
        event.preventDefault();
        setSearchOpen(true);
        setNotificationsOpen(false);
        setProfileOpen(false);
        return;
      }
      if (event.key !== "Escape") return;
      if (searchOpen) {
        event.preventDefault();
        closeSearch(true);
      } else if (notificationsOpen) {
        event.preventDefault();
        setNotificationsOpen(false);
        notificationsTriggerRef.current?.focus();
      } else if (profileOpen) {
        event.preventDefault();
        setProfileOpen(false);
        profileTriggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [searchOpen, notificationsOpen, profileOpen, navigationOpen, closeSearch]);

  useEffect(() => {
    if (!searchOpen) return;
    setQuery("");
    setActiveIndex(0);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    const panel = searchPanelRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !panel) return;
      const focusable = [
        ...panel.querySelectorAll<HTMLElement>(
          'button, input, [href], [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((element) => !element.hasAttribute("disabled"));
      if (focusable.length === 0) return;
      const first = focusable[0] as HTMLElement;
      const last = focusable[focusable.length - 1] as HTMLElement;
      const active = document.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [searchOpen]);

  useEffect(() => {
    if (!notificationsOpen && !profileOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (notificationsRef.current?.contains(target) || profileRef.current?.contains(target)) {
        return;
      }
      setNotificationsOpen(false);
      setProfileOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [notificationsOpen, profileOpen]);

  const openSearch = () => {
    setNotificationsOpen(false);
    setProfileOpen(false);
    setSearchOpen(true);
  };

  const selectResult = () => {
    const result = results[currentIndex];
    if (!result) return;
    result.run();
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (results.length === 0 ? 0 : (index + 1) % results.length));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) =>
        results.length === 0 ? 0 : (index - 1 + results.length) % results.length,
      );
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      selectResult();
    }
  };

  return (
    <header className="relative z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3 sm:px-6">
      <Button
        ref={menuButtonRef}
        type="button"
        variant="ghost"
        size="sm"
        className="h-9 w-9 p-0 lg:hidden"
        aria-haspopup="dialog"
        aria-expanded={navigationOpen}
        aria-label={labels.openNavigationLabel}
        onClick={onOpenNavigation}
      >
        <AdminIcon name="menu" />
      </Button>
      <span className="truncate text-sm font-semibold sm:inline lg:hidden">{productName}</span>
      <button
        ref={searchTriggerRef}
        type="button"
        className="inline-flex h-9 items-center gap-2 rounded-md border border-input bg-background px-2 text-sm text-muted-foreground hover:bg-muted/50 sm:min-w-56 sm:px-3"
        aria-label={labels.searchLabel}
        aria-haspopup="dialog"
        aria-expanded={searchOpen}
        onClick={openSearch}
      >
        <AdminIcon name="search" />
        <span className="hidden sm:inline">{labels.searchLabel}</span>
      </button>
      <div className="ml-auto flex items-center gap-1">
        {reviewHref && needsReviewCount > 0 ? (
          <a
            href={reviewHref}
            aria-label={labels.workQueueCountAriaLabel
              .replace("{label}", labels.needsReviewLabel)
              .replace("{count}", String(needsReviewCount))}
            className="relative inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            onClick={(event) => {
              event.preventDefault();
              navigateApp(reviewHref);
            }}
          >
            <AdminIcon name="agent" className="h-[18px] w-[18px]" />
            <span className="hidden sm:inline">{labels.needsReviewLabel}</span>
            <span
              aria-hidden="true"
              className="flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground"
            >
              {needsReviewCount}
            </span>
          </a>
        ) : null}
        <div ref={notificationsRef} className="relative">
          <button
            ref={notificationsTriggerRef}
            type="button"
            className="relative inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            aria-label={notificationsLabel}
            aria-haspopup="dialog"
            aria-expanded={notificationsOpen}
            onClick={() => {
              setProfileOpen(false);
              setNotificationsOpen((open) => !open);
            }}
          >
            <AdminIcon name="bell" className="h-[18px] w-[18px]" />
            {notifications.unread > 0 ? (
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-4 text-destructive-foreground"
              >
                {notifications.unread}
              </span>
            ) : null}
          </button>
          {notificationsOpen ? (
            <div
              role="dialog"
              aria-label={labels.notificationsLabel}
              className="absolute right-0 z-40 mt-2 w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-lg border bg-background shadow-xl"
            >
              <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
                <p className="text-sm font-semibold">{labels.notificationsLabel}</p>
                {notifications.unread > 0 ? (
                  <button
                    type="button"
                    className="text-xs font-medium text-primary hover:underline"
                    onClick={() => notifications.markAllRead()}
                  >
                    {labels.notificationsMarkAllReadLabel}
                  </button>
                ) : null}
              </div>
              <div className="max-h-[60vh] overflow-y-auto">
                {notifications.loadError ? (
                  <div className="flex flex-col items-start gap-2 border-b px-3 py-3 text-sm text-destructive">
                    <span>{labels.notificationsErrorLabel}</span>
                    <button
                      type="button"
                      className="text-xs font-medium underline"
                      onClick={() => notifications.refresh()}
                    >
                      {labels.notificationsRetryLabel}
                    </button>
                  </div>
                ) : null}
                {notifications.writeError ? (
                  <div className="flex flex-col items-start gap-2 border-b px-3 py-3 text-sm text-destructive">
                    <span>{labels.notificationsWriteErrorLabel}</span>
                    <button
                      type="button"
                      className="text-xs font-medium underline"
                      onClick={() => notifications.retryWrite()}
                    >
                      {labels.notificationsRetryLabel}
                    </button>
                  </div>
                ) : null}
                {notifications.loading && notifications.items.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-muted-foreground">
                    {labels.notificationsLoadingLabel}
                  </p>
                ) : null}
                {!notifications.loading &&
                !notifications.loadError &&
                notifications.items.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-muted-foreground">
                    {labels.notificationsEmptyLabel}
                  </p>
                ) : null}
                {notifications.items.length > 0 ? (
                  <ul className="divide-y">
                    {notifications.items.map((item) => {
                      const read = item.readAt !== null;
                      const content = (
                        <span className="flex items-start gap-2">
                          <span
                            aria-hidden="true"
                            className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                              read ? "bg-transparent" : "bg-primary"
                            }`}
                          />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{item.title}</span>
                            <span className="mt-0.5 block line-clamp-2 text-xs text-muted-foreground">
                              {item.body}
                            </span>
                            <span className="mt-1 block text-[11px] text-muted-foreground">
                              {new Date(item.createdAt).toLocaleString()}
                            </span>
                            {read ? null : (
                              <span className="sr-only">{labels.notificationsMarkReadLabel}</span>
                            )}
                          </span>
                        </span>
                      );
                      return (
                        <li key={item.id}>
                          {read ? (
                            <div className="w-full px-3 py-2.5 text-left">{content}</div>
                          ) : (
                            <button
                              type="button"
                              className="w-full px-3 py-2.5 text-left hover:bg-muted/40"
                              onClick={() => notifications.markRead(item.id)}
                            >
                              {content}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>
              <div className="border-t px-3 py-2">
                {notificationSettings ? (
                  <a
                    href={notificationSettings.href}
                    className="text-xs font-medium text-primary hover:underline"
                    onClick={(event) => {
                      event.preventDefault();
                      setNotificationsOpen(false);
                      navigateApp(notificationSettings.href);
                    }}
                  >
                    {labels.notificationsSettingsLabel}
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
        <div ref={profileRef} className="relative">
          <button
            ref={profileTriggerRef}
            type="button"
            className="inline-flex h-9 items-center gap-1 rounded-full px-1 hover:bg-muted/50"
            aria-label={labels.profileMenuLabel}
            aria-haspopup="dialog"
            aria-expanded={profileOpen}
            onClick={() => {
              setNotificationsOpen(false);
              setProfileOpen((open) => !open);
            }}
          >
            <span
              aria-hidden="true"
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${initialsTone(avatarSeed)}`}
            >
              {initialsFromIdentity({ displayName: profile.displayName, email: profile.email })}
            </span>
            <AdminTopBarChevron open={profileOpen} />
          </button>
          {profileOpen ? (
            <div
              role="dialog"
              aria-label={labels.profileMenuLabel}
              className="absolute right-0 z-40 mt-2 w-64 overflow-hidden rounded-lg border bg-background shadow-xl"
            >
              <div className="border-b px-3 py-3">
                <p className="truncate text-sm font-semibold">{displayName}</p>
                {profile.email ? (
                  <p className="truncate text-xs text-muted-foreground">{profile.email}</p>
                ) : null}
                {profile.role ? (
                  <p className="mt-1 text-xs text-muted-foreground">{profile.role}</p>
                ) : null}
              </div>
              <div className="p-1">
                {profileLinks.map((link) => (
                  <a
                    key={link.id}
                    href={link.href}
                    className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted/50"
                    onClick={(event) => {
                      event.preventDefault();
                      setProfileOpen(false);
                      navigateApp(link.href);
                    }}
                  >
                    <AdminIcon name={adminNavIcon(link.icon)} />
                    {link.label}
                  </a>
                ))}
                {platformConsole ? null : (
                  <a
                    href={storefrontHref}
                    className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted/50"
                    onClick={() => setProfileOpen(false)}
                  >
                    <AdminIcon name="external" />
                    {labels.storefront}
                  </a>
                )}
                {signedIn ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted/50"
                    onClick={() => {
                      setProfileOpen(false);
                      onSignOut();
                    }}
                  >
                    <AdminIcon name="logout" />
                    {labels.signOut}
                  </button>
                ) : (
                  <a
                    href="/login"
                    className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted/50"
                  >
                    <AdminIcon name="account" />
                    {labels.signIn}
                  </a>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {searchOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={labels.searchDialogLabel}
          className="fixed inset-0 z-[70] flex items-start justify-center bg-black/40 p-4 pt-[12vh]"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeSearch();
          }}
        >
          <div
            ref={searchPanelRef}
            className="w-full max-w-lg overflow-hidden rounded-lg border bg-background shadow-xl"
          >
            <div className="flex items-center gap-2 border-b px-3">
              <AdminIcon name="search" className="h-[18px] w-[18px] text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="search"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="true"
                value={query}
                spellCheck={false}
                autoComplete="off"
                className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none"
                placeholder={labels.searchPlaceholder}
                aria-label={labels.searchDialogLabel}
                aria-controls={listId}
                aria-activedescendant={
                  results.length > 0 ? `${listId}-option-${currentIndex}` : undefined
                }
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={onSearchKeyDown}
              />
              <button
                type="button"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/50"
                aria-label={labels.searchCloseLabel}
                onClick={() => closeSearch(true)}
              >
                <AdminIcon name="x" />
              </button>
            </div>
            <div id={listId} role="listbox" className="max-h-[60vh] overflow-y-auto p-1">
              {matchingPages.length > 0 ? (
                <fieldset className="m-0 min-w-0 border-0 p-0" aria-label={labels.searchPagesLabel}>
                  <p
                    aria-hidden="true"
                    className="px-2 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {labels.searchPagesLabel}
                  </p>
                  {matchingPages.map((result) => {
                    const index = results.indexOf(result);
                    return (
                      <button
                        key={result.key}
                        id={`${listId}-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={index === currentIndex}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm ${
                          index === currentIndex ? "bg-muted" : "hover:bg-muted/50"
                        }`}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => {
                          setActiveIndex(index);
                          result.run();
                        }}
                      >
                        <AdminIcon
                          name={result.icon}
                          className="h-4 w-4 shrink-0 text-muted-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate">{result.label}</span>
                        {result.detail ? (
                          <span className="max-w-[40%] truncate text-xs text-muted-foreground">
                            {result.detail}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </fieldset>
              ) : null}
              {matchingActions.length > 0 ? (
                <fieldset
                  className="m-0 min-w-0 border-0 p-0"
                  aria-label={labels.searchActionsLabel}
                >
                  <p
                    aria-hidden="true"
                    className="px-2 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {labels.searchActionsLabel}
                  </p>
                  {matchingActions.map((result) => {
                    const index = results.indexOf(result);
                    return (
                      <button
                        key={result.key}
                        id={`${listId}-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={index === currentIndex}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm ${
                          index === currentIndex ? "bg-muted" : "hover:bg-muted/50"
                        }`}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => {
                          setActiveIndex(index);
                          result.run();
                        }}
                      >
                        <AdminIcon
                          name={result.icon}
                          className="h-4 w-4 shrink-0 text-muted-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate">{result.label}</span>
                      </button>
                    );
                  })}
                </fieldset>
              ) : null}
              {results.length === 0 ? (
                <p className="px-3 py-6 text-sm text-muted-foreground">
                  {labels.searchNoResultsLabel}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </header>
  );
}
