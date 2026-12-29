import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

/**
 * Shell-owned page-frame slots.
 *
 * The shell owns the frame and the placement of page actions/toolbars. Pages keep their own
 * buttons, filters, permission-aware enabled states and handlers, and mount them into these slots
 * with the two portal components below. This keeps page state in the page component and keeps the
 * single page frame stable while the panel switches.
 */
type AdminPageSlotTargets = {
  actions: HTMLDivElement | null;
  toolbar: HTMLDivElement | null;
};

const AdminPageSlotTargetsContext = createContext<AdminPageSlotTargets | null>(null);

export function AdminPageSlotsProvider({
  actions,
  toolbar,
  children,
}: {
  actions: HTMLDivElement | null;
  toolbar: HTMLDivElement | null;
  children: ReactNode;
}) {
  return (
    <AdminPageSlotTargetsContext.Provider value={{ actions, toolbar }}>
      {children}
    </AdminPageSlotTargetsContext.Provider>
  );
}

/** Render the current page's primary/secondary actions in the shell page header. */
export function AdminPageActions({ children }: { children: ReactNode }) {
  const targets = useContext(AdminPageSlotTargetsContext);
  // A page rendered outside the shell keeps its actions inline; inside the shell the header slot is
  // authoritative, including while its target DOM node is still mounting.
  if (!targets) return <>{children}</>;
  return targets.actions ? createPortal(children, targets.actions) : null;
}

/** Render the current page's search/filter toolbar under the shell page header. */
export function AdminPageToolbar({ children }: { children: ReactNode }) {
  const targets = useContext(AdminPageSlotTargetsContext);
  if (!targets) return <>{children}</>;
  return targets.toolbar
    ? createPortal(
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 sm:px-6 lg:px-8">
          {children}
        </div>,
        targets.toolbar,
      )
    : null;
}
