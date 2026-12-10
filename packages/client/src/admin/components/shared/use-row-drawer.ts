import { useCallback, useEffect, useRef, useState } from "react";

export interface RowDrawer {
  /** The row id whose drawer is open, or null. */
  selectedId: string | null;
  /**
   * `DataTable`'s `onRowClick` handler: open the drawer for `id` and remember the row element that opened it.
   */
  openRow: (id: string, opener: HTMLElement | null) => void;
  /** Close the drawer; focus returns to the opener on the next commit. */
  closeRow: () => void;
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
 * focused — after "remove from store" the row is gone and focus must not jump to nowhere.
 */
export function useRowDrawer(): RowDrawer {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const openRow = useCallback((id: string, opener: HTMLElement | null) => {
    openerRef.current = opener;
    setSelectedId(id);
  }, []);

  const closeRow = useCallback(() => setSelectedId(null), []);

  useEffect(() => {
    if (selectedId !== null) return;
    const opener = openerRef.current;
    if (!opener) return;
    openerRef.current = null;
    if (opener.isConnected) opener.focus();
  }, [selectedId]);

  return { selectedId, openRow, closeRow };
}
