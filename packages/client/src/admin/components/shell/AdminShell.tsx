import { useActions, useStateValue } from "@json-render/react";
import type { AgentReviewQueueCounts } from "@noname/contracts";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAdminSession } from "../../../auth/admin-access";
import { isLoggedIn, sessionStoredDisplayName, sessionStoredEmail } from "../../../auth/session";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { useAdminShellNotifications } from "../../../core/hooks/useAdminShellNotifications";
import { useAdminWorkQueueCounts } from "../../../core/hooks/useAdminWorkQueueCounts";
import { type AdminNavigationView, flattenAdminNavLinks } from "../../../platform/admin-manifest";
import { AdminPageSlotsProvider } from "../shared/AdminPageSlots";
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
  /** Target route id of the resolved page; derived at render, not carried by the spec. */
  activeNav: string;
  /** Resolved manifest.navigation injected by the page loader. No static nav props are rendered. */
  navigation: AdminNavigationView;
  /** True for the platform-console manifest; the top bar then omits tenant/site actions. */
  platformConsole?: boolean;
  /** Projected review-queue route, resolved from manifest.routes (null when the caller may not open it). */
  reviewHref?: string | null;
  storefrontHref: string;
};

export function AdminShell({ props, children }: ComponentCtx<AdminShellProps>) {
  const { execute } = useActions();
  const {
    activeNav,
    navigation,
    platformConsole,
    reviewHref,
    storefrontHref,
    title,
    description,
    sidebarTitle,
    productName,
    navigationLabel,
    closeNavigationLabel,
    skipToContentLabel,
  } = props;
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarCollapsed());
  const [pageActionsSlot, setPageActionsSlot] = useState<HTMLDivElement | null>(null);
  const [pageToolbarSlot, setPageToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [closedSections, setClosedSections] = useState(() => readClosedSections());
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileDrawerRef = useRef<HTMLDivElement>(null);
  const sidebarLinks = flattenAdminNavLinks(navigation.sidebar);
  const sessionRead = useAdminSession();
  const notifications = useAdminShellNotifications();
  const sharedReviewCounts = useStateValue(ADMIN_STATE.agentReview.counts) as
    AgentReviewQueueCounts | undefined;
  const queueCounts = useAdminWorkQueueCounts(
    sidebarLinks,
    activeNav,
    reviewHref ?? null,
    sharedReviewCounts?.actionable,
  );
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
  const setPageActionsRef = useCallback((node: HTMLDivElement | null) => {
    setPageActionsSlot(node);
  }, []);
  const setPageToolbarRef = useCallback((node: HTMLDivElement | null) => {
    setPageToolbarSlot(node);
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
          tree={navigation.sidebar}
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
              tree={navigation.sidebar}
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
          pageLinks={sidebarLinks}
          profileLinks={navigation.profile}
          storefrontHref={storefrontHref}
          onOpenNavigation={() => setNavigationOpen(true)}
          onToggleSidebar={toggleSidebar}
          navigationOpen={navigationOpen}
          menuButtonRef={menuButtonRef}
          notifications={notifications}
          profile={profile}
          platformConsole={platformConsole === true}
          reviewHref={reviewHref ?? null}
          needsReviewCount={queueCounts.reviewCount}
          signedIn={signedIn}
          onSignOut={handleSignOut}
        />
        <AdminPageSlotsProvider actions={pageActionsSlot} toolbar={pageToolbarSlot}>
          <div className="flex min-h-0 min-w-0 w-full flex-1 flex-col" data-admin-page-frame="full">
            <AdminPageHeader
              title={title}
              description={description}
              actionsRef={setPageActionsRef}
            />
            <div ref={setPageToolbarRef} data-admin-page-toolbar className="w-full" />
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
              {children as ReactNode}
            </div>
          </div>
        </AdminPageSlotsProvider>
      </main>
    </div>
  );
}
