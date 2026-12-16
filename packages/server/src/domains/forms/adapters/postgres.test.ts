import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import type { SubmissionListFilters } from "../ports";
import { createPostgresFormSubmissionsRepository } from "./postgres";

/** A row read chain: `select().from().where().limit()`. */
function dbReturning(row: Record<string, unknown>) {
  return {
    select: () => ({
      from: () => ({ where: () => ({ limit: () => Promise.resolve([row]) }) }),
    }),
  };
}

const storedRow = {
  id: "s1",
  orgId: "org-1",
  formId: "f1",
  formVersion: 2,
  status: "submitted",
  data: { name: "Ada" },
  meta: {},
  consentAt: null,
  consentVersion: null,
  clientKey: null,
  retentionUntil: null,
  createdAt: new Date(),
  deletedAt: null,
};

describe("createPostgresFormSubmissionsRepository", () => {
  it("reads the derived record through its contract, without coercing a corrupt one", async () => {
    const repo = createPostgresFormSubmissionsRepository(
      dbReturning({
        ...storedRow,
        meta: { logic: { visible: ["name"], computed: { deposit: 600 }, ending: "thanks" } },
      }) as never,
    );
    const found = await repo.findById("org-1", "s1");
    expect(found?.logic).toEqual({
      visible: ["name"],
      computed: { deposit: 600 },
      ending: "thanks",
    });
  });

  it("treats a row written before logic existed as having no record", async () => {
    const repo = createPostgresFormSubmissionsRepository(dbReturning(storedRow) as never);
    expect((await repo.findById("org-1", "s1"))?.logic).toBeNull();
  });

  it("drops a stored record that does not match the contract, without failing the read", async () => {
    // `meta.logic` is a reconstruction aid beside the answers; a bad bag must not 500 the submissions list. The
    // record is dropped and the violation is counted through `noteSwallowed` (visible, not fatal).
    const repo = createPostgresFormSubmissionsRepository(
      dbReturning({
        ...storedRow,
        meta: { logic: { visible: "name", computed: {}, ending: null } },
      }) as never,
    );
    const found = await repo.findById("org-1", "s1");
    expect(found).not.toBeNull();
    expect(found?.logic).toBeNull();
    expect(found?.data).toEqual({ name: "Ada" });
  });

  it("translates a unique violation without a clientKey into ConflictError", async () => {
    const db = {
      insert: () => ({
        values: () => ({
          returning: () => Promise.reject({ cause: { code: "23505" } }),
        }),
      }),
    };
    const repo = createPostgresFormSubmissionsRepository(db as never);

    await expect(
      repo.insert({
        orgId: "org-1",
        formId: "form-1",
        formVersion: 1,
        status: "submitted",
        data: {},
      } as never),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("keeps a non-unique driver error unchanged", async () => {
    const driverError = new Error("connection reset");
    const db = {
      insert: () => ({
        values: () => ({ returning: () => Promise.reject(driverError) }),
      }),
    };
    const repo = createPostgresFormSubmissionsRepository(db as never);

    await expect(
      repo.insert({
        orgId: "org-1",
        formId: "form-1",
        formVersion: 1,
        status: "submitted",
        data: {},
      } as never),
    ).rejects.toBe(driverError);
  });
});

/**
 * The list's filter is applied **in SQL**, not to a page after the read (RFC-FORM-003 §6).
 *
 * Drizzle's own dialect renders the clause the adapter built, so this asserts the SQL text and its bound parameters
 * without a Postgres instance: a search that matched keys, an unescaped `%`, or a date clause that never reached the
 * query would each change one of these assertions.
 */
function listClause(
  filters: SubmissionListFilters,
  page: { limit: number; position: readonly [string, string] | null } = {
    limit: 50,
    position: null,
  },
): { sql: string; params: unknown[] } {
  let captured: unknown;
  const db = {
    select: () => ({
      from: () => ({
        where: (clause: unknown) => {
          captured = clause;
          return { orderBy: () => ({ limit: () => Promise.resolve([]) }) };
        },
      }),
    }),
  };
  const repo = createPostgresFormSubmissionsRepository(db as never);
  void repo.list("org-1", filters, page);
  if (captured === undefined) throw new Error("the adapter built no where clause");
  return new PgDialect().sqlToQuery(captured as never);
}

describe("the submissions list's SQL filter", () => {
  it("searches the answer values through the generated `search_text` column, one bounded LIKE per term", () => {
    const { sql, params } = listClause({ formId: "f1", q: "Ada Lovelace" });
    // The predicate reads the column the trigram index covers. `jsonb_each_text` moved into the column's definition
    // (migration 0055), where it computes the *values* — so "email" still cannot match every row of a form with an
    // email question, and the index can actually be used.
    expect(sql).toContain("search_text ilike");
    expect(sql).not.toContain("jsonb_each_text");
    expect(sql.match(/search_text ilike/g)).toHaveLength(2);
    expect(params).toContain("%Ada%");
    expect(params).toContain("%Lovelace%");
  });

  it("escapes LIKE wildcards, so an operator's literal is literal", () => {
    const { params } = listClause({ formId: "f1", q: "50%_off" });
    expect(params).toContain("%50\\%\\_off%");
    expect(params).not.toContain("%50%_off%");
  });

  it("bounds the number of terms, so a pasted paragraph cannot become an unbounded AND chain", () => {
    const { sql } = listClause({ formId: "f1", q: "a b c d e f g h" });
    expect(sql.match(/search_text ilike/g)).toHaveLength(5);
  });

  it("filters by one label with the containment the GIN index serves", () => {
    const { sql, params } = listClause({ formId: "f1", tag: "vip" });
    expect(sql).toContain("@>");
    expect(params).toContain("vip");
  });

  it("puts the date window in the WHERE clause, half-open at the top", () => {
    const after = new Date("2026-11-01T00:00:00.000Z");
    const before = new Date("2026-12-01T00:00:00.000Z");
    const { sql, params } = listClause({ formId: "f1", after, before });
    expect(sql).toContain('"created_at" >=');
    expect(sql).toContain('"created_at" <');
    // The dialect may hand the driver a Date or its ISO text; either way the instant must be in the query.
    const stamps = params.map((value) =>
      value instanceof Date ? value.toISOString() : String(value),
    );
    expect(stamps).toContain(after.toISOString());
    expect(stamps).toContain(before.toISOString());
  });

  it("adds no search clause for an empty query (not a LIKE '%%' that scans the form)", () => {
    const { sql } = listClause({ formId: "f1", q: "   " });
    expect(sql).not.toContain("search_text");
    expect(sql).not.toContain("ilike");
  });

  it("pages by the composite (created_at, id) keyset in the same order as ORDER BY", () => {
    const { sql, params } = listClause(
      { formId: "f1" },
      { limit: 25, position: ["2026-12-01T10:00:00.123456", "s1"] },
    );
    expect(sql).toContain('"created_at"');
    expect(sql).toContain('"id"');
    expect(params).toContain("2026-12-01T10:00:00.123456");
    expect(params).toContain("s1");
  });
});
