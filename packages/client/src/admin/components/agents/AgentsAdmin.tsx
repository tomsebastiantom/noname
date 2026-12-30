import type { AdminComponentProps } from "@noname/catalog";
import { activeAgentsTab, type AgentsTabId } from "@noname/layout-defaults";
import { useAdminManifest } from "../../../platform/admin-manifest";
import { navigateApp, useAppPathname } from "../../../platform/app-navigation";
import type { ComponentCtx } from "../../../core/components/types";
import { AdminPage } from "../shared/AdminPage";
import { AgentStopGate } from "./agent-stop-controls";

type AgentsAdminProps = AdminComponentProps<"AgentsAdmin">;

const TAB_CLASS = {
  active: "border-primary text-foreground",
  idle: "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
} as const;

/**
 * The Agents workspace wrapper. Its four destinations are ordinary URL-backed tabs like Access, so a tab is
 * refresh-safe and each route keeps its own permission rule. The tenant-wide stop control is deliberately outside
 * the tab strip: it is an operational safety action, not a policy value.
 */
export function AgentsAdmin({ props, children }: ComponentCtx<AgentsAdminProps>) {
  const pathname = useAppPathname();
  const active = activeAgentsTab(pathname);
  const manifest = useAdminManifest();
  const availableRoutes = manifest.manifest?.routes ?? null;
  const tabs: Array<{ id: AgentsTabId; label: string; href: string }> = [
    { id: "agents", label: props.agentsTabLabel, href: props.agentsHref },
    { id: "limits", label: props.limitsTabLabel, href: props.limitsHref },
    { id: "access", label: props.accessTabLabel, href: props.accessHref },
    { id: "runs", label: props.runsTabLabel, href: props.runsHref },
  ];
  const visibleTabs = availableRoutes
    ? tabs.filter((tab) => availableRoutes.some((route) => route.path === tab.href))
    : tabs;

  return (
    <AdminPage>
      <AgentStopGate labels={props} />
      <nav
        aria-label={props.tabsAriaLabel}
        className="-mb-px flex gap-1 overflow-x-auto border-b border-border"
      >
        {visibleTabs.map((tab) => (
          <a
            key={tab.id}
            href={tab.href}
            aria-current={active === tab.id ? "page" : undefined}
            className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${
              active === tab.id ? TAB_CLASS.active : TAB_CLASS.idle
            }`}
            onClick={(event) => {
              event.preventDefault();
              navigateApp(tab.href);
            }}
          >
            {tab.label}
          </a>
        ))}
      </nav>
      {children}
    </AdminPage>
  );
}
