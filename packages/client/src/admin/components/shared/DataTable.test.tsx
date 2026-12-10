// @vitest-environment happy-dom
import { act, useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DataTable, type DataTableColumn } from "./DataTable";
import { useRowDrawer } from "./use-row-drawer";

/**
 * H2: the shared row contract, proved on a **non-team** table (L59's widening was only exercised by the team table).
 *
 * `DataTable` is used by content entries, pages, layouts and traces as well as by team members. The keyboard path and
 * the dialog announcement must not be a team-only behaviour, and a drawer opened from a row must return focus to that
 * row: the drawer moves focus to its own controls on open, so without a restore a keyboard user loses their place in the
 * table.
 */
type Entry = { id: string; label: string };

const COLUMNS: DataTableColumn<Entry>[] = [
  { key: "label", header: "Entry", cell: (entry) => entry.label },
];

const ENTRIES: Entry[] = [
  { id: "e1", label: "First entry" },
  { id: "e2", label: "Second entry" },
];

let container: HTMLDivElement;
let root: Root;

/** The drawer-shaped half: it moves focus to its own control on open, like every real drawer does. */
function EntryDrawer({
  entry,
  onClose,
  onRemove,
}: Readonly<{ entry: Entry; onClose: () => void; onRemove: () => void }>) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  return (
    <div role="dialog" aria-label="Entry details">
      <button ref={closeRef} type="button" onClick={onClose}>
        Close
      </button>
      <button type="button" onClick={onRemove}>
        Remove
      </button>
      <p>{entry.label}</p>
    </div>
  );
}

/** A content-entry-shaped caller: a master–detail selection, no team code involved. */
function EntryTable({ entries }: Readonly<{ entries: Entry[] }>) {
  const { selectedId, openRow, closeRow, fallbackRef } = useRowDrawer<HTMLDivElement>();
  const selected = entries.find((entry) => entry.id === selectedId) ?? null;

  return (
    // The stable region a close returns to when the row itself was removed (remove-from-store).
    <div ref={fallbackRef} data-testid="entry-region">
      <DataTable
        columns={COLUMNS}
        rows={entries}
        rowKey={(entry) => entry.id}
        rowLabel={(entry) => `Open ${entry.label}`}
        rowOpens="dialog"
        onRowClick={(entry, opener) => openRow(entry.id, opener)}
      />
      {selected ? (
        <EntryDrawer entry={selected} onClose={closeRow} onRemove={() => undefined} />
      ) : null}
    </div>
  );
}

/** The same table when the drawer's own action removes the row it was opened from. */
function RemovableEntryTable() {
  const [entries, setEntries] = useState<Entry[]>(ENTRIES);
  const { selectedId, openRow, closeRow, fallbackRef } = useRowDrawer<HTMLDivElement>();
  const selected = entries.find((entry) => entry.id === selectedId) ?? null;

  return (
    <div ref={fallbackRef} data-testid="entry-region">
      <DataTable
        columns={COLUMNS}
        rows={entries}
        rowKey={(entry) => entry.id}
        rowLabel={(entry) => `Open ${entry.label}`}
        rowOpens="dialog"
        onRowClick={(entry, opener) => openRow(entry.id, opener)}
      />
      {selected ? (
        <EntryDrawer
          entry={selected}
          onClose={closeRow}
          onRemove={() => {
            // Remove-then-close in one commit: the row the drawer came from no longer exists when focus is restored.
            setEntries((current) => current.filter((entry) => entry.id !== selected.id));
            closeRow();
          }}
        />
      ) : null}
    </div>
  );
}

function rowFor(label: string): HTMLTableRowElement {
  const row = [...container.querySelectorAll("tbody tr")].find((candidate) =>
    (candidate.textContent ?? "").includes(label),
  );
  if (!row) throw new Error(`no row for ${label}`);
  return row as HTMLTableRowElement;
}

function closeButton(): HTMLButtonElement | null {
  return (
    ([...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Close",
    ) as HTMLButtonElement | undefined) ?? null
  );
}

function removeButton(): HTMLButtonElement | null {
  return (
    ([...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Remove",
    ) as HTMLButtonElement | undefined) ?? null
  );
}

async function click(element: HTMLElement | null): Promise<void> {
  await act(async () => {
    element?.click();
    await Promise.resolve();
  });
}

async function press(row: HTMLElement, key: string): Promise<void> {
  await act(async () => {
    row.focus();
    row.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("DataTable row activation", () => {
  it("keeps a table without onRowClick inert", async () => {
    await act(async () => {
      root.render(<DataTable columns={COLUMNS} rows={ENTRIES} rowKey={(entry) => entry.id} />);
    });

    const row = rowFor("First entry");
    expect(row.getAttribute("tabindex")).toBeNull();
    expect(row.getAttribute("aria-label")).toBeNull();
    expect(row.getAttribute("aria-haspopup")).toBeNull();
  });

  it("makes an onRowClick row focusable, names it and opens with Enter and Space", async () => {
    await act(async () => {
      root.render(<EntryTable entries={ENTRIES} />);
    });

    const row = rowFor("First entry");
    expect(row.tabIndex).toBe(0);
    expect(row.getAttribute("aria-label")).toBe("Open First entry");
    // A row that opens a dialog announces it before activation.
    expect(row.getAttribute("aria-haspopup")).toBe("dialog");

    await press(row, "Enter");
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("First entry");

    await click(closeButton());
    await press(row, " ");
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("First entry");
  });

  it("returns focus to the row that opened the drawer", async () => {
    await act(async () => {
      root.render(<EntryTable entries={ENTRIES} />);
    });

    const row = rowFor("Second entry");
    await click(row);
    // The drawer is open and its own control holds focus, not the row.
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Second entry");
    expect(document.activeElement).toBe(closeButton());

    await click(closeButton());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    // The keyboard user is back on the row they came from, not at the top of the document.
    expect(document.activeElement).toBe(row);
  });

  it("does not move focus on first mount, before any drawer has opened", async () => {
    // A close restores focus; a mount is not a close. Focus must stay exactly where it was (the document body here) until
    // a row is opened — the first fallback implementation focused the table region on mount, stealing focus from
    // whatever the person was doing.
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => {
      root.render(<EntryTable entries={ENTRIES} />);
    });

    expect(container.querySelector('[data-testid="entry-region"]')).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("moves focus to the table region when the drawer's action removed the row", async () => {
    await act(async () => {
      root.render(<RemovableEntryTable />);
    });

    const row = rowFor("Second entry");
    await click(row);
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Second entry");

    // "Remove from store" deletes the row and closes the drawer in the same commit: there is no opener left to restore.
    await click(removeButton());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect([...container.querySelectorAll("tbody tr")].map((tr) => tr.textContent)).not.toContain(
      "Second entry",
    );

    // Focus must not fall to <body>: it lands on the stable table region instead.
    const region = container.querySelector('[data-testid="entry-region"]');
    expect(region).toBeTruthy();
    expect(document.activeElement).toBe(region);
  });

  it("does not announce a popup on a row that only selects or navigates", async () => {
    const selections: string[] = [];
    await act(async () => {
      root.render(
        <DataTable
          columns={COLUMNS}
          rows={ENTRIES}
          rowKey={(entry) => entry.id}
          onRowClick={(entry) => selections.push(entry.id)}
        />,
      );
    });

    const row = rowFor("First entry");
    expect(row.tabIndex).toBe(0);
    // Nothing claims "dialog": this row is a selection, and a false announcement is worse than none.
    expect(row.getAttribute("aria-haspopup")).toBeNull();

    await press(row, "Enter");
    expect(selections).toEqual(["e1"]);
  });
});
