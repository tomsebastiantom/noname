import { describe, expect, it } from "vitest";
import { SEARCH_TERM_MAX, SEARCH_TERMS_MAX, searchTerms } from "./search";

/**
 * The submissions search's rulebook (RFC-FORM-003 §6).
 *
 * These are the four properties the operator's search box depends on, and each was a defect shape in the first cut:
 * an empty query that became `LIKE '%%'` (a scan that returns everything), a `%` in the term that turned a literal
 * into a wildcard, a pasted paragraph that became one unbounded pattern, and a multi-word name that matched nothing
 * because the terms were joined into one pattern.
 */
describe("search terms", () => {
  it("treats empty and whitespace-only input as no search at all", () => {
    expect(searchTerms(undefined)).toEqual([]);
    expect(searchTerms(null)).toEqual([]);
    expect(searchTerms("")).toEqual([]);
    expect(searchTerms("   \t\n ")).toEqual([]);
  });

  it("splits a multi-word query, so 'Jane Doe' is two required terms rather than one phrase", () => {
    expect(searchTerms("  Jane   Doe ")).toEqual(["Jane", "Doe"]);
  });

  it("reports every term, so the caller can refuse rather than silently search fewer", () => {
    // The cap is the service's named refusal: a sliced list would answer a *different* question under AND semantics
    // (a dropped term returns more rows), which is the bug this pins.
    const many = Array.from({ length: SEARCH_TERMS_MAX + 3 }, (_, index) => `t${index}`).join(" ");
    expect(searchTerms(many)).toHaveLength(SEARCH_TERMS_MAX + 3);
  });

  it("states the term ceiling the service refuses above", () => {
    // The service is the enforcement point (it has the request); this pins the number a message quotes.
    expect(SEARCH_TERM_MAX).toBe(120);
  });
});
