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

/** One line describing what a preset exports, for the picker. */
export function presetSummary(preset: {
  columns: "all" | "contact";
  statuses?: string[];
  range?: { from?: string; to?: string; lastDays?: number };
}): string {
  const columns = preset.columns === "contact" ? "contact fields" : "all columns";
  const statuses = preset.statuses?.length ? preset.statuses.join("/") : "completed";
  const window = preset.range?.lastDays
    ? `last ${preset.range.lastDays} days`
    : preset.range?.from || preset.range?.to
      ? "date range"
      : "no date limit";
  return `${columns} · ${statuses} · ${window}`;
}
