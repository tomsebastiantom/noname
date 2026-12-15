import { useActions } from "@json-render/react";
import { storeSlugFromHost } from "@noname/shared";
import { type MouseEvent, type ReactNode, useState } from "react";
import { isLoggedIn } from "../../../auth/session";
import { Button } from "../../../components/ui/button";
import { Separator } from "../../../components/ui/separator";
import { prefetchAdminPanel } from "../../../platform/admin-panel-prefetch";
import { navigateApp } from "../../../platform/app-navigation";
import { isPlatformPath } from "../../../platform-routes";
import { type NavSourceItem, resolveNavItems } from "./nav-utils";

export type AdminNavItem = {
  id: string;
  label: string;
  href?: string;
  defaultExpanded?: boolean;
  children?: AdminNavItem[];
};

export type AdminNavProps = {
  activeNav: string;
  sidebarTitle: string;
  productName: string;
  navItems: AdminNavItem[];
  settingsSectionLabel: string;
  settingsItems: AdminNavItem[];
  observabilitySectionLabel?: string;
  observabilityItems?: AdminNavItem[];
  accountSectionLabel?: string;
  /**
   * Account-section items, **already filtered by the server projection**: they are nav entries like any other. The old
   * single raw href prop no rule ever saw was retired (H2).
   */
  accountItems?: NavSourceItem[];
  /** Optional label map for the account section; `accountSecurityLabel` is the `account_security` entry's label. */
  account?: Record<string, string>;
  accountSecurityLabel: string;
  storefrontLabel: string;
  storefrontHref: string;
  signOutLabel: string;
  signInLabel: string;
};

function navLinkClass(active: boolean): string {
  return active
    ? "rounded-md bg-background px-3 py-2 text-sm font-medium shadow-sm"
    : "rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-background/60 hover:text-foreground";
}

/** In-app platform routes use history.pushState; storefront/login use full navigation. */
function useSpaNav(href: string): { onClick?: (e: MouseEvent) => void } {
  const spa =
    href.startsWith("/") &&
    !href.startsWith("//") &&
    isPlatformPath(href) &&
    !href.startsWith("/login") &&
    !href.startsWith("/auth/");
  if (!spa) return {};
  return {
    onClick: (e: MouseEvent) => {
      e.preventDefault();
      navigateApp(href);
    },
  };
}

function AdminNavLink({
  href,
  active,
  children,
  className,
  onPrefetch,
}: {
  href: string;
  active: boolean;
  children: ReactNode;
  className?: string;
  onPrefetch?: () => void;
}) {
  return (
    <a
      href={href}
      className={className ?? navLinkClass(active)}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      {...useSpaNav(href)}
    >
      {children}
    </a>
  );
}

function hasActiveItem(items: readonly AdminNavItem[], activeNav: string): boolean {
  return items.some(
    (item) => item.id === activeNav || hasActiveItem(item.children ?? [], activeNav),
  );
}

function AdminNavGroup({
  item,
  activeNav,
  prefetch,
}: {
  item: AdminNavItem;
  activeNav: string;
  prefetch: (href: string) => void;
}) {
  const [open, setOpen] = useState(item.defaultExpanded ?? true);
  const active = hasActiveItem(item.children ?? [], activeNav);
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={`${navLinkClass(active)} flex w-full items-center justify-between text-left`}
      >
        <span>{item.label}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path d="M7 5l6 5-6 5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && item.children && item.children.length > 0 ? (
        <div className="ml-2 flex flex-col gap-1 border-l pl-2">
          {item.children.map((child) => (
            <AdminNavNode key={child.id} item={child} activeNav={activeNav} prefetch={prefetch} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function AdminNavNode({
  item,
  activeNav,
  prefetch,
}: {
  item: AdminNavItem;
  activeNav: string;
  prefetch: (href: string) => void;
}) {
  if (item.children && item.children.length > 0) {
    return <AdminNavGroup item={item} activeNav={activeNav} prefetch={prefetch} />;
  }
  const href = item.href;
  if (!href) return null;
  return (
    <AdminNavLink href={href} active={activeNav === item.id} onPrefetch={() => prefetch(href)}>
      {item.label}
    </AdminNavLink>
  );
}

function AdminNavSection({
  label,
  items,
  activeNav,
  prefetch,
}: {
  label?: string;
  items: AdminNavItem[];
  activeNav: string;
  prefetch: (href: string) => void;
}) {
  const [open, setOpen] = useState(true);
  if (!label || items.length === 0) return null;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="mb-1 mt-4 flex w-full items-center justify-between px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground"
      >
        <span>{label}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path d="M7 5l6 5-6 5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open
        ? items.map((item) => (
            <AdminNavNode key={item.id} item={item} activeNav={activeNav} prefetch={prefetch} />
          ))
        : null}
    </>
  );
}

export function AdminNav(props: AdminNavProps) {
  const { execute } = useActions();
  const loggedIn = isLoggedIn();
  const storeSlug = storeSlugFromHost(globalThis.location.hostname);

  const prefetch = (href: string) => {
    if (!storeSlug || !loggedIn) return;
    prefetchAdminPanel(storeSlug, href);
  };

  // Items arrive already filtered: the server projects the shell per permission (RFC 2026-11-16). That applies to the
  // account section too — its items are `accountItems` from the projection, never a raw href.
  const navItems = props.navItems;
  const observabilityItems = props.observabilityItems ?? [];
  const observabilityIds = new Set(observabilityItems.map((item) => item.id));
  const settingsItems = props.settingsItems.filter((item) => !observabilityIds.has(item.id));
  const accountItems = resolveNavItems(props.accountItems ?? [], {
    ...(props.accountSecurityLabel ? { account_security: props.accountSecurityLabel } : {}),
    ...(props.account ?? {}),
  });

  return (
    <aside className="flex h-full w-56 shrink-0 flex-col overflow-y-auto border-r bg-muted/30">
      <div className="px-4 py-5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {props.sidebarTitle}
        </p>
        <h1 className="mt-1 text-lg font-semibold">{props.productName}</h1>
      </div>
      <Separator />
      <nav className="flex flex-1 flex-col gap-1 p-3">
        {navItems.map((item) => (
          <AdminNavNode key={item.id} item={item} activeNav={props.activeNav} prefetch={prefetch} />
        ))}

        <AdminNavSection
          label={props.settingsSectionLabel}
          items={settingsItems}
          activeNav={props.activeNav}
          prefetch={prefetch}
        />
        <AdminNavSection
          label={props.observabilitySectionLabel}
          items={observabilityItems}
          activeNav={props.activeNav}
          prefetch={prefetch}
        />
        <AdminNavSection
          label={props.accountSectionLabel}
          items={accountItems}
          activeNav={props.activeNav}
          prefetch={prefetch}
        />
        <AdminNavLink
          href={props.storefrontHref}
          active={false}
          className="mt-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-background/60 hover:text-foreground"
        >
          {props.storefrontLabel}
        </AdminNavLink>
      </nav>
      <Separator />
      <div className="p-3">
        {loggedIn ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => void execute({ action: "logout" })}
          >
            {props.signOutLabel}
          </Button>
        ) : (
          <a
            href="/login"
            className="block rounded-md px-3 py-2 text-sm font-medium text-primary hover:underline"
          >
            {props.signInLabel}
          </a>
        )}
      </div>
    </aside>
  );
}
