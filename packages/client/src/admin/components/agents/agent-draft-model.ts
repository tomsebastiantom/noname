import type { AgentDraftDiff, AgentDraftDiffEntry } from "../../../auth/agents";

/**
 * How a draft stands relative to the live value it would change.
 *
 * `new` means the draft creates something (no base to drift from), `current` means the live value still has the base
 * hash the draft was written against, `drifted` means someone edited the live value after the proposal, and `unknown`
 * means the detail read has not happened yet (the list route carries no diff).
 */
export type DraftDriftState = "new" | "current" | "drifted" | "unknown";

export function draftDriftState(diff: AgentDraftDiff | null | undefined): DraftDriftState {
  if (!diff) return "unknown";
  if (!diff.hasBase) return "new";
  return diff.drifted ? "drifted" : "current";
}

/**
 * One diff value as the reviewer reads it.
 *
 * Strings stay unquoted (they are the common payload: titles, keys, locales); everything else is JSON so a nested spec
 * or an array is still distinguishable from the text `"[object Object]"`. `undefined` is a real diff state for a
 * removed leaf, and is rendered as the JSON word rather than an empty cell.
 */
export function formatDiffValue(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export type DraftDiffRow = {
  path: string;
  change: AgentDraftDiffEntry["change"];
  before: string;
  after: string;
};

export function draftDiffRows(
  entries: readonly AgentDraftDiffEntry[] | null | undefined,
): DraftDiffRow[] {
  return (entries ?? []).map((entry) => ({
    path: entry.path,
    change: entry.change,
    before: formatDiffValue(entry.before),
    after: formatDiffValue(entry.after),
  }));
}

export function draftChangeCounts(entries: readonly AgentDraftDiffEntry[] | null | undefined): {
  added: number;
  removed: number;
  changed: number;
} {
  const counts = { added: 0, removed: 0, changed: 0 };
  for (const entry of entries ?? []) counts[entry.change] += 1;
  return counts;
}
