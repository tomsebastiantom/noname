import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import { createPostgresFlagStorage } from "./postgres";

function offlineAdapter() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params });
    return { rows: [] };
  });
  return { storage: createPostgresFlagStorage(db as never), queries };
}

describe("flag reads are bounded", () => {
  it("applies the page size plus one and a key keyset to the flag list", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.listPage("org-1", { status: "active" }, { limit: 50, position: ["a", "b"] });

    expect(queries[0]?.sql).toMatch(/from "flags"/i);
    expect(queries[0]?.sql).toMatch(/limit \$\d+/i);
    expect(queries[0]?.sql).toMatch(/order by .*"key".*"id"/i);
    expect(queries[0]?.params).toContain(51);
    expect(queries[0]?.params).toContain("a");
    expect(queries[0]?.params).toContain("b");
  });

  it("pages evaluation history newest first with a composite keyset", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.listEvaluationsPage(
      "flag-1",
      {},
      {
        limit: 25,
        position: ["2026-11-30T10:00:00.000001", "00000000-0000-4000-8000-000000000001"],
      },
    );

    const sql = queries[0]?.sql ?? "";
    expect(sql).toMatch(/from "flag_evaluations"/i);
    expect(sql).toMatch(/limit \$\d+/i);
    expect(sql).toMatch(/order by .*"evaluated_at" desc.*"id" desc/i);
    expect(sql).toMatch(/to_char/i);
    expect(queries[0]?.params).toContain(26);
  });

  it("uses one escaped case-insensitive predicate for list and count", async () => {
    const { storage, queries } = offlineAdapter();
    const filters = { q: "50%_\\" };
    const escaped = "%50\\%\\_\\\\%";

    await storage.listPage("org-1", filters, { limit: 50, position: null });
    await storage.count("org-1", filters);

    const listSql = queries[0]?.sql ?? "";
    expect(listSql).toMatch(/ilike/i);
    expect(listSql).toMatch(/"key".*ilike/i);
    expect(listSql).toMatch(/"description".*ilike/i);
    expect(listSql.split("ESCAPE '\\'").length - 1).toBe(2);
    expect(queries[0]?.params).toContain(escaped);
    const countSql = queries[1]?.sql ?? "";
    expect(countSql).toMatch(/count\(\*\)/i);
    expect(countSql).toMatch(/from "flags"/i);
    expect(countSql.split("ESCAPE '\\'").length - 1).toBe(2);
    expect(queries[1]?.params).toContain(escaped);
    expect(queries[1]?.params).toContain("org-1");
  });

  it("uses IS NULL for the unscoped schema filter in both list and count", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.listPage("org-1", { schemaId: null }, { limit: 50, position: null });
    await storage.count("org-1", { schemaId: null });

    for (const query of queries) {
      expect(query.sql).toMatch(/"schema_id" is null/i);
      expect(query.sql).not.toMatch(/"schema_id" =/i);
    }

    const schemaId = "00000000-0000-4000-8000-000000000001";
    await storage.listPage("org-1", { schemaId }, { limit: 50, position: null });
    await storage.count("org-1", { schemaId });
    for (const query of queries.slice(2)) {
      expect(query.sql).toMatch(/"schema_id" =/i);
      expect(query.params).toContain(schemaId);
    }
  });

  it("loads the serving evaluation set in one ordered tenant query", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.listServing("org-1");

    expect(queries).toHaveLength(1);
    const sql = queries[0]?.sql ?? "";
    expect(sql).toMatch(/from "flags"/i);
    expect(sql).toMatch(/"org_id" =/i);
    expect(sql).toMatch(/"status" in/i);
    expect(sql).toMatch(/order by .*"key".*"id"/i);
    expect(queries[0]?.params).toContain("org-1");
    expect(queries[0]?.params).toContain("active");
    expect(queries[0]?.params).toContain("inactive");
    expect(sql).not.toMatch(/\blimit\b/i);
  });

  it("targeted evaluation fetches only the requested keys in one non-archived tenant query", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.listServingByKeys("org-1", ["checkout_v2", "checkout_v2", "new_nav"]);
    await storage.listServingByKeys("org-1", []);

    expect(queries).toHaveLength(1);
    const sql = queries[0]?.sql ?? "";
    expect(sql).toMatch(/from "flags"/i);
    expect(sql).toMatch(/"org_id" =/i);
    expect(sql).toMatch(/"status" in/i);
    expect(sql).toMatch(/"key" in/i);
    expect(queries[0]?.params).toContain("org-1");
    expect(queries[0]?.params).toContain("active");
    expect(queries[0]?.params).toContain("inactive");
    expect(queries[0]?.params).toContain("checkout_v2");
    expect(queries[0]?.params).toContain("new_nav");
    expect(sql).not.toMatch(/\blimit\b/i);
  });
});
