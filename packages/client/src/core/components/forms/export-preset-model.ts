/**
 * Export preset helpers the admin needs (RFC-FORM-003 §6).
 *
 * A preset's `key` is what the export URL carries, so it has to be derived deterministically from the name the
 * operator types: saving "Leads, last 30 days" twice must replace the same preset rather than fail on a duplicate key
 * the operator never sees, and the key must satisfy the contract (`^[a-z][a-z0-9_-]{0,47}$`).
 */

/** The preset key for a display name, in the shape the contract validates. */
export function presetKeyFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return /^[a-z]/.test(slug) ? slug : `preset_${slug || "export"}`;
}

/**
 * What a preset exports, as parts — never as a sentence.
 *
 * The picker shows "all columns · completed · last 30 days". This module used to assemble that sentence, which meant
 * the words lived in logic and no store or locale could reword them (AUDIT-HARDCODED-COPY). It now answers the data
 * question — which columns, which status codes, which kind of window — and the panel renders it from labels.
 */
export interface PresetSummaryParts {
  columns: "all" | "contact";
  /** Status codes; empty means "the default set" (`completed` in the panel's words). */
  statuses: string[];
  range: { kind: "lastDays"; days: number } | { kind: "range" } | { kind: "none" };
}

export function presetSummaryParts(preset: {
  columns: "all" | "contact";
  statuses?: string[];
  range?: { from?: string; to?: string; lastDays?: number };
}): PresetSummaryParts {
  const range = preset.range?.lastDays
    ? ({ kind: "lastDays", days: preset.range.lastDays } as const)
    : preset.range?.from || preset.range?.to
      ? ({ kind: "range" } as const)
      : ({ kind: "none" } as const);
  return { columns: preset.columns, statuses: preset.statuses ?? [], range };
}
