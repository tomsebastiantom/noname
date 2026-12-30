import type { AdminComponentProps } from "@noname/catalog";
import { createContext, useContext, useId, useState } from "react";
import type { ComponentCtx } from "../../../core/components/types";
import { TabList } from "../shared/TabList";

type LlmLimitsTabsProps = AdminComponentProps<"LlmLimitsTabs">;
type LlmLimitTabProps = AdminComponentProps<"LlmLimitTab">;

const LimitTabContext = createContext<{ active: string; prefix: string } | null>(null);

/**
 * The AI → Limits page tab strip. The page owns the "Limits" chrome; the two tabs are the two
 * genuinely different guards — the agent runtime's tool-call cap (`actions`) and the token/spend
 * policy (`tokens`). `LlmLimitTab` keeps inactive panels mounted but hidden so loaded data and an
 * in-progress edit survive a tab switch, matching the Integrations pattern.
 */
export function LlmLimitsTabs({ props, children }: ComponentCtx<LlmLimitsTabsProps>) {
  const [active, setActive] = useState("actions");
  const prefix = useId();
  const idPrefix = `${prefix}-limits`;
  const tabs = [
    {
      id: "actions",
      label: props.actionsTabLabel,
      description: props.actionsTabDescription,
    },
    {
      id: "tokens",
      label: props.tokensTabLabel,
      description: props.tokensTabDescription,
    },
  ] as const;
  const activeTab = tabs.find((tab) => tab.id === active) ?? tabs[0];
  return (
    <div className="space-y-3">
      <TabList
        idPrefix={idPrefix}
        ariaLabel={props.tabsAriaLabel}
        tabs={tabs.map(({ id, label }) => ({ id, label }))}
        active={active}
        onChange={setActive}
      />
      {activeTab?.description ? (
        <p className="text-xs text-muted-foreground">{activeTab.description}</p>
      ) : null}
      <LimitTabContext.Provider value={{ active, prefix: idPrefix }}>
        {children}
      </LimitTabContext.Provider>
    </div>
  );
}

/** One AI Limits tab's content. */
export function LlmLimitTab({ props, children }: ComponentCtx<LlmLimitTabProps>) {
  const context = useContext(LimitTabContext);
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
