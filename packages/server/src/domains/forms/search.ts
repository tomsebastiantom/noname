/**
 * The submissions search's rulebook (RFC-FORM-003 §6 "filter + search").
 *
 * One module because two places must agree on it: the service refuses an over-long query **before** it reaches
 * storage, and the adapter builds the SQL from the same term list. Two copies is how a query the panel accepts
 * becomes a sequential scan the operator cannot see.
 *
 * The search is deliberately over **answer values**, not over the row's JSON text: `data::text ILIKE '%email%'`
 * matches every row of a form that has an `email` field (the key is in the text), which reads as "everything matched"
 * and is how a search box loses an operator's trust. `jsonb_each_text` gives the values only, so a term matches a
 * person's answer.
 */

/** The longest single term. A name or an address fits; a pasted paragraph is a scan amplifier, not a search. */
export const SEARCH_TERM_MAX = 120;
/**
 * Terms per query. Multi-word input is ANDed ("jane doe" must both appear), which is what an operator expects from
 * a search box; the cap keeps the AND a fixed-size SQL fragment rather than an unbounded OR/AND chain.
 */
export const SEARCH_TERMS_MAX = 5;

/**
 * Split a query into the terms the SQL matches — **without** dropping any.
 *
 * The cap is enforced by the service, which refuses an over-long query with a named 400 rather than silently
 * searching fewer words: AND semantics mean a dropped term returns *more* rows, so a silent truncation would answer
 * a question the operator did not ask. This function reports every term it found so the caller can decide.
 *
 * Whitespace-only and empty input is no search (the list is unfiltered), never a `LIKE '%%'` that scans every row to
 * return the same page it would have returned anyway.
 */
export function searchTerms(query: string | undefined | null): string[] {
  if (!query) return [];
  return query
    .trim()
    .split(/\s+/)
    .filter((term) => term.length > 0);
}

/**
 * Escape a term for a `LIKE`/`ILIKE` pattern so the operator's literal is literal.
 *
 * Without this, `50%` searches for "50" followed by anything, `a_b` matches `axb`, and a lone backslash is a syntax
 * error at the database. The escape character is declared in the SQL (`ESCAPE '\'`), so the pattern and its rule
 * travel together.
 */
export function escapeLikeTerm(term: string): string {
  return term.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/** The `%term%` pattern for a contains-match, with the term escaped. */
export function likePattern(term: string): string {
  return `%${escapeLikeTerm(term)}%`;
}
