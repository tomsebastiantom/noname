import type { AdminComponentProps } from "@noname/catalog";
import { createContext, useContext } from "react";
import type { ComponentCtx } from "../../../core/components/types";
import { navigateApp, useAppPathname } from "../../../platform/app-navigation";
import { AdminPage } from "../shared/AdminPage";

export type AccessTabId = "people" | "teams" | "folder-access";

type AccessAdminProps = AdminComponentProps<"AccessAdmin">;
type AccessTabProps = AdminComponentProps<"AccessTab">;

const AccessTabContext = createContext<AccessTabId | null>(null);

/**
 * The Access workspace holds three things that answer different questions: who is staff, which content team a
 * person belongs to, and which folder a team can edit or publish. They stay separate tabs so each screen has one
 * job; the server keeps the two authority models separate.
 */
export function accessTabFromPathname(pathname: string): AccessTabId {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/admin/settings/users") return "people";
  if (path === "/admin/settings/scope") return "folder-access";
  if (path === "/admin/settings/access/teams") return "teams";
  if (path === "/admin/settings/access/folder-access") return "folder-access";
  return "people";
}

function tabClass(active: boolean): string {
  return active
    ? "border-primary text-foreground"
    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground";
}

export function AccessAdmin({ props, children }: ComponentCtx<AccessAdminProps>) {
  const pathname = useAppPathname();
  const active = accessTabFromPathname(pathname);
  const tabs: Array<{ id: AccessTabId; label: string; href: string }> = [
    { id: "people", label: props.peopleTabLabel, href: props.peopleHref },
    { id: "teams", label: props.teamsTabLabel, href: props.teamsHref },
    {
      id: "folder-access",
      label: props.folderAccessTabLabel,
      href: props.folderAccessHref,
    },
  ];
  return (
    <AdminPage>
      <nav
        aria-label={props.tabsAriaLabel}
        className="-mb-px flex gap-1 overflow-x-auto border-b border-border"
      >
        {tabs.map((tab) => (
          <a
            key={tab.id}
            href={tab.href}
            aria-current={active === tab.id ? "page" : undefined}
            className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${tabClass(active === tab.id)}`}
            onClick={(event) => {
              event.preventDefault();
              navigateApp(tab.href);
            }}
          >
            {tab.label}
          </a>
        ))}
      </nav>
      <AccessTabContext.Provider value={active}>{children}</AccessTabContext.Provider>
    </AdminPage>
  );
}

/**
 * One tab's content. The wrapper is structural: the inactive tab's form never mounts, so only the visible surface
 * runs its component-level effects even though the layout spec declares all three.
 */
export function AccessTab({ props, children }: ComponentCtx<AccessTabProps>) {
  const active = useContext(AccessTabContext);
  return active === props.tab ? children : null;
}
