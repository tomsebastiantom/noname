import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The submissions search index (RFC-FORM-003 §6) — the ordered pair the L17 handoff §5.3 named.
 *
 * The search matches **answer values**, not the row's JSON text, so an index over `data::text` would never be read:
 * the planner cannot use an index on an expression the predicate does not reference. The fix is a pair, and this file
 * pins both halves together so a later edit cannot index one thing and read another:
 *
 * 1. the migration's generated column is `string_agg(value …)` over `jsonb_each_text(data)` — values, never keys —
 *    with a GIN trigram index over it;
 * 2. the adapter's clause reads `search_text ILIKE …`, and never `jsonb_each_text` (whose per-row set-returning probe
 *    is what made the search a sequential scan).
 *
 * `adapters/postgres.test.ts` asserts half 2 against the rendered SQL; this file asserts half 1 against the shipped
 * migration, plus the journal entry that makes it run.
 */

const MIGRATION = new URL("../../../drizzle/0055_l19_forms_ops.sql", import.meta.url);
const JOURNAL = new URL("../../../drizzle/meta/_journal.json", import.meta.url);

function migrationSql(): string {
  return readFileSync(MIGRATION, "utf8");
}

/** The migration's statements, with the explanatory comments removed (they quote the rejected designs). */
function statementsOnly(): string {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

describe("the search index migration", () => {
  it("is in the journal, so `db:migrate` runs it", () => {
    const journal = JSON.parse(readFileSync(JOURNAL, "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    const entry = journal.entries.find((candidate) => candidate.tag === "0055_l19_forms_ops");
    expect(entry).toBeDefined();
    // Appended after 0054 (`idx: 54`): the journal is ordered, and a new migration is the next index, never a
    // renumbering of an applied one.
    expect(entry?.idx).toBe(55);
    expect(journal.entries.filter((candidate) => candidate.tag.startsWith("0055"))).toHaveLength(1);
  });

  it("computes the column from the answer values, ordered, so the value is immutable and deterministic", () => {
    const sql = migrationSql();
    expect(sql).toContain("CREATE EXTENSION IF NOT EXISTS pg_trgm");
    expect(sql).toContain("CREATE FUNCTION form_submissions_search_text(data jsonb)");
    expect(sql).toContain("LANGUAGE sql IMMUTABLE PARALLEL SAFE");
    // Values, not keys: `value` is aggregated, and `key` is only the ordering. A column built from `data::text` would
    // reintroduce the "searching email matches every row" defect the gate exists to prevent.
    expect(sql).toContain("string_agg(value, ' ' ORDER BY key)");
    expect(sql).toContain("jsonb_each_text(data)");
    // No statement indexes `data::text`: that was the rejected design, and it is only mentioned in the comment.
    expect(statementsOnly()).not.toContain("data::text");
  });

  it("adds a STORED generated column and a GIN trigram index over it", () => {
    const sql = migrationSql();
    expect(sql).toContain(
      'ADD COLUMN "search_text" text GENERATED ALWAYS AS (form_submissions_search_text(data)) STORED',
    );
    expect(sql).toContain(
      'CREATE INDEX "form_submissions_search_text_trgm" ON "form_submissions" USING gin ("search_text" gin_trgm_ops)',
    );
    // The index is on the generated column, not on `data`: an index the predicate does not read is a write cost with
    // no read benefit, which is exactly the mistake the handoff warned about.
    expect(sql).not.toMatch(/gin \("data"\)/);
  });

  it("carries the labels column and its containment index in the same migration", () => {
    // One journal change for the lane's schema work: the columns are added together, so a half-applied migration
    // cannot leave the tag feature reading a column that does not exist.
    const sql = migrationSql();
    expect(sql).toContain("ADD COLUMN \"tags\" text[] DEFAULT '{}'::text[] NOT NULL");
    expect(sql).toContain(
      'CREATE INDEX "form_submissions_tags" ON "form_submissions" USING gin ("tags")',
    );
  });
});

describe("the adapter reads what the migration indexes", () => {
  it("matches `search_text`, never the per-row `jsonb_each_text` probe", () => {
    const source = readFileSync(new URL("./adapters/postgres.ts", import.meta.url), "utf8");
    expect(source).toContain("search_text ilike");
    // The old clause interpolated the column into a set-returning function: that interpolation is what must be gone
    // (it stays mentioned in the comment that explains where the aggregation moved).
    expect(source).not.toContain("jsonb_each_text(${");
  });
});
