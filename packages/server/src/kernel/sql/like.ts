/**
 * Literal escaping for SQL LIKE/ILIKE search text.
 *
 * Every caller treats the operator's search text as a literal substring, not a LIKE pattern.
 * PostgreSQL uses backslash as the escape character (the default, or explicitly declared with
 * `ESCAPE '\'`), so `%`, `_` and a literal backslash must be escaped before wrapping the term in
 * `%…%`.
 */
export function escapeLikeLiteral(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * The `%term%` contains pattern with all LIKE metacharacters escaped. Case sensitivity is the
 * caller's choice (`LIKE` vs `ILIKE`); the escaping rule is the same for both.
 */
export function containsLikePattern(term: string): string {
  return `%${escapeLikeLiteral(term)}%`;
}
