import { useActions } from "@json-render/react";
import { storeSlugFromHost } from "@noname/shared";
import { type MouseEvent, type ReactNode, useState } from "react";
import { isLoggedIn } from "../../../auth/session";
import { Button } from "../../../components/ui/button";
import { Separator } from "../../../components/ui/separator";
import type { AdminNavSection as ManifestNavSection } from "../../../platform/admin-manifest";
import { prefetchAdminPanel } from "../../../platform/admin-panel-prefetch";
import { navigateApp } from "../../../platform/app-navigation";
import { isPlatformPath } from "../../../platform-routes";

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
  navigationLabel?: string;
  /** Manifest-derived sidebar sections. There is no static nav prop/fallback. */
  sections: ManifestNavSection[];
  accountSectionLabel?: string;
  storefrontLabel: string;
  storefrontHref: string;
  signOutLabel: string;
  signInLabel: string;
  className?: string;
  /** Called after an in-app link is activated, so a mobile drawer can close. */
  onNavigate?: () => void;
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
  onNavigate,
}: {
  href: string;
  active: boolean;
  children: ReactNode;
  className?: string;
  onPrefetch?: () => void;
  onNavigate?: () => void;
}) {
  const spa = useSpaNav(href);
  return (
    <a
      href={href}
      className={className ?? navLinkClass(active)}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      {...spa}
      onClick={(event) => {
        spa.onClick?.(event);
        onNavigate?.();
      }}
    >
      {children}
    </a>
  );
}

function AdminNavNode({
  item,
  activeNav,
  prefetch,
  onNavigate,
}: {
  item: AdminNavItem;
  activeNav: string;
  prefetch: (href: string) => void;
  onNavigate?: () => void;
}) {
  const href = item.href;
  if (!href) return null;
  return (
    <AdminNavLink
      href={href}
      active={activeNav === item.id}
      onPrefetch={() => prefetch(href)}
      onNavigate={onNavigate}
    >
      {item.label}
    </AdminNavLink>
  );
}

function AdminNavSectionBlock({
  label,
  items,
  activeNav,
  prefetch,
  onNavigate,
}: {
  label?: string;
  items: AdminNavItem[];
  activeNav: string;
  prefetch: (href: string) => void;
  onNavigate?: () => void;
}) {
  const [open, setOpen] = useState(true);
  if (items.length === 0) return null;
  if (!label) {
    return (
      <>
        {items.map((item) => (
          <AdminNavNode
            key={item.id}
            item={item}
            activeNav={activeNav}
            prefetch={prefetch}
            onNavigate={onNavigate}
          />
        ))}
      </>
    );
  }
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
            <AdminNavNode
              key={item.id}
              item={item}
              activeNav={activeNav}
              prefetch={prefetch}
              onNavigate={onNavigate}
            />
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

  return (
    <aside
      className={`flex h-full shrink-0 flex-col overflow-y-auto border-r bg-muted/30 ${props.className ?? "w-56"}`}
    >
      <div className="px-4 py-5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {props.sidebarTitle}
        </p>
        <h1 className="mt-1 text-lg font-semibold">{props.productName}</h1>
      </div>
      <Separator />
      <nav aria-label={props.navigationLabel} className="flex flex-1 flex-col gap-1 p-3">
        {props.sections.map((section, index) => (
          <AdminNavSectionBlock
            key={section.label}
            label={index === 0 ? undefined : section.label}
            items={section.items}
            activeNav={props.activeNav}
            prefetch={prefetch}
            onNavigate={props.onNavigate}
          />
        ))}
        <AdminNavLink
          href={props.storefrontHref}
          active={false}
          className="mt-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-background/60 hover:text-foreground"
          onNavigate={props.onNavigate}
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
