import { agentCatalogueEntry } from "@noname/contracts";
import type { AgentDraft, AgentDraftDiff, AgentDraftDiffEntry } from "../../../auth/agents";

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
 * The drift state a **queue row** can honestly show.
 *
 * The list read (`GET /drafts?status=…`) carries no `diff` — comparing the base hash to live state is the detail
 * read's job — so the queue cannot name `current`/`drifted` without opening the draft. It can still tell a create
 * from an update: a row whose `baseHash` is null has no live value to drift from (`new`); every other row is
 * `unknown`, which the panel labels as "open to inspect" rather than claiming a state it did not read.
 */
export function draftListDriftState(draft: Pick<AgentDraft, "diff" | "baseHash">): DraftDriftState {
  if (draft.diff) return draftDriftState(draft.diff);
  return draft.baseHash === null ? "new" : "unknown";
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

export type DraftActionState = {
  canApprove: boolean;
  canApply: boolean;
  canReject: boolean;
  /** True when the draft is approved but the live value moved: apply would be refused with 409. */
  blockedByDrift: boolean;
};

/**
 * Which transitions the reviewer may start from this draft's current status.
 *
 * `apply` needs `approved` (the lifecycle's own gate) and an undrifted base; offering the button on a drifted draft
 * would only reproduce the server's 409 after a click. Forcing a stale apply is deliberately absent from this surface:
 * the plan's control for a wrong-but-valid draft is a read diff, not an override button.
 */
export function draftActionState(draft: AgentDraft): DraftActionState {
  const drift = draftDriftState(draft.diff);
  return {
    canApprove: draft.status === "draft",
    canApply: draft.status === "approved" && drift !== "drifted",
    canReject: draft.status === "draft" || draft.status === "approved",
    blockedByDrift: draft.status === "approved" && drift === "drifted",
  };
}

/** The catalogue's human label for a draft's agent type; null for an untyped (legacy) registration. */
export function draftAgentLabel(draft: AgentDraft): string | null {
  if (!draft.agentType) return null;
  return agentCatalogueEntry(draft.agentType)?.label ?? null;
}
