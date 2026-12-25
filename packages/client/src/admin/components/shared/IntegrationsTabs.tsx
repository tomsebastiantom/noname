import type { AdminComponentProps } from "@noname/catalog";
import { createContext, useContext, useId, useState } from "react";
import type { ComponentCtx } from "../../../core/components/types";
import { TabList } from "./TabList";

type IntegrationsTabsProps = AdminComponentProps<"IntegrationsTabs">;
type AdminTabProps = AdminComponentProps<"AdminTab">;

const TabContext = createContext<{ active: string; prefix: string } | null>(null);

/**
 * The Integrations page's tab strip. The four tabs are fixed (email, inbox, webhooks, OAuth) and
 * their labels/descriptions are flat string props so the admin language-pack vocabulary can
 * translate them; the tab ids and descriptions are not a nested config object. The component is
 * the first titled element in the panel, so its title/description supply the page chrome.
 *
 * `AdminTab` gates each group with `hidden` instead of unmounting it, so a tab switch keeps local
 * drafts and loaded lists (the MountActions stay mounted). Inactive panels are removed from the
 * focus order and accessibility tree by `hidden`.
 */
export function IntegrationsTabs({ props, children }: ComponentCtx<IntegrationsTabsProps>) {
  const [active, setActive] = useState("email");
  const prefix = useId();
  const tabs = [
    {
      id: "email",
      label: props.emailTabLabel,
      description: props.emailTabDescription,
    },
    { id: "inbox", label: props.inboxTabLabel, description: props.inboxTabDescription },
    { id: "webhooks", label: props.webhooksTabLabel, description: props.webhooksTabDescription },
    { id: "oauth", label: props.oauthTabLabel, description: props.oauthTabDescription },
  ] as const;
  const activeTab = tabs.find((tab) => tab.id === active) ?? tabs[0];
  return (
    <div className="space-y-3">
      <TabList
        idPrefix={prefix}
        ariaLabel={props.tabsAriaLabel}
        tabs={tabs.map(({ id, label }) => ({ id, label }))}
        active={active}
        onChange={setActive}
      />
      {activeTab?.description ? (
        <p className="text-xs text-muted-foreground">{activeTab.description}</p>
      ) : null}
      <TabContext.Provider value={{ active, prefix }}>{children}</TabContext.Provider>
    </div>
  );
}

/** One Integrations tab's content. */
export function AdminTab({ props, children }: ComponentCtx<AdminTabProps>) {
  const context = useContext(TabContext);
  if (!context) return null;
  return (
    <div
      role="tabpanel"
      id={`${context.prefix}-panel-${props.tab}`}
      aria-labelledby={`${context.prefix}-tab-${props.tab}`}
      hidden={context.active !== props.tab}
    >
      {children}
    </div>
  );
}
