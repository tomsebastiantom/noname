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
  it("limits the flag list", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.list("org-1");

    expect(queries[0]?.sql).toMatch(/from "flags"/i);
    expect(queries[0]?.sql).toMatch(/limit \$\d+/i);
  });

  it("limits evaluation history and orders it newest first", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.listEvaluations("flag-1");

    const sql = queries[0]?.sql ?? "";
    expect(sql).toMatch(/from "flag_evaluations"/i);
    expect(sql).toMatch(/limit \$\d+/i);
    expect(sql).toMatch(/order by/i);
  });

  it("never asks for more than the hard cap", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.list("org-1", { limit: 100_000 });

    const limitParam = queries[0]?.params.at(-1);
    expect(Number(limitParam)).toBeLessThanOrEqual(1000);
  });
});
