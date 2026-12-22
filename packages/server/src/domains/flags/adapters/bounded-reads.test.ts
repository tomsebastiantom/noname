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

  it("keeps the legacy internal list read bounded to its adapter page", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.list("org-1");

    const limitParam = queries[0]?.params.at(-1);
    expect(Number(limitParam)).toBeLessThanOrEqual(1000);
  });
});
