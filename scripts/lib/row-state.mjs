/** Shared row-state rules for the generated audit documents. */

const NEEDS_OWNER =
  /(?:Owner decision required|Decision needed \(owner\)|Parked \d{4}-\d{2}-\d{2} \(decision section|decide \(a\) or \(b\)|pending that decision|an owner decision|owner-approved data operation)/i;

const SETTLED = /\*\*(?:Decided|Unblocked|Re-scoped) \d{4}-\d{2}-\d{2}/;

/** The text after `Remaining:`, which is where the register states what is left. */
export function remainderOf(text) {
  const at = text.lastIndexOf("Remaining:");
  return at === -1 ? "" : text.slice(at + "Remaining:".length);
}

/**
 * A remaining row that cannot be worked as written work.
 *
 * The closeout report and the work queue both call this; they had two regexes and disagreed on the count (9 vs 11), which is worse than no count.
 */
export function isOwnerDecision(text) {
  const remainder = remainderOf(text);
  return NEEDS_OWNER.test(remainder) && !SETTLED.test(remainder);
}
