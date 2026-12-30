import { useRef } from "react";

export type TabListItem = { id: string; label: string };

/**
 * The one ARIA tab strip used by admin tabs (Integrations, Models, AI Limits).
 *
 * WAI-ARIA tabs need a single tab stop in the strip and arrow-key movement, not one tab stop per
 * tab. Roving `tabIndex` keeps the active tab reachable by Tab; `ArrowLeft`/`ArrowRight` wrap and
 * `Home`/`End` jump, and focus follows selection. Callers own the active id and the panel ids
 * (`${idPrefix}-panel-${id}`), and derive their tab labels from flat label props.
 */
export function TabList({
  idPrefix,
  ariaLabel,
  tabs,
  active,
  onChange,
}: {
  idPrefix: string;
  ariaLabel: string;
  tabs: ReadonlyArray<TabListItem>;
  active: string;
  onChange: (id: string) => void;
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === active),
  );
  const select = (index: number) => {
    if (tabs.length === 0) return;
    const next = (index + tabs.length) % tabs.length;
    const tab = tabs[next];
    if (!tab) return;
    onChange(tab.id);
    buttons.current.get(tab.id)?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="flex gap-1 overflow-x-auto border-b border-border"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          ref={(element) => {
            if (element) buttons.current.set(tab.id, element);
            else buttons.current.delete(tab.id);
          }}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${tab.id}`}
          aria-selected={active === tab.id}
          aria-controls={`${idPrefix}-panel-${tab.id}`}
          tabIndex={active === tab.id ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight") {
              event.preventDefault();
              select(activeIndex + 1);
            } else if (event.key === "ArrowLeft") {
              event.preventDefault();
              select(activeIndex - 1);
            } else if (event.key === "Home") {
              event.preventDefault();
              select(0);
            } else if (event.key === "End") {
              event.preventDefault();
              select(tabs.length - 1);
            }
          }}
          className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${
            active === tab.id
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
