import type { ReactNode } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../../components/ui/table";
import { cn } from "../../../lib/utils";

export type DataTableColumn<T> = {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  className?: string;
};

/** What a row opens, for `aria-haspopup`. A navigation or a selection is not a popup and must not claim one. */
export type DataTableRowOpens = "dialog" | "menu" | "listbox" | "tree" | "grid";

/**
 * A read table whose rows may be clickable.
 *
 * `onRowClick` is opt-in, and it brings the keyboard path with it (L59 review): a click-only row is unreachable without
 * a mouse. Rows with a click handler become focusable (`tabIndex=0`), carry an accessible name from `rowLabel`, and
 * open on Enter or Space. Tables without `onRowClick` are unchanged markup.
 *
 * The activation is also handed the **row element** (the opener). A caller that opens a dialog must keep it: a
 * keyboard user who opens a drawer from a row has to land back on that row when the drawer closes, not at the top of
 * the document. `useRowDrawer` is the shared implementation of that pair (capture + restore); `rowOpens` is the other
 * half — the row announces the popup it opens (`aria-haspopup="dialog"`), which is what a screen reader needs before
 * activation. They are props rather than defaults because the same table also opens *navigations* (pages, layouts) and
 * *selections* (content entries, traces), which are not popups.
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  rowLabel,
  rowOpens,
  emptyMessage = "No rows yet.",
}: {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T, opener: HTMLElement | null) => void;
  /** Accessible name for an interactive row, e.g. "Manage e1@example.com". */
  rowLabel?: (row: T) => string;
  /** Set when every clickable row opens this kind of popup; omit when rows navigate or select. */
  rowOpens?: DataTableRowOpens;
  emptyMessage?: string;
}) {
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyMessage}</p>;
  }

  // Focus the row before opening: the mouse does not necessarily focus a `tabIndex=0` div, and a drawer that moves
  // focus on open needs a deterministic place to return to.
  const activate = (row: T, opener: HTMLElement | null) => {
    if (opener && typeof opener.focus === "function") opener.focus();
    onRowClick?.(row, opener);
  };

  return (
    <Table>
      <TableHeader>
        <TableRow>
          {columns.map((col) => (
            <TableHead key={col.key} className={col.className}>
              {col.header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow
            key={rowKey(row)}
            className={cn(onRowClick && "cursor-pointer")}
            tabIndex={onRowClick ? 0 : undefined}
            aria-label={onRowClick ? rowLabel?.(row) : undefined}
            aria-haspopup={onRowClick ? rowOpens : undefined}
            onClick={onRowClick ? (event) => activate(row, event.currentTarget) : undefined}
            onKeyDown={
              onRowClick
                ? (event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    activate(row, event.currentTarget);
                  }
                : undefined
            }
          >
            {columns.map((col) => (
              <TableCell key={col.key} className={col.className}>
                {col.cell(row)}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
