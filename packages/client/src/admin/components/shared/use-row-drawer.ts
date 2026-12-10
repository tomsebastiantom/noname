import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

export interface RowDrawer<T extends HTMLElement = HTMLElement> {
  /** The row id whose drawer is open, or null. */
  selectedId: string | null;
  /**
   * `DataTable`'s `onRowClick` handler: open the drawer for `id` and remember the row element that opened it.
   */
  openRow: (id: string, opener: HTMLElement | null) => void;
  /** Close the drawer; focus returns to the opener (or the fallback region) on the next commit. */
  closeRow: () => void;
  /**
   * Attach to the table's stable container (the row's region). It receives focus when the opener no longer exists —
   * a close that follows the drawer's own "remove from store" action removes the row it came from.
   */
  fallbackRef: RefObject<T | null>;
}

/**
 * The focus half of a row-opened drawer (H2).
 *
 * `DataTable` hands the row element to `onRowClick`; this hook keeps it and restores focus when the drawer closes. That
 * is the difference between "keyboard reachable" and "keyboard usable": opening the drawer moves focus to its Close
 * button, so with no restore the person's place in a 50-row table is lost and they restart from the document. Shared
 * here rather than re-implemented per table so every row drawer behaves the same and one generic test covers it.
 *
 * The id, not the row object, is stored: a refreshed roster can replace the object (or remove it, when the drawer's own
 * action removed the person), and the caller must render the drawer from current data. A detached opener is never
 * focused; when it is gone, focus lands on the caller's stable region (made programmatically focusable here, because a
 * silent no-op focus would leave the person at the document top).
 */
export function useRowDrawer<T extends HTMLElement = HTMLElement>(): RowDrawer<T> {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const fallbackRef = useRef<T | null>(null);

  const openRow = useCallback((id: string, opener: HTMLElement | null) => {
    openerRef.current = opener;
    setSelectedId(id);
  }, []);

  const closeRow = useCallback(() => setSelectedId(null), []);

  useEffect(() => {
    if (selectedId !== null) return;

    const opener = openerRef.current;
    // No opener means no drawer was opened from this table (first mount, or a programmatic empty selection): a mount is
    // not a close, so focus must stay where the person was. A *detached* opener is still truthy, so remove-from-store
    // (the drawer's own action deleted the row) still reaches the fallback below.
    if (!opener) return;
    openerRef.current = null;
    if (opener.isConnected) {
      opener.focus();
      return;
    }
    const fallback = fallbackRef.current;
    if (!fallback) return;
    // `focus()` on a non-focusable element silently does nothing; `tabIndex=-1` keeps it out of the tab order but lets
    // the programmatic move work even when the caller did not mark it.
    if (!fallback.hasAttribute("tabindex")) fallback.setAttribute("tabindex", "-1");
    fallback.focus();
  }, [selectedId]);

  return { selectedId, openRow, closeRow, fallbackRef };
}
