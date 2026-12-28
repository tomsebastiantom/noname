import { useActions } from "@json-render/react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAdminSession } from "../../../auth/admin-access";
import { isLoggedIn, sessionStoredDisplayName, sessionStoredEmail } from "../../../auth/session";
import type { ComponentCtx } from "../../../core/components/types";
import { useAdminShellNotifications } from "../../../core/hooks/useAdminShellNotifications";
import { useAdminWorkQueueCounts } from "../../../core/hooks/useAdminWorkQueueCounts";
import type { AdminNavLink, AdminNavSection } from "../../../platform/admin-manifest";
import { AdminNav } from "./AdminNav";
import { AdminPageHeader } from "./AdminPageHeader";
import { AdminTopBar } from "./AdminTopBar";
import {
  readClosedSections,
  readSidebarCollapsed,
  writeClosedSections,
  writeSidebarCollapsed,
} from "./admin-shell-storage";

type AdminShellProps = import("@noname/catalog").AdminComponentProps<"AdminShell"> & {
  /** Derived at render, not carried by the spec. */
  activeNav: string;
  /** Manifest-derived sections injected by AdminPlatformView. No static nav props are rendered. */
  sections?: AdminNavSection[];
  /** Manifest-derived personal account destination injected by the page loader. */
  accountLink?: AdminNavLink | null;
  /** True for the platform-console manifest; the top bar then omits tenant/site actions. */
  platformConsole?: boolean;
  storefrontHref: string;
};

export function AdminShell({ props, children }: ComponentCtx<AdminShellProps>) {
  const { execute } = useActions();
  const {
    activeNav,
    sections,
    accountLink,
    platformConsole,
    storefrontHref,
    title,
    description,
    sidebarTitle,
    productName,
    accountSectionLabel,
    navigationLabel,
    closeNavigationLabel,
    skipToContentLabel,
  } = props;
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarCollapsed());
  const [closedSections, setClosedSections] = useState(() => readClosedSections());
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileDrawerRef = useRef<HTMLDivElement>(null);
  const sectionList = sections ?? [];
  const sessionRead = useAdminSession();
  const notifications = useAdminShellNotifications();
  const queueCounts = useAdminWorkQueueCounts(sectionList, activeNav);
  const signedIn = isLoggedIn();
  const profile = {
    displayName: sessionRead.session?.displayName ?? (signedIn ? sessionStoredDisplayName() : null),
    email: sessionRead.session?.email ?? (signedIn ? sessionStoredEmail() : null),
    role: sessionRead.session?.teamRole ?? null,
  };
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      writeSidebarCollapsed(next);
      return next;
    });
  }, []);
  const toggleSection = useCallback((sectionKey: string) => {
    setClosedSections((current) => {
      const next = new Set(current);
      if (next.has(sectionKey)) next.delete(sectionKey);
      else next.add(sectionKey);
      writeClosedSections(next);
      return next;
    });
  }, []);
  const handleSignOut = useCallback(() => {
    void execute({ action: "logout" });
  }, [execute]);

  useEffect(() => {
    if (!navigationOpen) return;
    const menuButton = menuButtonRef.current;
    const drawer = mobileDrawerRef.current;
    const focusable = drawer?.querySelector<HTMLElement>("a, button");
    focusable?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setNavigationOpen(false);
        return;
      }
      if (event.key !== "Tab" || !drawer) return;
      const elements = [
        ...drawer.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((element) => !element.hasAttribute("disabled"));
      if (elements.length === 0) return;
      const first = elements[0] as HTMLElement;
      const last = elements[elements.length - 1] as HTMLElement;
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
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      menuButton?.focus();
    };
  }, [navigationOpen]);

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <a
        href="#admin-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:border focus:border-input focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow"
      >
        {skipToContentLabel}
      </a>
      <div className={`hidden shrink-0 lg:flex ${sidebarCollapsed ? "w-16" : "w-56"}`}>
        <AdminNav
          activeNav={activeNav}
          sidebarTitle={sidebarTitle}
          productName={productName}
          navigationLabel={navigationLabel}
          sections={sectionList}
          accountSectionLabel={accountSectionLabel}
          collapseNavigationLabel={props.collapseNavigationLabel}
          expandNavigationLabel={props.expandNavigationLabel}
          workQueueCountAriaLabel={props.workQueueCountAriaLabel}
          badges={queueCounts.badges}
          closedSections={closedSections}
          onToggleSection={toggleSection}
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebar}
          className="w-full"
        />
      </div>
      {navigationOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label={closeNavigationLabel}
            className="absolute inset-0 bg-black/40"
            onClick={() => setNavigationOpen(false)}
          />
          <div
            ref={mobileDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-label={navigationLabel}
            className="relative h-full w-72 max-w-[88vw] bg-background shadow-xl"
          >
            <AdminNav
              activeNav={activeNav}
              sidebarTitle={sidebarTitle}
              productName={productName}
              navigationLabel={navigationLabel}
              sections={sectionList}
              accountSectionLabel={accountSectionLabel}
              collapseNavigationLabel={props.collapseNavigationLabel}
              expandNavigationLabel={props.expandNavigationLabel}
              workQueueCountAriaLabel={props.workQueueCountAriaLabel}
              badges={queueCounts.badges}
              closedSections={closedSections}
              onToggleSection={toggleSection}
              collapsed={false}
              className="w-full"
              onNavigate={() => setNavigationOpen(false)}
            />
          </div>
        </div>
      ) : null}
      <main
        id="admin-main"
        tabIndex={-1}
        className="flex min-h-0 min-w-0 flex-1 flex-col focus:outline-none"
      >
        <AdminTopBar
          labels={props}
          productName={productName}
          sections={sectionList}
          storefrontHref={storefrontHref}
          onOpenNavigation={() => setNavigationOpen(true)}
          onToggleSidebar={toggleSidebar}
          navigationOpen={navigationOpen}
          menuButtonRef={menuButtonRef}
          notifications={notifications}
          profile={profile}
          accountLink={accountLink ?? null}
          platformConsole={platformConsole === true}
          signedIn={signedIn}
          onSignOut={handleSignOut}
        />
        <AdminPageHeader title={title} description={description} />
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
          {children as ReactNode}
        </div>
      </main>
    </div>
  );
}
