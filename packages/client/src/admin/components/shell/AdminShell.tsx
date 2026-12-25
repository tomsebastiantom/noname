import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import type { ComponentCtx } from "../../../core/components/types";
import type { AdminNavSection } from "../../../platform/admin-manifest";
import { AdminNav } from "./AdminNav";
import { AdminPageHeader } from "./AdminPageHeader";

type AdminShellProps = import("@noname/catalog").AdminComponentProps<"AdminShell"> & {
  /** Derived at render, not carried by the spec. */
  activeNav: string;
  /** Manifest-derived sections injected by AdminPlatformView. No static nav props are rendered. */
  sections?: AdminNavSection[];
  storefrontHref: string;
};

export function AdminShell({ props, children }: ComponentCtx<AdminShellProps>) {
  const {
    activeNav,
    sections,
    storefrontHref,
    title,
    description,
    sidebarTitle,
    productName,
    accountSectionLabel,
    storefront,
    signOut,
    signIn,
    navigationLabel,
    openNavigationLabel,
    closeNavigationLabel,
    skipToContentLabel,
  } = props;
  const [navigationOpen, setNavigationOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileDrawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!navigationOpen) return;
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
      menuButtonRef.current?.focus();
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
      <div className="hidden shrink-0 lg:flex">
        <AdminNav
          activeNav={activeNav}
          sidebarTitle={sidebarTitle}
          productName={productName}
          navigationLabel={navigationLabel}
          sections={sections ?? []}
          accountSectionLabel={accountSectionLabel}
          storefrontLabel={storefront}
          storefrontHref={storefrontHref}
          signOutLabel={signOut}
          signInLabel={signIn}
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
            className="relative h-full w-72 max-w-[88vw] shadow-xl"
          >
            <AdminNav
              activeNav={activeNav}
              sidebarTitle={sidebarTitle}
              productName={productName}
              navigationLabel={navigationLabel}
              sections={sections ?? []}
              accountSectionLabel={accountSectionLabel}
              storefrontLabel={storefront}
              storefrontHref={storefrontHref}
              signOutLabel={signOut}
              signInLabel={signIn}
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
        <div className="flex items-center gap-3 border-b px-4 py-3 lg:hidden">
          <Button
            ref={menuButtonRef}
            type="button"
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            aria-expanded={navigationOpen}
            aria-label={openNavigationLabel}
            onClick={() => setNavigationOpen(true)}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="h-4 w-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path d="M3 5h14M3 10h14M3 15h14" strokeLinecap="round" />
            </svg>
          </Button>
          <span className="truncate text-sm font-semibold">{productName}</span>
        </div>
        <AdminPageHeader title={title} description={description} />
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
          {children as ReactNode}
        </div>
      </main>
    </div>
  );
}
