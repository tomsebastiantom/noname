import { storeSlugFromHost } from "@noname/shared";
import { type MouseEvent, useState } from "react";
import { hasSessionHint } from "../../../auth/session";
import { Separator } from "../../../components/ui/separator";
import type { AdminNavGroup, AdminNavLink, AdminNavNode } from "../../../platform/admin-manifest";
import { prefetchAdminPanel } from "../../../platform/admin-panel-prefetch";
import { navigateApp } from "../../../platform/app-navigation";
import { isPlatformPath } from "../../../platform-routes";
import { AdminIcon } from "./AdminIcon";
import { adminNavIcon } from "./admin-nav-icons";
import { readClosedSections, writeClosedSections } from "./admin-shell-storage";

/**
 * Legacy static shell nav item shape consumed by `nav-utils`. Manifest navigation renders
 * `AdminNavNode` trees; the inert static shell spec props are outside this RFC's scope.
 */
export type AdminNavItem = {
  id: string;
  label: string;
  href?: string;
  icon?: string | null;
  defaultExpanded?: boolean;
  children?: AdminNavItem[];
};

export type AdminNavProps = {
  /** Target route id of the resolved page; link highlighting matches the link's target route id. */
  activeNav: string;
  sidebarTitle: string;
  productName: string;
  navigationLabel?: string;
  /** Resolved `admin.sidebar` menu tree. There is no static nav prop/fallback. */
  tree: AdminNavNode[];
  collapseNavigationLabel: string;
  expandNavigationLabel: string;
  workQueueCountAriaLabel: string;
  /** Positive actionable counts keyed by sidebar href. */
  badges?: Readonly<Record<string, number>>;
  /** Closed group node ids from the shell; a local preference is used when omitted. */
  closedSections?: ReadonlySet<string>;
  onToggleSection?: (groupKey: string) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  className?: string;
  /** Called after an in-app link is activated, so a mobile drawer can close. */
  onNavigate?: () => void;
};

function navLinkClass(active: boolean, collapsed: boolean): string {
  if (collapsed) {
    return active
      ? "relative flex h-9 w-9 items-center justify-center rounded-md bg-background text-foreground shadow-sm"
      : "relative flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-background/60 hover:text-foreground";
  }
  return active
    ? "flex items-center gap-2 rounded-md bg-background px-3 py-2 text-sm font-medium shadow-sm"
    : "flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-background/60 hover:text-foreground";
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

function AdminNavAnchor({
  href,
  label,
  active,
  icon,
  collapsed,
  badge,
  workQueueCountAriaLabel,
  className,
  onPrefetch,
  onNavigate,
}: {
  href: string;
  label: string;
  active: boolean;
  icon?: string | null;
  collapsed: boolean;
  badge?: number;
  workQueueCountAriaLabel: string;
  className?: string;
  onPrefetch?: () => void;
  onNavigate?: () => void;
}) {
  const spa = useSpaNav(href);
  const badgeAria =
    badge && badge > 0
      ? workQueueCountAriaLabel.replace("{label}", label).replace("{count}", String(badge))
      : null;
  const accessibleName = badgeAria ?? (collapsed ? label : undefined);
  return (
    <a
      href={href}
      className={className ?? navLinkClass(active, collapsed)}
      aria-label={accessibleName}
      title={collapsed ? label : undefined}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      {...spa}
      onClick={(event) => {
        spa.onClick?.(event);
        onNavigate?.();
      }}
    >
      <AdminIcon name={icon} className="h-4 w-4 shrink-0" />
      {collapsed ? null : <span className="min-w-0 truncate">{label}</span>}
      {badge && badge > 0 ? (
        <span
          aria-hidden="true"
          className={
            collapsed
              ? "absolute -right-1 -top-1 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-4 text-destructive-foreground"
              : "ml-auto flex min-w-5 shrink-0 items-center justify-center rounded-full bg-destructive px-1.5 text-[10px] font-semibold leading-5 text-destructive-foreground"
          }
        >
          {badge}
        </span>
      ) : null}
    </a>
  );
}

function AdminNavLinkNode({
  link,
  activeNav,
  prefetch,
  onNavigate,
  collapsed,
  badge,
  workQueueCountAriaLabel,
}: {
  link: AdminNavLink;
  activeNav: string;
  prefetch: (href: string) => void;
  onNavigate?: () => void;
  collapsed: boolean;
  badge?: number;
  workQueueCountAriaLabel: string;
}) {
  return (
    <AdminNavAnchor
      href={link.href}
      label={link.label}
      active={activeNav === link.routeId}
      icon={adminNavIcon(link.icon)}
      collapsed={collapsed}
      badge={badge}
      workQueueCountAriaLabel={workQueueCountAriaLabel}
      onPrefetch={() => prefetch(link.href)}
      onNavigate={onNavigate}
    />
  );
}

function AdminNavGroupBlock({
  group,
  activeNav,
  prefetch,
  onNavigate,
  collapsed,
  closedSections,
  onToggleGroup,
  badges,
  workQueueCountAriaLabel,
}: {
  group: AdminNavGroup;
  activeNav: string;
  prefetch: (href: string) => void;
  onNavigate?: () => void;
  collapsed: boolean;
  closedSections: ReadonlySet<string>;
  onToggleGroup: (groupKey: string) => void;
  badges: Readonly<Record<string, number>>;
  workQueueCountAriaLabel: string;
}) {
  if (group.children.length === 0) return null;
  const label = group.label;
  const open = !closedSections.has(group.id);
  // An unlabelled group has no header and therefore no collapse control; it always shows its
  // children. Labelled groups collapse by their stable node id.
  const showItems = !label || collapsed || open;
  return (
    <>
      {label && !collapsed ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onToggleGroup(group.id)}
          className="mb-1 mt-4 flex w-full items-center justify-between px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground"
        >
          <span>{label}</span>
          <span
            aria-hidden="true"
            className={`inline-flex transition-transform ${open ? "rotate-90" : ""}`}
          >
            <AdminIcon name="chevron-right" className="h-4 w-4" />
          </span>
        </button>
      ) : null}
      {showItems
        ? group.children.map((child) =>
            child.kind === "group" ? (
              <AdminNavGroupBlock
                key={child.id}
                group={child}
                activeNav={activeNav}
                prefetch={prefetch}
                onNavigate={onNavigate}
                collapsed={collapsed}
                closedSections={closedSections}
                onToggleGroup={onToggleGroup}
                badges={badges}
                workQueueCountAriaLabel={workQueueCountAriaLabel}
              />
            ) : (
              <AdminNavLinkNode
                key={child.id}
                link={child}
                activeNav={activeNav}
                prefetch={prefetch}
                onNavigate={onNavigate}
                collapsed={collapsed}
                badge={badges[child.href]}
                workQueueCountAriaLabel={workQueueCountAriaLabel}
              />
            ),
          )
        : null}
    </>
  );
}

export function AdminNav(props: AdminNavProps) {
  const loggedIn = hasSessionHint();
  const storeSlug = storeSlugFromHost(globalThis.location.hostname);
  const collapsed = props.collapsed === true;
  const [localClosedSections, setLocalClosedSections] = useState<Set<string>>(() =>
    readClosedSections(),
  );
  const closedSections = props.closedSections ?? localClosedSections;
  const badges = props.badges ?? {};
  const brandMark = props.productName.trim().slice(0, 1).toUpperCase();

  const prefetch = (href: string) => {
    if (!storeSlug || !loggedIn) return;
    prefetchAdminPanel(storeSlug, href);
  };

  const toggleGroup = (groupKey: string) => {
    if (props.onToggleSection) {
      props.onToggleSection(groupKey);
      return;
    }
    setLocalClosedSections((current) => {
      const next = new Set(current);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      writeClosedSections(next);
      return next;
    });
  };

  return (
    <aside
      className={`flex h-full shrink-0 flex-col overflow-y-auto border-r bg-muted/30 ${props.className ?? "w-56"}`}
    >
      <div
        className={
          collapsed
            ? "flex flex-col items-center gap-2 px-2 py-3"
            : "flex items-start justify-between gap-2 px-4 py-5"
        }
      >
        {collapsed ? (
          brandMark ? (
            <span
              aria-hidden="true"
              title={props.productName}
              className="flex h-8 w-8 items-center justify-center rounded-md bg-background text-sm font-semibold shadow-sm"
            >
              {brandMark}
            </span>
          ) : null
        ) : (
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {props.sidebarTitle}
            </p>
            <h1 className="mt-1 truncate text-lg font-semibold">{props.productName}</h1>
          </div>
        )}
        {props.onToggleCollapse ? (
          <button
            type="button"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-background/60 hover:text-foreground"
            aria-label={collapsed ? props.expandNavigationLabel : props.collapseNavigationLabel}
            title={collapsed ? props.expandNavigationLabel : props.collapseNavigationLabel}
            onClick={props.onToggleCollapse}
          >
            <AdminIcon name={collapsed ? "chevrons-right" : "chevrons-left"} />
          </button>
        ) : null}
      </div>
      <Separator />
      <nav
        aria-label={props.navigationLabel}
        className={`flex flex-1 flex-col gap-1 ${collapsed ? "items-center p-2" : "p-3"}`}
      >
        {props.tree.map((node) =>
          node.kind === "group" ? (
            <AdminNavGroupBlock
              key={node.id}
              group={node}
              activeNav={props.activeNav}
              prefetch={prefetch}
              onNavigate={props.onNavigate}
              collapsed={collapsed}
              closedSections={closedSections}
              onToggleGroup={toggleGroup}
              badges={badges}
              workQueueCountAriaLabel={props.workQueueCountAriaLabel}
            />
          ) : (
            <AdminNavLinkNode
              key={node.id}
              link={node}
              activeNav={props.activeNav}
              prefetch={prefetch}
              onNavigate={props.onNavigate}
              collapsed={collapsed}
              badge={badges[node.href]}
              workQueueCountAriaLabel={props.workQueueCountAriaLabel}
            />
          ),
        )}
      </nav>
    </aside>
  );
}
