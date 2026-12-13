/**
 * The submissions list's query, built in one place (RFC-FORM-003 §6 "filter + search").
 *
 * Two rules are worth stating because they are the ones a hand-built query gets wrong:
 *
 * 1. **The date window is half-open at the top.** The server's `before` is exclusive (the same predicate as the
 *    keyset cursor), so an operator who picks "to = 30 Nov" must send the *start of 1 Dec*; sending `30T23:59` would
 *    silently drop every row in the last second of the day. The panel edits `YYYY-MM-DD` values, and this module is
 *    the only place that converts one to an instant.
 * 2. **An empty control is not a filter.** A blank search box must not become `q=` (which the route reads as a
 *    present-but-empty value) and a cleared date must not become `after=NaN`.
 *
 * Everything is a pure function of the inputs so the component stays presentational and the rules are unit-tested.
 */

export interface SubmissionListFilter {
  status?: string;
  /** Free text; whitespace-only is ignored. */
  q?: string;
  /** One label (RFC-FORM-003 §6): the rows carrying it. Canonicalised by the server, which refuses a non-tag by name. */
  tag?: string;
  /** Inclusive `YYYY-MM-DD` day the operator picked as "from". */
  from?: string;
  /** Inclusive `YYYY-MM-DD` day the operator picked as "to". */
  to?: string;
  /** Keyset cursor from a previous page's `nextBefore` (an ISO instant), passed back unchanged. */
  cursor?: string;
  limit?: number;
}

/** One UTC day in milliseconds — the panel's dates are day boundaries, not local midnights. */
const DAY_MS = 86_400_000;

/** A `YYYY-MM-DD` day as the UTC instant it starts, or null when the input is not a date the picker produced. */
export function dayStartIso(day: string | undefined): string | null {
  if (!day) return null;
  // `<input type="date">` yields exactly this; anything else is a hand-edited value and must not become an instant
  // (Date.parse would happily accept "2026-13-40" as a different month and the filter would be silently wrong).
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/**
 * The exclusive upper bound for an inclusive "to" day: the start of the following day.
 *
 * Half-open windows are how a range filter avoids double-counting a boundary row (the export applies the same rule),
 * and they are why the panel can say "to 30 Nov" without the operator wondering whether 30 Nov rows are included.
 */
export function dayAfterIso(day: string | undefined): string | null {
  const start = dayStartIso(day);
  if (start === null) return null;
  return new Date(Date.parse(start) + DAY_MS).toISOString();
}

/**
 * A reversed range is refused **in the panel** rather than sent as a query that returns nothing: an empty table is
 * indistinguishable from "no responses", which is the reading that makes an operator believe the form is broken.
 *
 * The answer is a **code**, not a sentence: the module decides that the range is reversed, the label bundle decides
 * what the operator reads (AUDIT-HARDCODED-COPY — the same split as the agent failure phase).
 */
export type DateRangeProblem = "fromAfterTo";

export function dateRangeProblem(
  from: string | undefined,
  to: string | undefined,
): DateRangeProblem | null {
  const start = dayStartIso(from);
  const end = dayStartIso(to);
  if (start !== null && end !== null && Date.parse(start) > Date.parse(end)) {
    return "fromAfterTo";
  }
  return null;
}

/** The list request's query string, or "" when nothing is filtered (the historical, unfiltered read). */
export function submissionListQuery(filter: SubmissionListFilter): string {
  const params = new URLSearchParams();
  if (filter.status) params.set("status", filter.status);
  const q = filter.q?.trim();
  if (q) params.set("q", q);
  // The same rule for a label: a cleared box is not a filter, and a value the server cannot read as a tag is refused
  // by the panel (the bar's own parser) before it gets here.
  const tag = filter.tag?.trim();
  if (tag) params.set("tag", tag);
  const after = dayStartIso(filter.from);
  if (after) params.set("after", after);
  // `before` is one key with two sources: the operator's "to" day and the keyset cursor of a previous page. They are
  // the same predicate ("older than this instant"), so the tighter of the two is the honest bound — a cursor from
  // page one is already inside the "to" window, and sending both would silently pick one at the server.
  const upper = [dayAfterIso(filter.to), filter.cursor ?? null]
    .filter((value): value is string => value !== null)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  if (upper) params.set("before", upper);
  if (filter.limit !== undefined) params.set("limit", String(filter.limit));
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** Whether the operator has anything to act on: the bulk bar is hidden when this is empty. */
export function isSelectionEmpty(selected: readonly string[]): boolean {
  return selected.length === 0;
}

/** Add or remove one id, preserving selection order so the request body is deterministic (and testable). */
export function toggleSelected(selected: readonly string[], id: string, next: boolean): string[] {
  const without = selected.filter((entry) => entry !== id);
  return next ? [...without, id] : without;
}

/**
 * "Select all on this page": every id currently listed, and deselecting clears the page's ids only — a selection
 * made on page one must not silently include rows the operator can no longer see after a filter change. The caller
 * therefore resets the selection when the filter changes.
 */
export function selectAllOnPage(pageIds: readonly string[]): string[] {
  return [...new Set(pageIds)];
}
