import type { AdminComponentProps } from "@noname/catalog";
import { createContext, useContext, useId, useState } from "react";
import type { ComponentCtx } from "../../../core/components/types";

type AdminTabsProps = AdminComponentProps<"AdminTabs">;
type AdminTabProps = AdminComponentProps<"AdminTab">;

const TabsContext = createContext<{ active: string; prefix: string } | null>(null);

function tabClass(active: boolean): string {
  return active
    ? "border-primary text-foreground"
    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground";
}

/**
 * A titled local tab strip for group-style admin pages (Integrations first).
 *
 * `AdminTabs` is the first titled element in its panel, so its `title`/`description` supply the page
 * chrome. The strip owns the active tab locally; `AdminTab` gates each group with `hidden` (not
 * unmount) so a tab switch does not discard in-progress edits and a MountAction does not refetch.
 * All tab copy comes from the layout props: labels and optional one-line descriptions.
 */
export function AdminTabs({ props, children }: ComponentCtx<AdminTabsProps>) {
  const [active, setActive] = useState(() => props.tabs[0]?.id ?? "");
  const prefix = useId();
  const activeTab = props.tabs.find((tab) => tab.id === active) ?? props.tabs[0];
  const current = activeTab?.id ?? "";
  return (
    <div className="space-y-3">
      <div
        role="tablist"
        aria-label={props.tabsAriaLabel}
        className="-mb-px flex gap-1 overflow-x-auto border-b border-border"
      >
        {props.tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${prefix}-tab-${tab.id}`}
            aria-selected={current === tab.id}
            aria-controls={`${prefix}-panel-${tab.id}`}
            onClick={() => setActive(tab.id)}
            className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${tabClass(current === tab.id)}`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {activeTab?.description ? (
        <p className="text-xs text-muted-foreground">{activeTab.description}</p>
      ) : null}
      <TabsContext.Provider value={{ active: current, prefix }}>{children}</TabsContext.Provider>
    </div>
  );
}

/** One tab's content. Stays mounted while inactive so local drafts and loaded data survive a switch. */
export function AdminTab({ props, children }: ComponentCtx<AdminTabProps>) {
  const context = useContext(TabsContext);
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
