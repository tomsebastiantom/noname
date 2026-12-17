import type { ReactNode } from "react";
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
  } = props;

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <AdminNav
        activeNav={activeNav}
        sidebarTitle={sidebarTitle}
        productName={productName}
        sections={sections ?? []}
        accountSectionLabel={accountSectionLabel}
        storefrontLabel={storefront}
        storefrontHref={storefrontHref}
        signOutLabel={signOut}
        signInLabel={signIn}
      />
      <main className="flex min-h-0 flex-1 flex-col">
        <AdminPageHeader title={title} description={description} />
        <div className="min-h-0 flex-1 overflow-y-auto p-8">{children as ReactNode}</div>
      </main>
    </div>
  );
}
