import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import { createPostgresStateMachineStorage } from "./postgres";

function offlineAdapter() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params });
    return { rows: [] };
  });
  return { storage: createPostgresStateMachineStorage(db as never), queries };
}

describe("runtime instance search SQL", () => {
  it("declares the backslash escape on every ILIKE and keeps search text literal", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.searchInstances(
      "org-1",
      { search: "50%_off\\shoes", searchContextFields: ["orderRef"] },
      { limit: 10, position: null },
    );

    const query = queries[0];
    if (!query) throw new Error("runtime search built no SQL");
    expect(query.sql).toContain("ILIKE");
    expect(query.sql.split("ESCAPE '\\'").length - 1).toBe(2);
    expect(query.params).toContain("%50\\%\\_off\\\\shoes%");
  });
});
